import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createFetchMock } from 'miniflare';
import { createStagingWorker } from './staging.mjs';
import { makeRuntime, read } from './local-runtime.mjs';

const config = JSON.parse(read('.cloudflare/wrangler.staging.jsonc'));
const production = JSON.parse(read('.cloudflare/wrangler.jsonc'));
const origin = 'https://tv96-staging.test';
const env = { ACCESS_ISSUER: 'https://tv96-test.cloudflareaccess.com', ACCESS_AUD: 'local-test-audience' };

test('staging is a distinct Worker with no enabled hostnames and all requests enter the auth gate', () => {
    assert.notEqual(config.name, production.name);
    assert.notEqual(config.assets.directory, production.assets.directory);
    assert.equal(config.main, 'staging.mjs');
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.equal(config.routes, undefined);
    assert.equal(config.assets.run_worker_first, true);
    assert.deepEqual(config.secrets.required, ['FOOTBALL_DATA_TOKEN']);
    assert.equal(config.vars, undefined);
});

test('staging verifies Access JWTs and serves only private, noindex, ad-free responses', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = await exportJWK(publicKey);
    const keySet = createLocalJWKSet({ keys: [{ ...jwk, kid: 'test' }] });
    const sign = (audience = env.ACCESS_AUD, expires = '5m', issuer = env.ACCESS_ISSUER, signer = privateKey) =>
        new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'test' })
            .setIssuer(issuer).setAudience(audience).setSubject('local-auth-fixture')
            .setExpirationTime(expires).sign(signer);

    const outbound = createFetchMock();
    outbound.disableNetConnect();
    const runtime = makeRuntime(outbound, {}, config.assets.directory);
    let appCalls = 0;
    const staging = createStagingWorker({ keySet: () => keySet, application: {
        fetch(request) { appCalls++; return runtime.dispatchFetch(request.url, { redirect: 'manual' }); }
    } });
    const get = (route, jwt, bindings = env) => staging.fetch(new Request(origin + route, {
        headers: jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {}
    }), bindings, {});
    const assertPrivate = response => {
        assert.match(response.headers.get('x-robots-tag'), /noindex/);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
    };

    try {
        for (const route of ['/', '/articles/32', '/site-chrome.css', '/sitemap.xml', '/ads.txt', '/api/matches']) {
            const response = await get(route);
            assert.equal(response.status, 403, route);
            assertPrivate(response);
        }
        const unrelatedKey = await generateKeyPair('RS256');
        const valid = await sign();
        for (const invalid of [
            'forged', await sign('unrelated-audience'), await sign('local-test-audience', 1),
            await sign(env.ACCESS_AUD, '5m', 'https://other.cloudflareaccess.com'),
            await sign(env.ACCESS_AUD, '5m', env.ACCESS_ISSUER, unrelatedKey.privateKey)
        ]) {
            assert.equal((await get('/api/matches', invalid)).status, 403);
        }
        assert.equal((await get('/', valid, {})).status, 403);
        assert.equal(appCalls, 0);

        const sitemap = await get('/sitemap.xml', valid);
        assertPrivate(sitemap);
        const urls = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => new URL(x[1]));
        assert.equal(urls.length, 24);
        assert.equal(urls.filter(x => x.pathname.startsWith('/articles/')).length, 16);
        for (const url of urls) {
            const page = await get(url.pathname, valid);
            assert.equal(page.status, 200, url.pathname);
            assertPrivate(page);
            const html = await page.text();
            assert(html.includes(`rel="canonical" href="${url.href}"`));
            assert.doesNotMatch(html, /adsbygoogle|googlesyndication|fundingchoicesmessages|navigator\.serviceWorker/i);
        }
        assert.match(await (await get('/ads.txt', valid)).text(), /pub-9924964891667864/);
        assert.match(await (await get('/robots.txt', valid)).text(), /Disallow: \//);
        for (const [route, status] of [['/article-template.html?id=8', 308], ['/watch-live', 404],
            ['/api/standings?league=EL', 400], ['/api/matches', 500]]) {
            const response = await get(route, valid);
            assert.equal(response.status, status, route);
            assertPrivate(response);
        }
        assert.match(read('.cloudflare/public/articles/32.html'), /adsbygoogle/);
    } finally { await runtime.dispose(); }
});
