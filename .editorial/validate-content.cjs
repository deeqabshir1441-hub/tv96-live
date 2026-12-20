const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { articles, articleContent, getPublishedArticles, getRelatedArticles, getFeaturedArticles } = require('./content-model.cjs');
const published = getPublishedArticles();
const p0 = require('./p0-check.cjs');
const { withoutApprovedVercelGit } = require('./phase-1-6-preservation.cjs');
const retirements = require('./article-retirements.cjs');
const ids = new Set(articles.map(article => article.id));
assert.equal(ids.size, articles.length, 'Duplicate article IDs');
assert.equal(new Set(published.map(article => article.title)).size, published.length, 'Duplicate titles');
assert.equal(new Set(published.map(article => article.description)).size, published.length, 'Duplicate descriptions');
const sitemapIds = [...read('sitemap.xml').matchAll(/\/articles\/(\d+)<\/loc>/g)].map(match => Number(match[1]));
assert.deepEqual(sitemapIds.sort((a,b) => a-b), Array.from(published, article => article.id).sort((a,b) => a-b));
const forbidden = /Lorem ipsum|\bTODO\b|\bTBD\b|\[insert statistic\]/i;
function checkLocalLink(href, origin) {
    if (!href || /^(?:https?:|mailto:|tel:|#)/.test(href)) return;
    const url = new URL(href, 'https://www.tv96live.org/' + origin);
    const articleMatch = url.pathname.match(/^\/articles\/(\d+)$/);
    if (articleMatch) {
        assert(published.some(article => article.id === Number(articleMatch[1])), `Broken/draft link ${href} in ${origin}`);
        return;
    }
    const pathname = decodeURIComponent(url.pathname);
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    assert(fs.existsSync(path.join(root, file)) || fs.existsSync(path.join(root, file + '.html')), `Missing local link ${href} in ${origin}`);
}
for (const article of published) {
    const body = articleContent[article.id];
    assert(body?.trim(), `Empty body ${article.id}`);
    assert(!/<h1\b/i.test(body), `Body adds an H1: ${article.id}`);
    assert(/<h2\b/.test(body), `Missing headings ${article.id}`);
    assert(!forbidden.test(body), `Placeholder ${article.id}`);
    assert(article.author && article.category && article.description && article.publishedAt && article.wordCount, `Incomplete metadata ${article.id}`);
    assert(Number.isFinite(Date.parse(article.publishedAt)), `Invalid publication date ${article.id}`);
    const related = getRelatedArticles(article);
    assert.equal(related.length, 3, `Missing related items ${article.id}`);
    for (const item of related) assert(item.isPublished === true && item.id !== article.id);
    for (const match of body.matchAll(/href="([^"]+)"/g)) checkLocalLink(match[1], `articles/${article.id}`);
    if (article.id >= 12) {
        assert(article.sources?.length, `Missing source ${article.id}`);
        assert(/href="\/(?!\/)/.test(body), `No contextual links ${article.id}`);
        assert(!/streams\.js|<iframe\b|<img\b|href="[^"]*watch-live/i.test(body), `Unexpected media in guide ${article.id}`);
    }
}
for (const article of articles.filter(article => article.isPublished !== true)) {
    assert(!sitemapIds.includes(article.id));
    assert(!getFeaturedArticles().some(item => item.id === article.id));
}
const htmlFiles = [...fs.readdirSync(root).filter(file => file.endsWith('.html')), ...published.map(a => `articles/${a.id}.html`)];
for (const file of htmlFiles) {
    const html = read(file);
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/src=|application\/ld\+json/.test(match[1]) || !match[2].trim()) continue;
        new vm.Script(match[2], { filename: file });
    }
    const adScripts = (html.match(/<script\b[^>]*src="https:\/\/pagead2\.googlesyndication\.com/gi) || []).length;
    assert(adScripts <= 1, `Duplicate AdSense loader: ${file}`);
    if (['index.html', 'news.html', 'about.html'].includes(file)) {
        for (const match of html.matchAll(/href="([^"$]+)"/g)) checkLocalLink(match[1], file);
    }
}
const baseline = name => execFileSync('git', ['show', '16e286e:' + name], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 22 });
const original = name => execFileSync('git', ['show', '9ee47c6:' + name], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 22 });
const oldHtml = original('article-template.html');
const oldContext = vm.createContext({});
vm.runInContext(original('news-data.js') + '\n' + oldHtml.slice(oldHtml.indexOf('const articleBodies ='), oldHtml.indexOf('function formatEditorialDate')) + '\nglobalThis.oldArticles = articles;', oldContext);
const revisions = JSON.parse(read('.editorial/approved-source-revisions.json'));
const hash = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
function preservedBody(id, body) {
    // Validate earlier approved revisions against the pre-P0 body; p0-check
    // independently checks the before/after hashes for each authorized change.
    const current = p0.review.bodies[id] ? p0.previous.articleContent[id] : articleContent[id];
    if (revisions[id]) {
        assert.equal(hash(body), revisions[id].before, `Revision baseline changed: ${id}`);
        assert.equal(hash(current), revisions[id].after, `Unreviewed editorial revision: ${id}`);
        assert(revisions[id].reason);
    } else assert.equal(current, body, `Existing body changed: ${id}`);
}
for (const article of oldContext.oldArticles) preservedBody(article.id, article.content);
const protectedFiles = ['api/matches.js', 'api/standings.js', 'matches-data.js', 'matches.html', 'standings.html', 'streams.js', 'watch-live.html', 'match-ids.html', 'history-data.js', 'site-config.js', 'robots.txt', 'ads.txt', 'privacy.html', 'terms.html', 'contact.html', 'sw.js'];
const removeAds = html => html.replace(/    <script\b[^>]*src="https:\/\/pagead2\.googlesyndication\.com[^>]*>[\s\S]*?<\/script>\r?\n/g, '');
const chromePages = new Set(['matches.html', 'standings.html', 'watch-live.html', 'privacy.html', 'terms.html', 'contact.html']);
const stripSiteChrome = (file, html) => {
    let normalized = html.replace(/\r\n/g, '\n');
    if (!chromePages.has(file)) return normalized;
    normalized = normalized.replace(/<header class="main-header">[\s\S]*?<\/header>/, '<header class="main-header"></header>');
    normalized = normalized.replace(/<footer class="main-footer">[\s\S]*?<\/footer>/, '<footer class="main-footer"></footer>');
    if (file === 'watch-live.html') normalized = normalized.replace(/    <script>\n        \/\/ PWA Install Button[\s\S]*?<\/script>\n/, '');
    return normalized.replace(/    <script defer src="https:\/\/cdn\.jsdelivr\.net\/npm\/lucide@0\.263\.0\/dist\/umd\/lucide\.min\.js"><\/script>\n/g, '');
};
execFileSync(process.execPath, [path.join(__dirname, 'sync-site-chrome.cjs'), '--check'], { cwd: root, stdio: 'inherit' });
assert(!read('watch-live.html').includes('// PWA Install Button'), 'Legacy install handler conflicts with shared header');
assert(read('site-header.js').includes("window.addEventListener('beforeinstallprompt'"), 'Shared install handler missing');
// Compare exact non-chrome text to the approved shared-asset and Terms revisions.
const release = (commit, file) => execFileSync('git', ['show', commit + ':' + file], { cwd: root, encoding: 'utf8' });
for (const file of protectedFiles) {
    const expected = file === 'terms.html' ? release('b9fb218', file) :
        file === 'contact.html' ? release('2ef0d75', file) :
        file === 'watch-live.html' ? removeAds(baseline(file)) : baseline(file);
    const current = p0.review.files[file] ? p0.baseline(file) : p0.coverageBefore(file);
    assert.equal(stripSiteChrome(file, current), stripSiteChrome(file, expected), 'Protected file changed outside site chrome: ' + file);
}
// Hybrid stories are static. Protect every inline script.
const inlineScripts = html => Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)).filter(m => !/src=/.test(m[1])).map(m => m[2].replace(/\r\n/g, '\n'));
assert.deepEqual(inlineScripts(read('index.html')), inlineScripts(release('5830244','index.html')), 'Unapproved homepage logic change');
for (const file of ['index.html', 'news.html', 'article-template.html', 'about.html', ...published.map(a => `articles/${a.id}.html`)]) {
    const loaders = html => Array.from(html.matchAll(/<script\b[^>]*src="(?:https:\/\/(?:pagead2\.googlesyndication\.com|cloud\.umami\.is)[^"]*|\/_vercel\/insights\/script\.js)"[^>]*>[\s\S]*?<\/script>/g), match => match[0].replace(/\r\n/g, '\n'));
    // Compare literal loader markup with the releases removing Insights and formatting the template.
    const previous = file.startsWith('articles/') || file === 'article-template.html'
        ? release('c1e2549', '.editorial/article-template.html')
        : ['index.html','news.html'].includes(file) ? release('cc22364', file) : baseline(file);
    assert.deepEqual(loaders(read(file === 'article-template.html' ? '.editorial/article-template.html' : file)), loaders(file === 'index.html' ? removeAds(previous) : previous), `Advertising/analytics changed: ${file}`);
}
assert(read('match-ids.html').includes('noindex'));
assert(read('offline.html').includes('noindex'));
console.log(`PASS: ${published.length} published bodies, ${articles.length - published.length} excluded drafts, unique metadata, contextual/related links, sitemap parity, inline JavaScript syntax, preserved existing bodies, ${protectedFiles.length} protected files, advertising and analytics loaders.`);

// Preserve every pre-fix body independently, including unpublished IDs 5 and 6.
const prior = vm.createContext({});
vm.runInContext(baseline('article-content.js') + '\nglobalThis.bodies = articleContent;', prior);
for (const [id, body] of Object.entries(prior.bodies)) preservedBody(id, body);
const config = withoutApprovedVercelGit(JSON.parse(read('vercel.json')));
const oldConfig = JSON.parse(baseline('vercel.json'));
assert.equal(config.cleanUrls, false);
assert.equal(config.trailingSlash, oldConfig.trailingSlash);
const verificationFile = '/googleae8e7d185b7c98c3.html';
assert.deepEqual(config.headers, [...oldConfig.headers, { source: verificationFile, headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] }]);
const ownedPaths = ['/matches', '/standings', '/news', '/about', '/contact', '/privacy', '/terms',
    '/offline', '/404', ...published.filter(a => a.id <= 36).map(a => `/articles/${a.id}`)];
// 075ac53 froze legacy aliases. Direct Worker responses are exercised in direct-error.test.mjs.
for (const a of published.filter(a => a.id > 36)) {
    const route = '/articles/' + a.id;
    assert(sitemapIds.includes(a.id));
    assert(read(route.slice(1) + '.html').includes('rel="canonical" href="https://www.tv96live.org' + route + '"'));
    assert(![...config.redirects, ...config.rewrites].some(r => [route, route+'.html'].includes(r.source)));
}
const newRedirects = [
    ...['/index', '/index.html'].map(source => ({ source, destination: '/', permanent: true })),
    ...ownedPaths.map(destination => ({ source: destination + '.html', destination, permanent: true })),
    { source: verificationFile.slice(0, -5), destination: verificationFile, permanent: true }
];
const notGeneratedRedirect = r => r.source !== '/article-template' &&
    !Object.keys(retirements.merged).some(id => r.source === `/articles/${id}`) &&
    !newRedirects.some(rule => rule.source === r.source);
const retainedRedirect = r => !['/streams.js', '/match-ids'].includes(r.source);
assert.deepEqual(config.redirects.filter(notGeneratedRedirect), oldConfig.redirects.filter(retainedRedirect));
assert.deepEqual(config.redirects.filter(r => newRedirects.some(rule => rule.source === r.source)), newRedirects);
assert.deepEqual(config.rewrites, [
    ...['/article-template', '/article-template.html'].map(source => ({ source, destination: '/api/article-redirect' })),
    ...ownedPaths.map(source => ({ source, destination: source + '.html' })),
    ...Object.keys(retirements.merged).flatMap(id => ['', '.html'].map(suffix => ({
        source: `/articles/${id}${suffix}`, destination: `/api/article-redirect?retiredId=${id}`
    })))
]);
assert(!Object.hasOwn(config, 'bulkRedirectsPath'), 'Routing must work on Vercel Hobby');
assert(read('.vercelignore').split(/\r?\n/).includes('.editorial/'));
execFileSync(process.execPath, [path.join(__dirname, 'generate-static.cjs'), '--check'], { cwd: root, stdio: 'inherit' });

const cleanupBaseline = JSON.parse(read('.editorial/image-cleanup-baseline.json'));
// The owner subsequently approved exactly 19 unused legacy exclusions.
const legacyCandidates = require('./article-32-image-replacement-evidence.json').unusedDeploymentCandidates.map(a => a.path);
assert.equal(legacyCandidates.length, 19);
const retiredStreamingFiles = ['watch-live.html', 'match-ids.html', 'streams.js', 'history-data.js',
    'site-config.js', 'banner/poster .png', 'bundle.min.css'];
assert.deepEqual(read('.vercelignore').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')), ['.editorial/', ...legacyCandidates, ...retiredStreamingFiles], 'Unapproved deployment exclusion');
const stripGeneratedRedirects = configToCompare => {
    const value = structuredClone(configToCompare);
    value.cleanUrls = oldConfig.cleanUrls;
    value.headers = value.headers.filter(rule => rule.source !== verificationFile);
    value.redirects = value.redirects.filter(notGeneratedRedirect).filter(retainedRedirect);
    delete value.rewrites;
    delete value.bulkRedirectsPath;
    return value;
};
assert.deepEqual(stripGeneratedRedirects(config), stripGeneratedRedirects(JSON.parse(cleanupBaseline['vercel.json'].text)), 'Cleanup changed protected deployment configuration');
for (const file of ['watch-live.html', 'offline.html']) {
    assert.equal(stripSiteChrome(file, p0.review.files[file] ? p0.baseline(file) : read(file)), stripSiteChrome(file, file === 'offline.html' ? release('542e4ef',file) : removeAds(cleanupBaseline[file].text)));
    assert(!/pagead2\.googlesyndication|adsbygoogle/.test(read(file)));
}
