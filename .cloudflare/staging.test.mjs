import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { createFetchMock } from 'miniflare';
import { makeRuntime, read, secret } from './local-runtime.mjs';

const config = JSON.parse(read('.cloudflare/wrangler.staging.jsonc'));
const production = JSON.parse(read('.cloudflare/wrangler.jsonc'));
const origin = 'https://tv96-staging.test';
const credential = 'tv96-staging:' + randomBytes(32).toString('hex');
const basic = value => 'Basic ' + Buffer.from(value).toString('base64');
const authorization = basic(credential);
const env = {
    STAGING_BASIC_VERIFIER: createHash('sha256').update(credential).digest('hex'),
    FOOTBALL_DATA_TOKEN: secret
};
const wrong = basic(credential.slice(0, -1) + (credential.endsWith('0') ? '1' : '0'));

function assertPrivate(response) {
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.match(response.headers.get('content-security-policy'), /worker-src 'none'/);
}

test('staging is a distinct Worker with no enabled hostnames and all requests enter the auth gate', () => {
    assert.notEqual(config.name, production.name);
    assert.notEqual(config.assets.directory, production.assets.directory);
    assert.equal(config.main, 'staging.mjs');
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.equal(config.routes, undefined);
    assert.equal(config.route, undefined);
    assert.equal(config.assets.run_worker_first, true);
    assert.deepEqual(config.secrets.required, ['FOOTBALL_DATA_TOKEN', 'STAGING_BASIC_VERIFIER']);
    assert.equal(config.vars, undefined);
});

test('workerd authenticates every staging route before assets, redirects or provider requests', async () => {
    const outbound = createFetchMock();
    outbound.disableNetConnect();
    const providerHeaders = headers => {
        const requestHeaders = new Headers(headers);
        assert.equal(requestHeaders.get('authorization'), null, 'Staging authorization reached the provider');
        assert.equal(requestHeaders.get('x-auth-token') === secret, true, 'Provider token was not bound');
        return true;
    };
    outbound.get('https://api.football-data.org')
        .intercept({ path: /^\/v4\/matches\?/, headers: providerHeaders })
        .reply(200, { matches: [] });
    outbound.get('https://api.football-data.org')
        .intercept({ path: '/v4/competitions/PL/standings', headers: providerHeaders })
        .reply(200, { standings: [{ type: 'TOTAL', table: [{ position: 1, playedGames: 1, team: { id: 1, name: 'Local Team' } }] }] });
    const runtime = makeRuntime(outbound, env, config);
    const send = (route, value, options = {}) => {
        const headers = new Headers(options.headers);
        if (value) headers.set('Authorization', value);
        return runtime.dispatchFetch((options.origin || origin) + route,
            { method: options.method || 'GET', headers, redirect: 'manual' });
    };
    const protectedRoutes = [
        ['/', 200], ['/articles/32', 200], ['/site-chrome.css', 200], ['/images/articles/academy-training.webp', 200],
        ['/sitemap.xml', 200], ['/ads.txt', 200], ['/robots.txt', 200], ['/sw.js', 200],
        ['/googleae8e7d185b7c98c3.html', 200], ['/api/matches', 200], ['/api/standings?league=PL', 200],
        ['/api/standings?league=EL', 400], ['/article-template.html?id=8', 308], ['/articles/32.html', 308],
        ['/watch-live', 404], ['/streams.js', 404], ['/unknown-path', 404]
    ];

    try {
        for (const [route] of protectedRoutes) {
            for (const value of [undefined, 'Basic !!!', wrong]) {
                for (const method of ['GET', 'HEAD']) {
                    const denied = await send(route, value, { method });
                    assert.equal(denied.status, 401, method + ' ' + route);
                    assert.equal(denied.headers.get('www-authenticate'), 'Basic realm="TV96 Live staging"');
                    assert.equal(denied.headers.get('location'), null);
                    assertPrivate(denied);
                    assert.equal(await denied.text(), method === 'HEAD' ? '' : 'Authentication required');
                }
            }
        }
        for (const value of [
            'Bearer ' + authorization.slice(6), authorization + ', ' + authorization,
            authorization.slice(0,-1), basic(credential + '\u0000'), 'Basic ' + 'A'.repeat(4096)
        ]) assert.equal((await send('/api/matches', value)).status, 401);
        for (const route of ['/articles/%33%32', '/articles/32/', '/api/matches/', '/watch-live?streaming=true']) {
            assert.equal((await send(route, undefined, { headers: { 'Sec-Fetch-Mode': 'navigate' } })).status, 401, route);
        }
        assert.equal((await send('/articles/32', undefined, { headers: {
            'Cf-Access-Jwt-Assertion': 'ignored', 'X-Original-URL': '/', Cookie: 'authenticated=true'
        } })).status, 401);

        const insecure = await send('/api/matches', authorization, {
            origin: 'http://tv96-staging.test', headers: { 'X-Forwarded-Proto': 'https' }
        });
        assert.equal(insecure.status, 403);
        assert.equal(insecure.headers.get('www-authenticate'), null);
        assertPrivate(insecure);
        assert.equal(outbound.pendingInterceptors().length, 2, 'Unauthorized requests reached the provider');

        for (const [route, status] of protectedRoutes) {
            const accepted = await send(route, authorization);
            assert.equal(accepted.status, status, route);
            assertPrivate(accepted);
            assert.equal(accepted.headers.get('www-authenticate'), null);
            for (const value of accepted.headers.values()) assert(!value.includes(authorization), 'Credential leaked in headers');
            const body = await accepted.text();
            assert(!body.includes(credential) && !body.includes(env.STAGING_BASIC_VERIFIER), 'Credential leaked in body');
            if (route === '/api/matches') assert(!body.includes(secret), 'Provider token leaked in body');
            const again = await send(route, undefined);
            assert.equal(again.status, 401, 'Authenticated-to-anonymous leak on ' + route);
            assertPrivate(again);
        }
        outbound.assertNoPendingInterceptors();

        for (const [route,status] of [['/articles/32',200], ['/site-chrome.css',200],
            ['/api/matches',405], ['/article-template.html?id=8',308], ['/watch-live',404]]) {
            const response = await send(route, authorization, { method: 'HEAD' });
            assert.equal(response.status, status, route);
            assert.equal(await response.text(), '');
            assertPrivate(response);
        }

        const sitemap = await (await send('/sitemap.xml', authorization)).text();
        assert.equal(sitemap, read('sitemap.xml'));
        const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => new URL(x[1]));
        assert.equal(urls.length, 24);
        assert.equal(urls.filter(x => x.pathname.startsWith('/articles/')).length, 16);
        for (const url of urls) {
            const response = await send(url.pathname, authorization);
            assert.equal(response.status, 200, url.pathname);
            const html = await response.text();
            assert(html.includes(`rel="canonical" href="${url.href}"`));
            assert.doesNotMatch(html, /adsbygoogle|googlesyndication|fundingchoicesmessages|navigator\.serviceWorker|umami\.is\/script\.js/i);
        }
        assert.equal(await (await send('/ads.txt', authorization)).text(), read('ads.txt'));
        assert.match(await (await send('/robots.txt', authorization)).text(), /Disallow: \//);
        assert.match(read('.cloudflare/public/articles/32.html'), /adsbygoogle/);
    } finally { await runtime.dispose(); }
});

test('missing or malformed verifier fails closed without a challenge or provider traffic', async () => {
    const outbound = createFetchMock();
    outbound.disableNetConnect();
    for (const bindings of [{}, { STAGING_BASIC_VERIFIER: 'invalid' }]) {
        const runtime = makeRuntime(outbound, bindings, config);
        try {
            for (const route of ['/articles/32', '/site-chrome.css', '/api/matches']) {
                const response = await runtime.dispatchFetch(origin + route, { headers: { Authorization: authorization } });
                assert.equal(response.status, 503, route);
                assert.equal(response.headers.get('www-authenticate'), null);
                assert.equal(await response.text(), 'Staging unavailable');
                assertPrivate(response);
            }
        } finally { await runtime.dispose(); }
    }
});
