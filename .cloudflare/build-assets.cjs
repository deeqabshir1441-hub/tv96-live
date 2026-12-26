const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const config = require('../vercel.json');
const root = path.resolve(__dirname, '..');
const staging = process.argv.includes('--staging');
const sportApi = process.argv.includes('--sportapi');
const targetDirectory = process.argv.find(arg => arg.startsWith('--output='))?.slice('--output='.length);
if (sportApi) assert(staging ? !targetDirectory : targetDirectory && !fs.existsSync(targetDirectory), 'SportAPI requires an isolated output');
const output = sportApi && staging ? path.join(__dirname, '.wrangler/sportapi-staging-assets') :
    targetDirectory ? path.resolve(targetDirectory) : path.join(__dirname, staging ? 'staging-public' : 'public');
const origin = 'https://www.tv96live.org';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const excluded = new Set(read('.vercelignore').split(/\r?\n/).map(line => line.trim()));
const sitemap = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]));
assert(sitemap.every(url => url.origin === origin && !url.search && !url.hash));
assert.equal(sitemap.length, 33);
assert.equal(new Set(sitemap.map(url => url.pathname)).size, 33);
const articles = sitemap.filter(url => /^\/articles\/\d+$/.test(url.pathname));
assert.equal(articles.length, 25);
for (const id of [33, 34, 35, 36, 37, 38, 39, 40, 41]) assert(articles.some(url => url.pathname === '/articles/' + id));

const pages = [...sitemap.map(url => url.pathname === '/' ? 'index.html' : url.pathname.slice(1) + '.html'), '404.html', 'offline.html'];
const assets = new Set([...pages, 'ads.txt', 'robots.txt', 'sitemap.xml', 'manifest.json', 'sw.js',
    'site-chrome.css', 'site-header.js', 'style.css', 'news-style.css', 'privacy-style.css',
    'matches-data.js', 'news-data.js', 'tv96-banner.png', 'editorial-fallback.png', 'favicon.png', 'favicon.ico',
    'football-fallback.svg', 'icon-192.png', 'icon-512.png', 'logo/Logo.png']);

// The editor's JSON stays private. Only the read-only Worker serves the published list.
for (const file of ['match-recaps.js', 'match-recaps.css']) assets.add(file);
for (const page of [...pages, 'news-data.js']) {
    for (const image of read(page).matchAll(/\/(images\/articles\/[a-z0-9-]+\.(?:webp|png))\b/g)) assets.add(image[1]);
}
const redirects = config.redirects
    // Cloudflare passes through query parameters on these static aliases.
    // Worker routes handle article IDs and the Search Console verification file.
    .filter(rule => !rule.source.startsWith('/googleae8e7d185b7c98c3'))
    .map(rule => `${rule.source} ${rule.destination} ${rule.permanent ? 308 : 307}`);
const generated = new Map([
    ['_redirects', redirects.join('\n') + '\n'],
    ['_headers', '/ads.txt\n  Content-Type: text/plain; charset=utf-8\n' +
        '/favicon.ico\n  Content-Type: image/x-icon\n  Cache-Control: public, max-age=0, must-revalidate\n']
]);

function verifyExisting(directory) {
    for (const name of fs.readdirSync(directory)) {
        const absolute = path.join(directory, name);
        // Windows cloud placeholders can look like symlinks in directory listings.
        const entry = fs.lstatSync(absolute);
        const relative = path.relative(output, absolute).split(path.sep).join('/');
        assert(!entry.isSymbolicLink(), `Unexpected symlink in Cloudflare output: ${relative}`);
        if (entry.isDirectory()) verifyExisting(absolute);
        else assert(entry.isFile() && (assets.has(relative) || generated.has(relative)),
            `Unexpected file in Cloudflare output: ${relative}. Use a clean generated output directory.`);
    }
}
if (fs.existsSync(output)) {
    assert(!fs.lstatSync(output).isSymbolicLink(), 'Cloudflare output must not be a symlink');
    verifyExisting(output);
}
for (const asset of assets) {
    assert(!excluded.has(asset), `Excluded file selected: ${asset}`);
    const source = path.join(root, asset);
    assert(fs.lstatSync(source).isFile() && fs.realpathSync(source).startsWith(fs.realpathSync(root) + path.sep), asset);
    const target = path.join(output, asset);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (asset.endsWith('.html')) {
        // The editorial pages retain Umami and eligible AdSense integration.
        let html = read(asset).replace(/^\s*<script defer src="\/_vercel\/insights\/script\.js"><\/script>\r?\n/gm, '');
        // Inert in local HTML. Omit dormant widgets and polling scripts from public pages.
        if (sportApi && ['index.html', 'matches.html', 'standings.html'].includes(asset)) {
            html = require('./sportapi-pages.cjs')(asset, html);
        } else {
            html = html.replace(/<template data-live-football>[\s\S]*?<\/template>/g, '');
        }
        if (staging) {
            html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, script =>
                /adsbygoogle|googlesyndication|doubleclick|fundingchoices|cloud\.umami\.is|navigator\.serviceWorker/i.test(script) ? '' : script);
            html = html.replace(/<link\b[^>]*(?:googlesyndication|doubleclick|fundingchoices)[^>]*>/gi, '');
            assert(!/adsbygoogle|pagead2\.googlesyndication|googleads\.g\.doubleclick|fundingchoicesmessages/i.test(html),
                `Advertising integration still present in staging: ${asset}`);
        }
        fs.writeFileSync(target, html);
    } else if (sportApi && asset === 'matches-data.js') {
        fs.writeFileSync(target, read(asset).replace(/\/\/ Featured matches[^\n]*\nconst featuredMatches = \[[\s\S]*?\];/, 'const featuredMatches = [];'));
    } else if (staging && asset === 'robots.txt') {
        fs.writeFileSync(target, 'User-agent: *\nDisallow: /\n');
    } else {
        fs.copyFileSync(source, target);
    }
}
for (const [file, content] of generated) fs.writeFileSync(path.join(output, file), content);
console.log(`Built ${assets.size} public assets, including ${articles.length} articles and the ${sitemap.length}-URL sitemap.`);
