// Run with node .cloudflare/direct-error.test.mjs. No remote services or config writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createFetchMock } from 'miniflare';
import { makeRuntime, read } from './local-runtime.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url));
const directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tv96-error-')), 'assets');
execFileSync(process.execPath, [path.join(folder, 'build-assets.cjs'), '--sportapi', '--output=' + directory]);
const config = JSON.parse(read('.cloudflare/wrangler.jsonc'));
config.assets.directory = path.relative(folder, directory);
const asset = file => fs.readFileSync(path.join(directory, file), 'utf8');
const origin = 'https://www.tv96live.org';
const paths = ['/404', '/404/', '/404.html', '/404.html/'];
const outbound = createFetchMock();
outbound.disableNetConnect();
for (const route of paths) assert(config.assets.run_worker_first.includes(route), route);
async function checkRoutes() {
    const app = makeRuntime(outbound, {}, config);
    const get = (route, method = 'GET') => app.dispatchFetch(origin + route, { method, redirect: 'manual' });
    try {
        for (const route of ['/missing-922', '/articles/99999', '/streams.js', '/watch-live?match=1',
            '/watch-live.html?id=1', '/.editorial/home.cjs', '/.editorial/highlights-manager.html',
            '/.editorial/highlights-manager.js', '/.editorial/phase1610/preview.html',
            ...paths, ...paths.map(p => p + '?source=nav')]) {
            for (const method of ['GET', 'HEAD']) {
                const response = await get(route, method);
                assert.equal(response.status, 404, method + ' ' + route);
                const body = await response.text();
                if (method === 'HEAD') assert.equal(body, '');
                else {
                    assert.equal(body, asset('404.html'), route);
                    assert.match(body, /noindex/);
                    assert.doesNotMatch(body, /adsbygoogle|googlesyndication/);
                }
            }
        }
        const verification = '/googleae8e7d185b7c98c3.html';
        const proof = await get(verification);
        assert.equal(proof.status, 200);
        assert.equal(await proof.text(), 'google-site-verification: ' + verification.slice(1));
        const urls = Array.from(asset('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g), m => new URL(m[1]));
        assert.equal(urls.length, 33);
        assert.equal(urls.filter(u => u.pathname.startsWith('/articles/')).length, 25);
        for (const url of urls) {
            const route = url.pathname;
            const response = await get(route);
            assert.equal(response.status, 200, route);
            const html = await response.text();
            assert.equal(html, asset(route === '/' ? 'index.html' : route.slice(1) + '.html'));
            assert(html.includes('rel="canonical" href="' + url.href + '"'), route);
            assert(html.includes('class="main-header"') && html.includes('class="main-footer"'), route);
            for (const [, href] of html.matchAll(/<a\b[^>]*href="(\/[^"]*)"/g)) {
                assert(urls.some(u => u.pathname === new URL(href, origin).pathname), route + ' -> ' + href);
            }
        }
        // A static/maintenance build must never expose the editor's working file.
        assert.equal((await get('/match-recaps.json')).status,404);
        assert([404,405].includes((await get('/match-recaps.json', 'POST')).status));
        for (const file of ['favicon.png', 'favicon.ico', 'robots.txt', 'ads.txt', 'sitemap.xml',
            'match-recaps.js', 'match-recaps.css']) {
            const r = await get('/' + file);
            assert.equal(r.status, 200);
            assert(Buffer.from(await r.arrayBuffer()).equals(fs.readFileSync(path.join(directory,file))));
        }
        console.log('PASS error body, missing routes, 33 pages, 25 articles, navigation and support files');
    } finally { await app.dispose(); }
}
await checkRoutes();
