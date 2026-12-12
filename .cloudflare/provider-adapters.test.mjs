import assert from 'node:assert/strict';
import test from 'node:test';
import { createProvider, createWorker } from './worker.mjs';
import production, { FootballProvider as MaintenanceProvider } from './production-maintenance.mjs';
import { Miniflare, createFetchMock } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRuntime, mockProviderStorage, read } from './local-runtime.mjs';
import { providerSettings } from './providers/settings.mjs';
import { responseLimits } from './providers/validation.mjs';

const start = Date.parse('2026-12-06T20:58:00Z');
const mockEnv = { FOOTBALL_PROVIDER: 'api-football-mock', FOOTBALL_MOCK_SEASON: '2026' };
const footballEnv = { FOOTBALL_PROVIDER: 'football-data', FOOTBALL_DATA_TOKEN: 'synthetic' };
const mockFixture = (id, date = '2026-12-06T20:00:00Z') => ({
    fixture: { id, date, status: { short: 'FT' } }, league: { id: 39 },
    teams: { home: { id: 1, name: 'Home' }, away: { id: 2, name: 'Away' } },
    goals: { home: 1, away: 0 }
});
const legacyFixture = {
    id: 7, utcDate: '2026-12-06T20:00:00Z', status: 'FINISHED',
    competition: { code: 'PL' }, homeTeam: { id: 1, name: 'Home' }, awayTeam: { id: 2, name: 'Away' },
    score: { fullTime: { home: 1, away: 0 } }
};
const table = id => ({ league: { id, season: 2026, standings: [[{
    rank: 1, team: { id: 1, name: 'Home' }, points: 2, goalsDiff: 1, form: 'W',
    all: { played: 1, win: 1, draw: 0, lose: 0, goals: { for: 1, against: 0 } }
}]] } });
const page = (rows, current = 1, total = 1) => Response.json({ response: rows, errors: [], paging: { current, total } });

function lab(handler, time = start, storage = mockProviderStorage()) {
    const calls = [];
    const platform = {
        now: () => time, random: () => 0, fetch: (url, init) => {
            assert.equal(init.redirect, 'manual');
            calls.push({ url, init });
            return handler(url, init);
        }
    };
    return {
        calls, platform, at: value => { time = value; },
        coordinator: env => createProvider(storage, undefined, platform, providerSettings(env, true))
    };
}

test('explicit adapters preserve contracts, official points and independent IDs and snapshots', async () => {
    const h = lab((url, init) => {
        if (url.hostname === 'api.football-data.org') {
            assert.equal(init.headers['X-Auth-Token'], 'synthetic');
            return Response.json({ matches: [legacyFixture] });
        }
        assert.equal(url.hostname, 'api-football.mock.invalid');
        assert.deepEqual(init.headers, {});
        return url.pathname === '/fixtures' ? page([mockFixture(7)]) : page([table(Number(url.searchParams.get('league')))]);
    });
    const legacy = await h.coordinator(footballEnv).get('matches');
    const mock = await h.coordinator(mockEnv).get('matches');
    assert.equal(legacy.data.matchesData.maanta[0].id, '7');
    assert.equal(mock.data.matchesData.maanta[0].id, 'api-football:7');
    assert.deepEqual(Object.keys(mock.data).sort(), Object.keys(legacy.data).sort());
    assert.equal((await h.coordinator(footballEnv).get('matches')).data.updatedAt, legacy.data.updatedAt);
    for (const [code, providerId] of Object.entries({ PL: 39, PD: 140, SA: 135, BL1: 78, FL1: 61, CL: 2 })) {
        const result = await h.coordinator(mockEnv).get(code);
        assert.equal(result.data.standingsSource, 'official');
        assert.equal(result.data.standings[0].points, 2);
        assert.equal(result.data.standings[0].teamId, undefined);
        assert.equal(h.calls.at(-1).url.searchParams.get('league'), String(providerId));
    }
    assert.equal(h.calls.length, 8);
    assert.equal(providerSettings(mockEnv), null);
    assert.equal(providerSettings({ ...footballEnv, FOOTBALL_PROVIDER: 'unrecognized' }), null);
});

test('pagination charges every page, denies partial snapshots, and keeps daily quota across restarts', async () => {
    const h = lab(url => {
        const index = Number(url.searchParams.get('page'));
        return page([mockFixture(index)], index, 3);
    });
    const env = { ...mockEnv, FOOTBALL_DAILY_LIMIT: '2' };
    const denied = await h.coordinator(env).get('matches');
    assert.equal(denied.status, 429);
    assert.equal(denied.retryAt, Date.parse('2026-12-07T00:00:00Z'));
    assert.equal(denied.data.matchesData, undefined);
    assert.equal((await h.coordinator(env).get('PL')).status, 429);
    assert.equal(h.calls.length, 2);
    h.at(denied.retryAt);
    assert.equal((await h.coordinator({ ...env, FOOTBALL_DAILY_LIMIT: '3' }).get('matches')).status, 200);
    assert.equal(h.calls.length, 5);
});

test('failed attempts and retries share a budget across schema variants', async () => {
    let fail = true;
    const h = lab(url => {
        if (fail) throw new Error('Synthetic network failure');
        return page([mockFixture(1)]);
    });
    const env = { ...mockEnv, FOOTBALL_DAILY_LIMIT: '2' };
    assert.equal((await h.coordinator(env).get('matches')).status, 502);
    h.at(start + 61_000);
    assert.equal((await h.coordinator(env).get('matches')).status, 502);
    h.at(start + 130_000);
    fail = false;
    assert.equal((await h.coordinator({ ...env, FOOTBALL_MOCK_SEASON: '2027' }).get('matches')).status, 429);
    assert.equal(h.calls.length, 2);
    assert.equal(providerSettings(mockEnv, true).dailyBudget, 100);
});

test('malformed pages or provider errors preserve only last-good same-day data and never fall back', async () => {
    let bad = false;
    const h = lab(url => {
        assert.equal(url.hostname, 'api-football.mock.invalid');
        return page([bad ? { fixture: { id: 2, date: 'invalid' } } : mockFixture(7)]);
    });
    const good = await h.coordinator(mockEnv).get('matches');
    assert.equal(good.data.stale, false);
    bad = true;
    h.at(start + 61_000);
    const stale = await h.coordinator(mockEnv).get('matches');
    assert.equal(stale.data.stale, true);
    assert.equal(stale.data.updatedAt, good.data.updatedAt);
    h.at(Date.parse('2026-12-06T21:00:00Z'));
    assert.equal((await h.coordinator(mockEnv).get('matches')).status, 502);
    for (const response of [() => page([], 1, 5), () => Response.json({ errors: { quota: 'mock' }, paging: { current: 1, total: 1 }, response: [] })]) {
        const isolated = lab(response);
        assert.equal((await isolated.coordinator(mockEnv).get('matches')).status, 502);
        assert.equal(isolated.calls.length, 1);
    }
});

test('malformed standings in an observed new season never serve the previous season', async () => {
    let season = '2026-08-01';
    const h = lab(() => Response.json({
        season: { startDate: season },
        standings: [{ type: 'TOTAL', table: season.startsWith('2026')
            ? [{ position: 1, playedGames: 1, team: { id: 1, name: 'Home' } }]
            : [{ position: 1, playedGames: 'invalid' }] }]
    }));
    const coordinator = h.coordinator(footballEnv);
    assert.equal((await coordinator.get('PL')).status, 200);
    season = '2027-08-01';
    h.at(start + 5 * 60_000 + 1);
    const failure = await coordinator.get('PL');
    assert.equal(failure.status, 502);
    assert.equal(failure.data.standings, undefined);
});

test('edge cache isolates providers and mock seasons, and rejects account aliases', async () => {
    const values = new Map();
    const objects = [];
    const keys = [];
    const pending = [];
    const worker = createWorker({
        now: () => start, allowMock: true,
        cache: {
            match: async key => { keys.push(key); return values.get(key)?.clone(); },
            put: async (key, entry) => { values.set(key, entry.clone()); }
        }
    });
    const call = env => worker.fetch(new Request('https://www.tv96live.org/api/matches/'), {
        ...env, PROVIDER_COORDINATOR: { getByName(name) {
            objects.push(name);
            return { fetch: async () => Response.json({
                status: 200, data: { dates: { maanta: '2026-12-06' }, name },
                freshUntil: start + 60_000, staleUntil: start + 180_000
            }) };
        } }
    }, { waitUntil: task => pending.push(task) });
    for (const env of [footballEnv, mockEnv, { ...mockEnv, FOOTBALL_MOCK_SEASON: '2027' }, footballEnv]) {
        assert.equal((await call(env)).status, 200);
        await Promise.all(pending);
    }
    assert.deepEqual(objects, ['football-data', 'api-football-mock:default', 'api-football-mock:default']);
    assert.equal(values.size, 3);
    assert.equal((await call({ ...footballEnv, FOOTBALL_PROVIDER_ACCOUNT: 'new-alias' })).status, 500);
    assert.equal(objects.length, 3);
    assert(keys.every(key => !key.includes('synthetic')));
});

test('Football-Data.org ignores unsupported malformed fixtures before strict normalization', async () => {
    const unsupported = { id: 8, utcDate: 'invalid', competition: { code: 'UNSUPPORTED' } };
    const h = lab(() => Response.json({ matches: [legacyFixture, unsupported], resultSet: { count: 2 } }));
    const result = await h.coordinator(footballEnv).get('matches');
    assert.equal(result.status, 200);
    assert.equal(result.data.stale, false);
    assert.deepEqual(result.data.matchesData.maanta.map(fixture => fixture.id), ['7']);
});

test('malformed supported fixtures are dropped and surviving fixtures remain explicitly stale', async () => {
    const malformed = [
        { ...legacyFixture, id: 8, utcDate: 'invalid' },
        { ...legacyFixture, id: undefined },
        { ...legacyFixture, id: 9, competition: undefined },
        { ...legacyFixture, id: 11, competition: { code: 'invalid code' } },
        { ...legacyFixture, id: 10, score: { fullTime: { home: '1' } } },
        null
    ];
    const h = lab(() => Response.json({ matches: [legacyFixture, ...malformed] }));
    const result = await h.coordinator(footballEnv).get('matches');
    assert.equal(result.status, 200);
    assert.equal(result.data.stale, true);
    assert.equal(result.freshUntil, undefined);
    assert.deepEqual(result.data.matchesData.maanta.map(fixture => fixture.id), ['7']);
    assert.deepEqual(await h.coordinator(footballEnv).get('matches'), result);
    assert.equal(h.calls.length, 1);
    for (const body of [{ matches: malformed }, { matches: {} }, { matches: [legacyFixture], resultSet: { count: 2 } }]) {
        const isolated = lab(() => Response.json(body));
        assert.equal((await isolated.coordinator(footballEnv).get('matches')).status, 502);
    }
    const empty = lab(() => Response.json({ matches: [] }));
    assert.equal((await empty.coordinator(footballEnv).get('matches')).data.stale, false);
});

test('quota ceilings and stable object identity prevent configuration and credential bypass', async () => {
    for (const [env, values] of [[footballEnv, { FOOTBALL_ROLLING_LIMIT: '9', FOOTBALL_DAILY_LIMIT: '11521' }],
        [mockEnv, { FOOTBALL_ROLLING_LIMIT: '9', FOOTBALL_DAILY_LIMIT: '101' }]]) {
        for (const [key, value] of Object.entries(values)) {
            assert.equal(providerSettings({ ...env, [key]: value }, true), null);
        }
        assert.equal(providerSettings({ ...env, FOOTBALL_PROVIDER_ACCOUNT: 'rotate-to-new-scope' }, true), null);
    }
    const h = lab(() => Response.json({ matches: [] }));
    const first = { ...footballEnv, FOOTBALL_DAILY_LIMIT: '1' };
    const rotated = { ...first, FOOTBALL_DATA_TOKEN: 'rotated-synthetic', FOOTBALL_PROVIDER_ACCOUNT: 'default' };
    assert.equal(providerSettings(first).objectName, providerSettings(rotated).objectName);
    assert.equal((await h.coordinator(first).get('matches')).status, 200);
    h.at(start + 61_000);
    assert.equal((await h.coordinator(rotated).get('PL')).status, 429);
    assert.equal(h.calls.length, 1);
});

test('bounded streaming rejects oversized bodies with omitted or misleading headers and preserves stale snapshots', async () => {
    const limit = responseLimits.fixtures.bytes;
    let delivered = 0;
    let cancelled = 0;
    for (const headers of [{}, { 'content-length': '10' }, { 'content-length': String(limit + 1) }]) {
        delivered = 0;
        const h = lab(() => new Response(new ReadableStream({
            pull(controller) {
                delivered++;
                if (delivered > 4) { controller.close(); return; }
                controller.enqueue(new Uint8Array((limit / 2) + 1));
            },
            cancel() { cancelled++; }
        }), { headers }));
        assert.equal((await h.coordinator(footballEnv).get('matches')).status, 502);
        assert(delivered < 4);
    }
    assert.equal(cancelled, 3);

    const json = JSON.stringify({ matches: [legacyFixture] });
    const bytes = new TextEncoder().encode(json);
    const valid = lab(() => new Response(new ReadableStream({
        start(controller) {
            controller.enqueue(bytes.slice(0, 8));
            controller.enqueue(bytes.slice(8));
            controller.close();
        }
    })));
    assert.equal((await valid.coordinator(footballEnv).get('matches')).status, 200);

    let misleading = false;
    const h = lab(() => new Response(json, {
        headers: { 'content-length': String(bytes.length + (misleading ? 1 : 0)) }
    }));
    const seed = await h.coordinator(footballEnv).get('matches');
    h.at(start + 61_000);
    misleading = true;
    const stale = await h.coordinator(footballEnv).get('matches');
    assert.equal(stale.data.stale, true);
    assert.equal(stale.data.updatedAt, seed.data.updatedAt);
});

test('row bounds and pagination completeness reject responses below the byte cap', async () => {
    for (const [env, key, response] of [
        [footballEnv, 'matches', () => Response.json({ matches: Array(responseLimits.fixtures.rows + 1).fill({}) })],
        [footballEnv, 'PL', () => Response.json({ standings: [{ type: 'TOTAL', table: Array(responseLimits.standings.rows + 1).fill({}) }] })],
        [mockEnv, 'matches', url => {
            const index = Number(url.searchParams.get('page'));
            return page(Array(257).fill(mockFixture(index)), index, 2);
        }],
        [mockEnv, 'matches', () => page([], 1, 2)],
        [mockEnv, 'matches', () => Response.json({ paging: { current: 1, total: 1 }, response: [], errors: [], results: 1 })]
    ]) {
        const h = lab(response);
        assert.equal((await h.coordinator(env).get(key)).status, 502);
    }
    const fallback = lab(url => url.pathname.endsWith('/standings')
        ? Response.json({ standings: [{ type: 'TOTAL', table: [{ position: 1, playedGames: 0, team: { id: 1 } }] }] })
        : Response.json({ matches: Array(responseLimits.results.rows + 1).fill({}) }));
    assert.equal((await fallback.coordinator(footballEnv).get('PL')).status, 502);
    assert.equal(fallback.calls.length, 2);
});

test('production maintenance entry point ignores live settings and does not access the coordinator', async () => {
    const trap = () => { throw new Error('Unexpected I/O'); };
    const env = {
        ...footballEnv, FOOTBALL_PROVIDER_MODE: 'live',
        get PROVIDER_COORDINATOR() { return trap(); },
        ASSETS: { fetch: () => Response.json('static') }
    };
    for (const path of ['/api/matches', '/api/standings?league=CL', '/api/matches/']) {
        for (const method of ['GET', 'HEAD', 'POST']) {
            const response = await production.fetch(new Request('https://www.tv96live.org' + path, { method }), env, { waitUntil: trap });
            assert.equal(response.status, 503);
            assert.equal(response.headers.get('retry-after'), '300');
            assert.equal(response.headers.get('cache-control'), 'no-store');
        }
    }
    const object = new MaintenanceProvider({ get storage() { return trap(); } }, env);
    assert.equal((await object.fetch(new Request('https://provider.internal/matches'))).status, 503);
    assert.equal(await (await production.fetch(new Request('https://www.tv96live.org/'), env)).json(), 'static');
});

test('daily quota survives a real SQLite workerd restart, including a failed upstream attempt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tv96-daily-quota-'));
    const mocks = createFetchMock();
    mocks.disableNetConnect();
    mocks.get('https://api.football-data.org').intercept({ path: /^\/v4\/matches\?/ }).reply(500, {});
    const bindings = { ...footballEnv, FOOTBALL_DAILY_LIMIT: '1' };
    let runtime = makeRuntime(mocks, bindings, undefined, directory);
    try {
        const origin = 'https://www.tv96live.org';
        const failed = await runtime.dispatchFetch(origin + '/api/matches');
        assert.equal(failed.status, 502);
        await failed.text();
        assert.equal(mocks.pendingInterceptors().length, 0);
        await runtime.dispose();
        const restarted = createFetchMock();
        restarted.disableNetConnect();
        runtime = makeRuntime(restarted, bindings, undefined, directory);
        const blocked = await runtime.dispatchFetch(origin + '/api/standings?league=PL');
        assert.equal(blocked.status, 429);
        assert(Number(blocked.headers.get('retry-after')) > 0);
        await blocked.text();
    } finally {
        await runtime.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

test('workerd maintenance exposes static assets and retired 404s while blocking football I/O', async () => {
    const mocked = createFetchMock();
    mocked.disableNetConnect();
    const config = { ...JSON.parse(read('.cloudflare/wrangler.jsonc')), main: 'production-maintenance.mjs' };
    const runtime = makeRuntime(mocked, { ...footballEnv, FOOTBALL_PROVIDER_MODE: 'live' }, config);
    try {
        const origin = 'https://www.tv96live.org';
        for (const route of ['/api/matches', '/api/matches/', '/api/standings?league=CL']) {
            for (const method of ['GET', 'HEAD']) {
                const response = await runtime.dispatchFetch(origin + route, { method });
                assert.equal(response.status, 503);
                assert.equal(response.headers.get('retry-after'), '300');
                await response.text();
            }
        }
        for (const [route, status] of [['/articles/32', 200], ['/watch-live', 404], ['/sw.js', 200]]) {
            const response = await runtime.dispatchFetch(origin + route);
            assert.equal(response.status, status);
            await response.text();
        }
    } finally { await runtime.dispose(); }
});

test('maintenance probe fails closed and forwards only a credential-free HEAD on the allowlist in workerd', async t => {
    const credential = 'tv96-probe:' + 'a'.repeat(64);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential));
    const calls = [];
    let downstream = 503;
    const outbound = createFetchMock();
    outbound.disableNetConnect();
    const verifier = Buffer.from(hash).toString('hex');
    const opts = {
        modules: true, scriptPath: fileURLToPath(new URL('./maintenance-probe.mjs', import.meta.url)),
        compatibilityDate: '2026-08-06', fetchMock: outbound,
        serviceBindings: { PRODUCTION: async request => {
            calls.push(request);
            return new Response(null, { status: downstream, headers: { 'retry-after': '300', 'cache-control': 'no-store' } });
        } }
    };
    const missing = new Miniflare(opts);
    const runtime = new Miniflare({ ...opts, bindings: { PROBE_BASIC_VERIFIER: verifier } });
    t.after(async () => { await Promise.all([runtime.dispose(), missing.dispose()]); });
    const auth = 'Basic ' + btoa(credential);
    const check = async (route, status, options = {}, instance = runtime) => {
        const response = await instance.dispatchFetch('https://probe.invalid' + route, { ...options, redirect: 'manual' });
        assert.equal(response.status, status);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        assert.match(response.headers.get('x-robots-tag'), /noindex/);
        assert.equal(await response.text(), '');
        return response;
    };
    await check('/api/matches', 503, {}, missing);
    await check('/api/matches', 401);
    await check('/api/matches', 401, { headers: { authorization: 'Basic ' + btoa('tv96-probe:' + 'b'.repeat(64)) } });
    for (const route of ['/api/matches/', '/watch-live', '/api/standings?league=CL', '/api/matches?url=https://example.invalid']) {
        await check(route, 404, { headers: { authorization: auth } });
    }
    await check('/api/matches', 405, { method: 'POST', headers: { authorization: auth } });
    assert.equal(calls.length, 0);
    const response = await check('/api/matches', 503, { headers: { authorization: auth, cookie: 'example=synthetic' } });
    assert.equal(response.headers.get('x-tv96-maintenance-probe'), 'verified');
    await check('/api/standings?league=PL', 503, { method: 'HEAD', headers: { authorization: auth } });
    assert(calls.every(request => request.method === 'HEAD' && !request.headers.has('authorization') &&
        !request.headers.has('cookie') && new URL(request.url).hostname === 'www.tv96live.org'));
    downstream = 200;
    assert.equal((await check('/api/matches', 502, { headers: { authorization: auth } })).headers.get('x-tv96-maintenance-probe'), null);
});
