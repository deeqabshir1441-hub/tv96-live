import { ProviderCoordinator, fixtureDay, supportedLeague, unavailable } from './provider-coordinator.mjs';
import { loadResource } from './providers/service.mjs';
import { readBoundedJson, responseLimits } from './providers/validation.mjs';
import { europeDate, sportApiAdapter, teamFilter, verifiedTeamIds } from './providers/sportapi.mjs';

// A 304 can only reuse rows normalized with the same competition filters.
const fixtureCoverage = 'cups-2026-27-v1';
const minute = 60000;
const hour = 60 * minute;
const maxBytes = 512 * 1024;
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
const nextDay = now => (Math.floor(now / 86400000) + 1) * 86400000;
function nextMonth(now) {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

function deadlines(date, data, checked, now) {
    let fresh = 6 * hour, stale = 12 * hour;
    if (date) {
        const live = data.some(f => f.state === 'live');
        const soon = data.filter(f => f.state === 'scheduled' && f.kickoff >= checked - 3 * hour)
            .reduce((first, f) => Math.min(first, f.kickoff), Infinity);
        if (live || soon <= now + 15 * minute) {
            fresh = 6 * minute;
            stale = 15 * minute;
        } else {
            if (date === europeDate(now)) { fresh = hour; stale = 2 * hour; }
            fresh = Math.min(fresh, soon - checked - 15 * minute);
        }
    }
    return { freshUntil: checked + fresh, staleUntil: checked + stale };
}

function retryTime(response, now) {
    const raw = response.headers.get('retry-after');
    const time = /^\d+$/.test(raw) ? now + Number(raw) * 1000 : Date.parse(raw);
    return Number.isSafeInteger(time) && time > now ? time : 0;
}

export class SportApiCoordinator extends ProviderCoordinator {
    constructor(storage, { objectName, respond, now = Date.now, mapping = verifiedTeamIds }) {
        if (typeof respond !== 'function') throw new TypeError('Provide an explicit SportAPI transport');
        super(storage, { objectName, now, minuteBudget: 8, dailyBudget: 200, monthlyBudget: 6000,
            snapshotVersion: objectName + ':v2:2026-27:' + JSON.stringify(Object.entries(mapping).sort()) });
        this.filter = teamFilter(mapping);
        this.respond = respond;
    }

    async attempt(url, init) {
        init.signal.throwIfAborted();
        const denied = this.reserve({ fixtures: url.includes('/fixtures/') });
        if (denied) throw denied;
        await this.storage.sync();
        init.signal.throwIfAborted();
        return this.respond(url, { ...init, redirect: 'manual' });
    }

    // Never undo local reservations. Responses can arrive out of order, including across UTC resets.
    reconcile(headers) {
        this.storage.transactionSync(() => {
            const now = this.now();
            const apply = (prefix, ceiling, reset, journal, period) => {
                const value = headers.get(prefix + 'remaining');
                const limit = headers.get(prefix + 'limit');
                const boundary = headers.get(prefix + 'reset');
                if (boundary !== null && Number(boundary) * 1000 !== reset) return;
                if (!/^\d+$/.test(value) || Number(value) > ceiling || (limit !== null && Number(limit) !== ceiling)) return;
                const key = this.quotaPrefix + journal;
                const record = this.kv.get(key);
                const current = Object.keys(period).every(k => period[k] === record?.[k]) ? record.count : 0;
                const count = Math.max(current, ceiling - Number(value));
                if (count > current) this.kv.put(key, { ...period, count });
            };
            apply('x-ratelimit-', 1000, nextDay(now), 'daily-attempts', { day: Math.floor(now / 86400000) });
            apply('x-ratelimit-month-', 7000, nextMonth(now), 'monthly-attempts',
                { month: new Date(now).toISOString().slice(0, 7) });
        });
    }

    async checkLimits(response) {
        const now = this.now();
        const status = response.status;
        const retry = retryTime(response, now);
        const headers = response.headers;
        this.reconcile(headers);
        let until = 0;
        if (headers.get('x-ratelimit-remaining') === '0') until = nextDay(now);
        if (headers.has('x-ratelimit-month-remaining') &&
            Number(headers.get('x-ratelimit-month-remaining')) <= 1000) until = nextMonth(now);
        if (status === 429) {
            let scope;
            try {
                scope = (await readBoundedJson(response, 4096, 429)).scope;
            } catch { /* Fall back to reset headers or the daily boundary. */ }
            const monthly = scope === 'month';
            const reset = Number(headers.get(monthly ? 'x-ratelimit-month-reset' : 'x-ratelimit-reset')) * 1000;
            until = Math.max(until, monthly ? nextMonth(now) : nextDay(now), Number.isSafeInteger(reset) ? reset : 0);
        }
        if (status === 401 || status === 403) until = Math.max(until, now + 5 * minute);
        if (!until) return;
        const key = this.quotaPrefix + 'quota-cooldown';
        const retryAt = Math.max(this.kv.get(key)?.retryAt ?? 0, until, retry);
        const failure = unavailable(status === 401 || status === 403 ? 503 : 429, retryAt);
        this.kv.put(key, failure);
        if (!response.ok && status !== 304) {
            await response.body?.cancel().catch(() => {});
            throw failure;
        }
    }

    async refreshSlice(request, path, normalize, date, key, previous) {
        const prior = previous?.snapshot;
        const validator = !date || prior?.coverage === fixtureCoverage ? prior?.etag : undefined;
        let response;
        try {
            response = await request(path, validator ? { 'If-None-Match': validator } : {});
            await this.checkLimits(response);
            let data;
            if (response.status === 304) {
                if (!validator || (response.headers.has('etag') && response.headers.get('etag') !== validator))
                    throw new Error('Unmatched validator');
                data = prior.data;
            } else {
                if (response.status !== 200) {
                    await response.body?.cancel().catch(() => {});
                    throw new Error('Unexpected status');
                }
                const limit = date ? responseLimits.fixtures : responseLimits.standings;
                data = normalize(await readBoundedJson(response, limit.bytes));
            }
            const etag = response.headers.get('etag') ?? (response.status === 304 ? validator : null);
            const snapshot = { checked: this.now(), data, etag: etag?.length <= 256 ? etag : null };
            if (date) snapshot.coverage = fixtureCoverage;
            if (bytes(snapshot) > maxBytes) throw new Error('Oversized snapshot');
            this.storeSlice(key, { snapshot }, date);
            return { snapshot };
        } catch (error) {
            const failures = Math.min(5, (previous?.failures ?? 0) + 1);
            const now = this.now();
            const failure = error?.data?.error && Number.isFinite(error.retryAt) ? error :
                unavailable(error?.name === 'TimeoutError' ? 504 : 502,
                    Math.max(now + Math.min(300000, 30000 * 2 ** (failures - 1)), response ? retryTime(response, now) : 0));
            const record = { snapshot: prior, failure, failures };
            this.storeSlice(key, record, date);
            return record;
        }
    }

    storeSlice(key, record, date) {
        if (!date) return this.kv.put(key, record);
        // Keep the four European dates for this Nairobi window, including failed reads.
        const current = fixtureDay(this.now());
        const first = new Date(Date.parse(current) - 2 * 86400000).toISOString().slice(0, 10);
        if (date < first) return;
        const index = this.snapshotVersion + '/dates';
        this.storage.transactionSync(() => {
            const dates = new Set(this.kv.get(index) ?? []);
            dates.add(date);
            for (const old of dates) {
                if (old >= first) continue;
                this.kv.delete(this.snapshotVersion + '/fixtures/date/' + old);
                dates.delete(old);
            }
            this.kv.put(index, [...dates]);
            this.kv.put(key, record);
        });
    }

    async slice(request, path, normalize, date) {
        const key = this.snapshotVersion + path;
        const prior = this.kv.get(key);
        const now = this.now();
        const saved = prior?.snapshot;
        if (saved && (!date || saved.coverage === fixtureCoverage)) {
            const ttl = deadlines(date, saved.data, saved.checked, now);
            if (ttl.freshUntil > now) return { ...saved, ...ttl };
        }
        let record = prior;
        if (!(prior?.failure?.retryAt > now)) {
            if (!this.pending.has(key)) {
                const task = this.refreshSlice(request, path, normalize, date, key, prior)
                    .finally(() => this.pending.delete(key));
                this.pending.set(key, task);
            }
            record = await this.pending.get(key);
        }
        if (!record.snapshot) throw record.failure;
        const { snapshot, failure } = record;
        const ttl = deadlines(date, snapshot.data, snapshot.checked, this.now());
        if (ttl.staleUntil <= this.now()) throw failure ?? unavailable(503, this.now() + minute);
        return { ...snapshot, ...ttl, failure };
    }

    async get(key) {
        const matches = key === 'matches';
        if (!matches && !supportedLeague(key)) return unavailable(503, this.now() + minute);
        const start = this.now();
        const day = fixtureDay(start);
        const slices = [];
        let failure;
        const adapter = sportApiAdapter(async (...args) => {
            try {
                const slice = await this.slice(...args);
                slices.push(slice);
                return matches ? slice.data.map(f => ({ ...f, checkedAt: slice.checked })) : slice.data;
            } catch (error) {
                if (error?.data?.error) failure = error;
                throw error;
            }
        }, this.filter);
        const result = await loadResource(adapter, key, {
            now: () => start, fetch: (url, init) => this.attempt(url, init)
        });
        const now = this.now();
        if (failure) return failure;
        if (result.status !== 200) return unavailable(result.status, now + minute);
        if (matches && day !== fixtureDay(now)) return unavailable(503, now + 1000);
        const midnight = matches ? Date.parse(day + 'T00:00:00+03:00') + 86400000 : Infinity;
        const staleUntil = Math.min(midnight, ...slices.map(s => s.staleUntil));
        if (staleUntil <= now) return unavailable(503, now + 1000);
        const freshUntil = Math.min(midnight, ...slices.map(s => s.freshUntil));
        const retryAt = Math.max(...slices.map(s => s.failure?.retryAt ?? 0));
        const updatedAt = Math.min(...slices.map(s => s.checked));
        const data = { ...result.json, updatedAt, staleUntil, stale: Boolean(retryAt) || freshUntil <= now };
        data.provider = 'sportapi';
        if (matches) {
            data.unavailableCompetitions = [...new Set(this.filter.pending.map(k => k.split(':')[0]))]
                .filter(code => !data.availableCompetitions.includes(code));
        }
        if (retryAt) data.retryAt = retryAt;
        if (bytes(data) > maxBytes) return unavailable(502, now + minute);
        return { status: 200, data, freshUntil: data.stale ? 0 : freshUntil, staleUntil, retryAt };
    }
}
