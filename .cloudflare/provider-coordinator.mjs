const leagues = new Set(['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL']);
const nairobi = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' });
export const fixtureDay = now => nairobi.format(now);
export const supportedLeague = league => leagues.has(league);

const MINUTE = 60_000;
const LIMIT = 8;
const FALLBACK_TTL = 15 * MINUTE;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const encoder = new TextEncoder();

function retryAfter(value, now) {
    const text = value?.trim() ?? '';
    if (/^\d+$/.test(text)) return Math.min(Number(text) * 1000, Number.MAX_SAFE_INTEGER - now);
    if (!/^[A-Za-z]{3},/.test(text)) return 0;
    return Math.max(0, (Date.parse(text) || 0) - now);
}

function backoff(previous, now, random) {
    const failures = Math.min((previous?.failures ?? 0) + 1, 5);
    const delay = Math.min(300_000, 30_000 * 2 ** (failures - 1) * (1 + random() / 5));
    return { failures, retryAt: now + Math.ceil(delay) };
}

export function withStale(snapshot, failure, now) {
    if (!snapshot || snapshot.staleUntil <= now) return failure;
    return {
        status: 200, retryAt: failure.retryAt, staleUntil: snapshot.staleUntil,
        data: { ...snapshot.data, stale: true, retryAt: failure.retryAt }
    };
}

export function unavailable(status, retryAt) {
    const messages = {
        429: 'Football data refresh is temporarily rate limited',
        502: 'The football data provider did not return a usable response',
        503: 'Football data is temporarily unavailable',
        504: 'Football data provider request timed out'
    };
    return { status, retryAt, data: { error: messages[status], retryAt } };
}

export class ProviderCoordinator {
    constructor(storage, { now, random, fetch, load }) {
        this.storage = storage;
        this.kv = storage.kv;
        this.now = now;
        this.random = random;
        this.outbound = fetch;
        this.load = load;
        this.pending = new Map();
    }

    get(key) {
        const day = key === 'matches' ? fixtureDay(this.now()) : undefined;
        const record = this.kv.get(key);
        const current = record?.day === day ? record : undefined;
        const now = this.now();
        if (current?.snapshot?.freshUntil > now) return current.snapshot;

        const pendingKey = day ?? key;
        const pending = this.pending.get(pendingKey);
        if (pending) return pending;
        if (current?.failure?.retryAt > now) return withStale(current.snapshot, current.failure, now);

        const promise = this.refresh(key, day, current).finally(() => this.pending.delete(pendingKey));
        this.pending.set(pendingKey, promise);
        return promise;
    }

    reserve({ fallback, fixtures }) {
        return this.storage.transactionSync(() => {
            const now = this.now();
            const global = this.kv.get('quota-cooldown');
            if (global?.retryAt > now) return unavailable(global.status, global.retryAt);

            const starts = (this.kv.get('attempts') ?? []).filter(start => start > now - MINUTE);
            // Leave a slot for fixtures when a secondary standings call would fill the budget.
            const limit = fallback && !starts.includes(this.kv.get('last-fixture'))
                ? LIMIT - 1 : LIMIT;
            if (starts.length >= limit) return unavailable(429, starts[starts.length - limit] + MINUTE);
            starts.push(now);
            starts.sort((a, b) => a - b);
            this.kv.put('attempts', starts);
            if (fixtures) this.kv.put('last-fixture', now);
            return null;
        });
    }

    async calculated(key, season, load) {
        const cacheKey = 'fallback:' + key;
        const saved = this.kv.get(cacheKey);
        if (saved?.season === season && saved.expires > this.now()) return saved.result;
        const result = await load();
        if (encoder.encode(JSON.stringify(result)).byteLength <= MAX_SNAPSHOT_BYTES) {
            this.kv.put(cacheKey, { result, season, expires: this.now() + FALLBACK_TTL });
        }
        return result;
    }

    async refresh(key, day, current) {
        let failure;
        let settings;
        let observedSeason;
        const fetch = async (url, init) => {
            init.signal?.throwIfAborted();
            const fallback = new URL(url).searchParams.has('status');
            const denied = this.reserve({ fallback, fixtures: key === 'matches' });
            if (denied) {
                failure = denied;
                throw new Error('Provider budget unavailable');
            }
            await this.storage.sync();
            init.signal?.throwIfAborted();
            const response = await this.outbound(url, { ...init, redirect: 'manual' });
            if (response.status === 429 || response.status === 401 || response.status === 403) {
                const now = this.now();
                const previous = this.kv.get('quota-cooldown');
                settings = backoff(previous, now, this.random);
                const rateLimited = response.status === 429;
                settings.retryAt = Math.max(previous?.retryAt ?? 0, settings.retryAt,
                    now + retryAfter(response.headers.get('retry-after'), now),
                    rateLimited ? 0 : now + 300_000);
                settings.status = rateLimited ? 429 : 503;
                this.kv.put('quota-cooldown', settings);
                failure = unavailable(settings.status, settings.retryAt);
            }
            return response;
        };

        const result = await this.load(key, {
            fetch,
            now: this.now,
            observeSeason: season => { observedSeason = season; },
            fallback: (season, load) => this.calculated(key, season, load)
        });
        const now = this.now();
        const previousSeason = current?.snapshot?.data.season?.startDate;
        const previous = observedSeason && previousSeason !== observedSeason ? undefined : current?.snapshot;
        // Requests that cross midnight cannot write the prior window over today's record.
        if (day && day !== fixtureDay(now)) return unavailable(503, now + 1000);
        if (!failure && result.status === 200 &&
            encoder.encode(JSON.stringify(result.json)).byteLength <= MAX_SNAPSHOT_BYTES) {
            const freshUntil = now + (day ? MINUTE : 5 * MINUTE);
            const seasonEnd = Date.parse(result.json.season?.endDate + 'T23:59:59Z');
            const staleUntil = Math.max(freshUntil, Math.min(now + (day ? 3 : 30) * MINUTE,
                seasonEnd >= now ? seasonEnd : Infinity));
            const snapshot = { status: 200, freshUntil, staleUntil, data: { ...result.json, updatedAt: now } };
            this.kv.put(key, { day, snapshot });
            // Reset the escalation after a successful attempt beyond the prior pause.
            const global = this.kv.get('quota-cooldown');
            if (global && global.retryAt <= now) this.kv.delete('quota-cooldown');
            return snapshot;
        }
        settings ??= backoff(current?.failure, now, this.random);
        failure ??= unavailable(result.status === 504 ? 504 : 502, settings.retryAt);
        this.kv.put(key, { day, snapshot: previous, failure: { ...failure, failures: settings.failures } });
        return withStale(previous, failure, now);
    }
}
