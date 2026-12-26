// Offline release guard. Generates fresh local assets only. No Worker, credentials or HTTP.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const retired = /watch[-_]live|(?:streams|match-ids|history-data|site-config|bundle\.min)\.(?:js|html|css)|\/match-ids\b|daawohadda\.club|\.m3u8\b|\b(?:Hls|IPTV|STREAMING_ENABLED)\b|<\s*(?:video|iframe|embed|object)\b|application\/(?:x-mpegurl|vnd\.apple\.mpegurl)|\bwatch\s+live\b/i;
function checkText(text, file) {
    const normalized = text.replace(/%([a-f\d]{2})|\\x([a-f\d]{2})|\\u([a-f\d]{4})/gi,
        (_, a, b, c) => String.fromCharCode(parseInt(a || b || c, 16)))
        .replace(/['"\x60]\s*\+\s*['"\x60]/g, '');
    assert.doesNotMatch(normalized, retired, 'Retired media reference in ' + file);
    assert.doesNotMatch(normalized, /\b(?:video\.js|videojs|jwplayer|shaka-player|dashjs|dash\.all\.min\.js|plyr\.js)\b|\.mpd\b/i,
        'Unexpected player dependency in ' + file);
}

// Deliberate negative controls stay in memory. Never restore a retired file to test it.
for (const sample of ['/watch-live?match=1', 'watch-live3.html', '/streams.js',
    '"/watch-" + "live"', '%2Fwatch%2Dlive', '<video>', '<iframe>', 'new Hls()', 'x.m3u8?token=x',
    'https://example.invalid/video.js', 'dash.all.min.js', 'manifest.mpd']) {
    assert.throws(() => checkText(sample, 'negative control'), assert.AssertionError);
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tv96-isolation-'));
for (const mode of ['maintenance', 'sportapi']) {
    const out = path.join(work, mode);
    execFileSync(process.execPath, [path.join(__dirname, 'build-assets.cjs'),
        ...(mode === 'sportapi' ? ['--sportapi'] : []), '--output=' + out]);
    const read = f => fs.readFileSync(path.join(out, f), 'utf8');
    const pages = Array.from(read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g), ([, loc]) => {
        const u = new URL(loc);
        assert.equal(u.origin, 'https://www.tv96live.org');
        assert.match(u.pathname, /^\/(?:articles\/\d+|news|about|matches|standings|contact|terms|privacy)?$/);
        return u.pathname === '/' ? 'index.html' : u.pathname.slice(1) + '.html';
    });
    assert.equal(new Set(pages).size, 33);
    assert.equal(pages.filter(f => f.startsWith('articles/')).length, 25);
    const allowed = new Set([...pages, '404.html', 'offline.html', '_headers', '_redirects',
        'ads.txt', 'robots.txt', 'sitemap.xml', 'manifest.json', 'sw.js', 'site-chrome.css',
        'match-recaps.js', 'match-recaps.css',
        'site-header.js', 'style.css', 'news-style.css', 'privacy-style.css', 'matches-data.js',
        'news-data.js', 'tv96-banner.png', 'editorial-fallback.png', 'favicon.png', 'favicon.ico',
        'football-fallback.svg', 'icon-192.png', 'icon-512.png', 'logo/Logo.png']);
    for (const f of pages.filter(p => p.startsWith('articles/'))) {
        for (const [, image] of read(f).matchAll(/class="article-main-image" src="\/(images\/articles\/[a-z0-9-]+\.webp)"/g)) {
            allowed.add(image);
        }
    }
    const actual = fs.readdirSync(out, { recursive: true })
        .filter(f => fs.statSync(path.join(out, f)).isFile()).map(f => f.split(path.sep).join('/'));
    assert.deepEqual(actual.sort(), [...allowed].sort(), mode + ' unexpected or missing public files');
    for (const file of actual) {
        checkText(file, file);
        if (!/\.(png|webp|ico)$/.test(file)) checkText(read(file), file);
    }
    for (const f of [...pages, '404.html', 'offline.html']) {
        const loaders = read(f).match(/<script\b[^>]*adsbygoogle\.js[^>]*>/gi) || [];
        assert.equal(loaders.length, Number(f.startsWith('articles/') || ['news.html', 'about.html'].includes(f)), f);
        assert(loaders.every(tag => tag.includes('client=ca-pub-9924964891667864')), f);
    }
    console.log(mode, actual.length, 'assets passed isolation and ad placement checks');
}
