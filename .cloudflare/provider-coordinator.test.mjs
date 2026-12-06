import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFetchMock } from 'miniflare';
import { createProvider } from './worker.mjs';
import { makeRuntime, mockProviderStorage, read, secret } from './local-runtime.mjs';

const start = Date.parse('2026-12-06T20:59:30Z');
const host = 'https://api.football-data.org';
const leagues = ['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL'];
const standings = (playedGames, startDate = '2026-08-01') => ({
    season: { startDate, endDate: '2027-05-30' },
    standings: [{ type: 'TOTAL', table: [1, 2].map(id => ({
        position: id, team: { id, name: 'Team ' + id }, playedGames
    })) }]
});
const results = { matches: [{
    utcDate: '2026-12-05T10:00:00Z', status: 'FINISHED', homeTeam: { id: 1 }, awayTeam: { id: 2 },
    score: { fullTime: { home: 2, away: 1 } }
}] };

function harness(mock, initial = start) {
    const storage = mockProviderStorage();
    let time = initial;
    const calls = [];
    const restart = () => createProvider(storage, secret, {
        now: () => time, random: () => 0,
        fetch: (url, init) => {
            assert.equal(init.redirect, 'manual');
            calls.push(new URL(url));
            return mock(calls.at(-1));
        }
    });
    return { restart, calls, now: () => time, advance: ms => { time += ms; } };
}

test('staging and production own separate SQLite namespaces and retain their asset routing', () => {
    const [production, staging] = ['wrangler.jsonc', 'wrangler.staging.jsonc'].map(file =>
        JSON.parse(read('.cloudflare/' + file)));
    assert.notEqual(staging.name, production.name);
    for (const config of [production, staging]) {
        assert.deepEqual(config.durable_objects.bindings, [{ name: 'PROVIDER_COORDINATOR', class_name: 'FootballProvider' }]);
        assert.deepEqual(config.migrations, [{ tag: 'provider-v1', new_sqlite_classes: ['FootballProvider'] }]);
        assert.equal(config.workers_dev, false);
        assert.equal(config.preview_urls, false);
    }
    assert.equal(staging.assets.run_worker_first, true);
    assert(production.assets.run_worker_first.includes('/api/*'));
    assert(!production.assets.run_worker_first.includes('/*'));
});

test('SQLite Workerd requests arriving concurrently share one provider response', async () => {
    const mock = createFetchMock();
    mock.disableNetConnect();
    mock.get(host).intercept({ path: /^\/v4\/matches\?/ }).reply(200, { matches: [] }).delay(100);
    const runtime = makeRuntime(mock);
    try {
        const responses = await Promise.all(Array.from({ length: 12 }, (_, index) =>
            runtime.dispatchFetch(`https://edge-${index}.tv96.test/api/matches`)));
        assert(responses.every(response => response.status === 200));
        const payloads = await Promise.all(responses.map(response => response.json()));
        assert.equal(new Set(payloads.map(payload => payload.updatedAt)).size, 1);
        mock.assertNoPendingInterceptors();
    } finally {
        await runtime.dispose();
    }
});

test('Workerd restart retains a snapshot and an upstream cooldown in SQLite', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tv96-quota-test-'));
    const mock = createFetchMock();
    mock.disableNetConnect();
    mock.get(host).intercept({ path: '/v4/competitions/PL/standings' }).reply(200, standings(3));
    mock.get(host).intercept({ path: '/v4/competitions/CL/standings' })
        .reply(429, {}, { headers: { 'Retry-After': '120' } });
    let runtime;
    try {
        const get = league => runtime.dispatchFetch('https://persistence.tv96.test/api/standings?league=' + league);
        runtime = makeRuntime(mock, undefined, undefined, directory);
        const first = await (await get('PL')).json();
        assert.equal(first.standings[0].played, 3);
        assert.equal((await get('CL')).status, 429);
        mock.assertNoPendingInterceptors();
        await runtime.dispose();
        runtime = makeRuntime(mock, undefined, undefined, directory);
        assert.equal((await (await get('PL')).json()).updatedAt, first.updatedAt);
        const blocked = await get('SA');
        assert.equal(blocked.status, 429);
        assert(Number(blocked.headers.get('retry-after')) > 60);
    } finally {
        await runtime?.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

test('rolling quota counts failed, concurrent and fallback attempts and survives restart', async () => {
    const lab = harness(url => {
        if (url.pathname === '/v4/matches') throw new DOMException('mock timeout', 'TimeoutError');
        return Response.json(url.searchParams.has('status') ? results : standings(0));
    });
    let coordinator = lab.restart();
    assert.equal((await coordinator.get('matches')).status, 504);
    await Promise.all(leagues.map(league => coordinator.get(league)));
    assert.equal(lab.calls.length, 8);
    assert.equal(lab.calls.filter(url => url.searchParams.has('status')).length, 1);
    coordinator = lab.restart();
    lab.advance(59_999);
    const blocked = await coordinator.get('matches');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.retryAt, start + 60_000);
    assert.equal(lab.calls.length, 8);
    lab.advance(1);
    assert.equal((await coordinator.get('matches')).status, 504);
    assert.equal(lab.calls.length, 9);
});

test('numeric and HTTP-date Retry-After persist quota-wide and back off exponentially', async () => {
    let header = '20';
    const lab = harness(() => new Response('private mock detail', {
        status: 429, headers: header ? { 'retry-after': header } : {}
    }));
    assert.equal((await lab.restart().get('PL')).retryAt, start + 30_000);
    lab.advance(29_999);
    assert.equal((await lab.restart().get('CL')).status, 429);
    assert.equal(lab.calls.length, 1);
    lab.advance(1);
    header = new Date(lab.now() + 420_000).toUTCString();
    const result = await lab.restart().get('CL');
    assert.equal(result.retryAt, lab.now() + 420_000);
    assert.doesNotMatch(JSON.stringify(result), /private mock detail/);
    lab.advance(420_000);
    header = undefined;
    assert.equal((await lab.restart().get('SA')).retryAt, lab.now() + 120_000);
    assert.equal(lab.calls.length, 3);
});

test('same-day snapshots expire and Nairobi rollover never serves the previous fixture day', async () => {
    let status = 200;
    const lab = harness(() => Response.json({ matches: [] }, { status }), start - 120_000);
    const first = await lab.restart().get('matches');
    assert.equal(first.data.dates.maanta, '2026-12-06');
    lab.advance(60_000);
    status = 500;
    const stale = await lab.restart().get('matches');
    assert.equal(stale.data.stale, true);
    assert.equal(stale.data.updatedAt, first.data.updatedAt);
    lab.advance(90_000);
    const nextDay = await lab.restart().get('matches');
    assert.equal(nextDay.status, 502);
    assert.equal(nextDay.data.matchesData, undefined);
    status = 200;
    lab.advance(31_000);
    assert.equal((await lab.restart().get('matches')).data.dates.maanta, '2026-12-07');
    status = 500;
    lab.advance(181_000);
    assert.equal((await lab.restart().get('matches')).status, 502);
});

test('empty tables skip fallback, while full-season calculated results are reused by season', async () => {
    let empty = true;
    let season = '2026-08-01';
    const lab = harness(url => {
        const data = empty ? { standings: [{ type: 'TOTAL', table: [] }] } : standings(0, season);
        return Response.json(url.searchParams.has('status') ? results : data);
    });
    const first = await lab.restart().get('PL');
    assert.deepEqual(first.data.standings, []);
    assert.equal(lab.calls.length, 1);
    empty = false;
    lab.advance(300_000);
    assert.equal((await lab.restart().get('PL')).data.standings[0].points, 3);
    assert.equal(lab.calls[2].searchParams.get('season'), '2026');
    lab.advance(300_000);
    assert.equal((await lab.restart().get('PL')).data.standingsSource, 'calculated-from-finished-matches');
    assert.equal(lab.calls.length, 4);
    lab.advance(300_000);
    season = '2027-08-01';
    await lab.restart().get('PL');
    assert.equal(lab.calls[5].searchParams.get('season'), '2027');
});

test('a failed fallback preserves a stale table only within the same season', async () => {
    let season = '2026-08-01';
    let played = 3;
    const lab = harness(url => url.searchParams.has('status')
        ? new Response(null, { status: 503 })
        : Response.json(standings(played, season)));
    const first = await lab.restart().get('PL');
    assert.equal(first.data.standingsSource, 'official');
    played = 0;
    lab.advance(300_000);
    const stale = await lab.restart().get('PL');
    assert.equal(stale.data.stale, true);
    assert.equal(stale.data.standings[0].played, 3);
    season = '2027-08-01';
    lab.advance(31_000);
    assert.equal((await lab.restart().get('PL')).status, 502);
});
