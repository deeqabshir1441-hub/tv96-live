// Run with node .cloudflare/editorial-maintenance.test.cjs. No Worker or network.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(file, 'utf8');
const configPath = execFileSync(process.execPath, [path.join(__dirname, 'prepare-production-maintenance.cjs')],
    { encoding: 'utf8' }).trim();
const config = JSON.parse(read(configPath));
const assets = path.join(path.dirname(configPath), 'assets');
const asset = file => read(path.join(assets, file));
assert.equal(config.name, 'tv96-live-production');
assert.deepEqual(config.routes, [{ pattern: 'www.tv96live.org/*', zone_name: 'tv96live.org' }]);
assert.equal(config.main, './worker/production-maintenance.mjs');
assert.equal(config.vars.FOOTBALL_PROVIDER_MODE, 'maintenance');
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert(!config.secrets && !config.services && !config.env && !config.route);
assert(!fs.existsSync(path.join(assets, '.editorial')));
assert.equal(asset('ads.txt'), read(path.join(root, 'ads.txt')));
assert.match(asset('ads.txt'), /pub-9924964891667864/);
assert.match(asset('index.html'), /name="google-site-verification" content="googleae8e7d185b7c98c3"/);
assert.match(asset('about.html'), /id="editorial"/);
for (const term of ['Cloudflare Workers', 'Umami', 'Google AdSense', 'local storage', 'service worker', 'generic football icon hosted by TV96 Live']) {
    assert(asset('privacy.html').includes(term), term);
}
const pages = [...asset('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]));
assert.equal(pages.length, 29);
assert.equal(new Set(pages.map(u => u.href)).size, 29);
assert.equal(pages.filter(u => u.pathname.startsWith('/articles/')).length, 21);
for (const url of pages) {
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1) + '.html';
    const html = asset(file);
    assert(html.includes('rel="canonical" href="' + url.href + '"'), file);
    assert.doesNotMatch(html, /vercel|data-live-football|matches-data\.js|\/api\/(matches|standings)|retry-(matches|standings)|No upcoming matches today/i, file);
    const article = file.startsWith('articles/');
    const eligible = article || ['news.html', 'about.html'].includes(file);
    assert.equal((html.match(/adsbygoogle\.js/g) || []).length, Number(eligible), file);
    if (eligible) assert(html.includes('client=ca-pub-9924964891667864'), file);
    if (article) {
        const author = /^articles\/3[3-6]\.html$/.test(file) ? 'TV96 Live' : 'TV96 Live Editorial Team';
        assert(html.includes(`<a id="articleAuthor" href="/about#editorial">${author}</a>`), file);
        const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
        assert.equal(schema.author.name, author);
        assert.equal(schema.author.url, 'https://www.tv96live.org/about#editorial');
    }
    if (['index.html', 'standings.html', 'matches.html'].includes(file)) {
        assert.match(html, /planned maintenance/, file);
        assert(html.includes('href="/news"') && html.includes('href="/articles/'), file);
        for (const host of ['www.uefa.com', 'www.premierleague.com', 'www.laliga.com',
            'www.bundesliga.com', 'en.legaseriea.it', 'ligue1.com']) {
            assert(html.includes('href="https://' + host + '/'), file + ' ' + host);
        }
    } else {
        assert.doesNotMatch(html, /class="maintenance-note"/, file);
    }
}
console.log('PASS maintenance package, 29 canonicals, 21 bylines, privacy, ads, official links and no football loaders');
console.log(assets);
