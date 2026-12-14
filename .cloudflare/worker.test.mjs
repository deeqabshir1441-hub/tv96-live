import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createFetchMock } from 'miniflare';
import { createWorker } from './worker.mjs';
import { makeRuntime, mockProviderBinding, read, secret } from './local-runtime.mjs';

const origin = 'https://www.tv96live.org';
const leagueCodes = ['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL'];
const footballHost = 'https://api.football-data.org';
const mockTable = { standings: [{ type: 'TOTAL', table: [{
    position: 1, team: { id: 1, name: 'Arsenal' }, playedGames: 1, won: 1, points: 3
}] }] };
const nairobiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
const dateAt = offset => new Date(Date.parse(nairobiDate + 'T12:00:00Z') + offset * 86_400_000).toISOString();
const fixture = (offset, id) => ({
    id, utcDate: dateAt(offset), status: offset < 0 ? 'FINISHED' : 'TIMED',
    competition: { code: 'PL' }, homeTeam: { id: 1, name: 'Arsenal' },
    awayTeam: { id: 2, name: 'Liverpool' }, score: { fullTime: { home: 2, away: 1 } }
});
const mockFixtures = { matches: [fixture(-1, 1), fixture(0, 2), fixture(1, 3)] };

test('local workerd serves the published build with canonical routes and no archived assets', async () => {
    const outbound = createFetchMock();
    outbound.disableNetConnect();
    const runtime = makeRuntime(outbound);
    const get = (route, options = {}) => runtime.dispatchFetch(origin + route, { redirect: 'manual', ...options });
    try {
        const sitemap = await (await get('/sitemap.xml')).text();
        const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]));
        assert.equal(urls.length, 24);
        assert.equal(new Set(urls.map(url => url.href)).size, 24);
        assert.equal(urls.filter(url => url.pathname.startsWith('/articles/')).length, 16);
        for (const url of urls) {
            const page = await get(url.pathname);
            assert.equal(page.status, 200, url.pathname);
            const html = await page.text();
            assert(html.includes(`rel="canonical" href="${url.href}"`), url.pathname);
            const eligible = url.pathname.startsWith('/articles/') || ['/news','/about'].includes(url.pathname);
            assert.equal(/adsbygoogle/.test(html), eligible, url.pathname);
            if (eligible) assert(html.includes('ca-pub-9924964891667864'));
            assert(!html.includes('/_vercel/insights/'));
        }
        for (const [route, destination] of [
            ['/articles/8?old=1', '/articles/10'], ['/articles/20.html?id=5', '/articles/12'],
            ['/articles/25.html', '/articles/14'], ['/article-template.html?id=32&old=1', '/articles/32'],
            ['/articles/32.html', '/articles/32'], ['/standings.html?league=La%20Liga', '/standings?league=La%20Liga'],
            ['/news.html?category=Football%20Guides', '/news?category=Football%20Guides']
        ]) {
            const response = await get(route);
            assert.equal(response.status, 308, route);
            const actual = new URL(response.headers.get('location'), origin);
            assert.equal(actual.pathname + actual.search, destination, route);
            assert.equal((await get(destination)).status, 200, destination);
        }
        for (const route of ['/watch-live','/watch-live.html?streaming=true','/watch-live1','/match-ids','/match-ids.html',
            '/streams.js','/history-data.js','/site-config.js','/banner/poster%20.png','/bundle.min.css',
            '/articles/99999','/article-template?id=3&id=9','/.editorial/article-content.js','/.git/config','/worker.mjs']) {
            const response = await get(route, { headers: { 'Sec-Fetch-Mode': 'navigate' } });
            assert.equal(response.status, 404, route);
            assert.doesNotMatch(await response.text(), /adsbygoogle|<video\b|<iframe\b|\.m3u8/i, route);
        }
        const verify = '/googleae8e7d185b7c98c3.html';
        const verification = await get(verify);
        assert.equal(verification.status, 200);
        assert.equal(await verification.text(), read(verify.slice(1)));
        assert.equal(verification.headers.get('x-robots-tag'), 'noindex');
        assert.equal(await (await get('/ads.txt')).text(), read('ads.txt'));
        assert.equal(await (await get('/robots.txt')).text(), read('robots.txt'));
        assert.equal(await (await get('/sw.js')).text(), read('sw.js'));
        const illustration = await get('/images/articles/academy-training.webp');
        assert.deepEqual(Buffer.from(await illustration.arrayBuffer()), fs.readFileSync(new URL('../images/articles/academy-training.webp', import.meta.url)));
    } finally { await runtime.dispose(); }
});

test('workerd invokes the football API with the private binding and preserves all six competitions', async () => {
    const outbound = createFetchMock();
    outbound.disableNetConnect();
    const upstream = outbound.get(footballHost);
    const headers = { 'x-auth-token': secret };
    upstream.intercept({ path: /^\/v4\/matches\?/, headers }).reply(200, mockFixtures);
    for (const league of leagueCodes) upstream.intercept({ path: `/v4/competitions/${league}/standings`, headers }).reply(200, mockTable);
    const runtime = makeRuntime(outbound);
    const get = route => runtime.dispatchFetch(origin + route);
    try {
        const response = await get('/api/matches');
        assert.equal(response.status, 200);
        const data = await response.json();
        assert.deepEqual(Object.values(data.matchesData).map(matches => matches.map(match => match.id)), [['1'], ['2'], ['3']]);
        for (const matches of Object.values(data.matchesData)) for (const match of matches) {
            assert(!Object.hasOwn(match, 'url') && !Object.hasOwn(match, 'overlayText'));
        }
        for (const league of leagueCodes) {
            const response = await get('/api/standings?league=' + league);
            assert.equal(response.status, 200, league);
            const standings = await response.json();
            assert.equal(standings.standingsSource, 'official');
            assert.equal(standings.standings[0].name, 'Arsenal');
        }
        assert.equal((await get('/api/matches?cache-probe=1')).status, 200);
        assert.equal((await get('/api/standings?league=pl')).status, 200);
        assert.equal((await get('/api/standings?league=EL')).status, 400);
        assert.equal((await runtime.dispatchFetch(origin + '/api/matches', { method: 'POST' })).status, 405);
        outbound.assertNoPendingInterceptors();
    } finally { await runtime.dispose(); }
});

test('cache hits, stale match fallback, timeouts, and errors have the expected public response', async () => {
    let now = Date.parse(nairobiDate + 'T12:00:00Z');
    let calls = 0;
    let mode = 'ok';
    const memory = new Map();
    const platform = {
        now: () => now,
        cache: { match: async key => {
            const item = memory.get(key);
            return item && item.expires > now ? item.response.clone() : undefined;
        }, put: async (key, response) => {
            const ttl = Number(response.headers.get('cache-control').match(/max-age=(\d+)/)[1]);
            memory.set(key, { response: response.clone(), expires: now + ttl * 1000 });
        } },
        fetch: async () => {
            calls++;
            if (mode === 'timeout') throw new DOMException('mock timeout', 'TimeoutError');
            if (mode === 'rate') return Response.json({ message: secret }, { status: 429 });
            return Response.json(mockFixtures);
        }
    };
    const worker = createWorker(platform);
    const coordinator = mockProviderBinding(platform);
    const get = (route, bindings = { FOOTBALL_DATA_TOKEN: secret, PROVIDER_COORDINATOR: coordinator }) => worker.fetch(new Request(origin + route), bindings, { waitUntil() {} });
    assert.equal((await get('/api/matches')).status, 200);
    const fresh = await get('/api/matches?tracking=1');
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get('x-tv96-cached-at'), null);
    assert.equal(calls, 1);
    now += 61_000;
    mode = 'rate';
    const stale = await get('/api/matches');
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('cache-control'), 'no-store');
    const staleData = await stale.json();
    assert.equal(staleData.stale, true);
    assert.equal(stale.headers.get('retry-after'), '30');
    assert.equal(staleData.updatedAt, now - 61_000);
    assert.equal(staleData.matchesData.maanta[0].id, '2');
    assert.equal((await (await get('/api/matches')).json()).stale, true);
    assert.equal(calls, 2, 'Backoff avoids a second provider failure request');
    now += 120_000;
    mode = 'timeout';
    const timeout = await get('/api/matches');
    assert.equal(timeout.status, 504);
    assert.equal(timeout.headers.get('cache-control'), 'no-store');
    assert.equal((await get('/api/standings?league=PL')).status, 504);
    assert.equal((await get('/api/matches', {})).status, 500);
    now += 60_000;
    assert.equal((await get('/api/matches', { FOOTBALL_DATA_TOKEN: secret })).status, 503);
});

test('production service-worker script migrates the previous cache and retains its offline fallback', async () => {
    const handlers = new Map();
    const caches = new Map([['daawo-hadda-v1', ['/watch-live.html']]]);
    vm.runInNewContext(read('.cloudflare/public/sw.js'), {
        self: { addEventListener: (event, handler) => handlers.set(event, handler) },
        caches: {
            open: async key => ({ addAll: async paths => caches.set(key, [...paths]) }),
            delete: async key => caches.delete(key),
            match: async route => route
        },
        fetch: async () => { throw new Error('offline'); }
    });
    const event = async name => {
        let task;
        handlers.get(name)({ waitUntil: value => { task = value; } });
        await task;
    };
    await event('install');
    await event('activate');
    assert(!caches.has('daawo-hadda-v1'));
    assert(caches.get('daawo-hadda-v2').includes('/offline.html'));
    assert(!caches.get('daawo-hadda-v2').some(value => /watch-live|streams|match-ids/.test(value)));
    let response;
    handlers.get('fetch')({ request: { mode: 'navigate' }, respondWith: value => { response = value; } });
    assert.equal(await response, '/offline.html');
});

test('calculated standings retain chronological form for unordered and tied kickoffs', async () => {
    const table = { standings: [{ type: 'TOTAL', table: [
        { position: 1, team: { id: 1, name: 'Arsenal' }, playedGames: 0 },
        { position: 2, team: { id: 2, name: 'Liverpool' }, playedGames: 0 }
    ] }] };
    const results = [
        [4, 3, 1], [0, 1, 0], [6, 0, 2], [2, 1, 1], [1, 0, 1], [4, 2, 0]
    ].map(([day, home, away], index) => ({
        ...fixture(day, index + 20), status: 'FINISHED',
        homeTeam: { id: 1 }, awayTeam: { id: 2 },
        score: { fullTime: { home, away } }
    }));
    const platform = {
        now: Date.now,
        cache: { match: async () => undefined, put: async () => {} },
        fetch: async url => Response.json(String(url).endsWith('/standings') ? table : { matches: results })
    };
    const worker = createWorker(platform);
    const response = await worker.fetch(new Request(origin + '/api/standings?league=PL'),
        { FOOTBALL_DATA_TOKEN: secret, PROVIDER_COORDINATOR: mockProviderBinding(platform) }, { waitUntil() {} });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.standingsSource, 'calculated-from-finished-matches');
    const arsenal = body.standings.find(team => team.name === 'Arsenal');
    assert.deepEqual(
        [arsenal.position, arsenal.played, arsenal.points, arsenal.goalsFor, arsenal.goalsAgainst, arsenal.form],
        [1, 6, 10, 7, 5, 'LDWWL']
    );
});
