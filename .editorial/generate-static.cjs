// Run locally before deployment. The sources and this generator never deploy.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const model = require('./content-model.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const check = process.argv.includes('--check');
const adFreePages = ['index.html', 'matches.html', 'standings.html', 'privacy.html',
    'contact.html', 'terms.html', 'offline.html', '404.html', 'watch-live.html', 'match-ids.html'];
const adLoader = /adsbygoogle|pagead2\.googlesyndication\.com|googleads\.g\.doubleclick\.net/i;
const origin = 'https://www.tv96live.org';
const retiredStreamingFiles = ['watch-live.html', 'match-ids.html', 'streams.js',
    'history-data.js', 'site-config.js', 'banner/poster .png', 'bundle.min.css'];
const retiredStreaming = /\b(?:watch-live|match-ids|_streaming-disabled)\b|(?:streams|history-data|site-config|hls)\.js|\.m3u8\b|STREAMING_ENABLED|<video\b/i;
const deploymentExclusions = read('.vercelignore').split(/\r?\n/);
for (const file of retiredStreamingFiles) {
    assert(deploymentExclusions.includes(file), `Retired streaming file is deployable: ${file}`);
}

function checkPublicPage(file, html) {
    if (adFreePages.includes(file)) {
        assert(!adLoader.test(html), `AdSense is disabled on ${file}`);
    }
    if (!retiredStreamingFiles.includes(file)) {
        assert(!retiredStreaming.test(html), `Retired streaming reference in ${file}`);
    }
    for (const [, href] of html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
        const url = new URL(href.replace(/&amp;/gi, '&'), origin + '/' + file);
        if (url.origin !== origin || !/^\/standings(?:\.html)?\/?$/i.test(url.pathname)) continue;
        assert(!url.searchParams.getAll('league').some(league => /^(?:EL|(?:UEFA )?Europa League)$/i.test(league.trim())),
            `Unsupported Europa League standings link in ${file}: ${href}`);
    }
}

for (const file of fs.readdirSync(root).filter(file => file.endsWith('.html'))) {
    checkPublicPage(file, read(file));
}
for (const file of fs.readdirSync(path.join(root, 'articles')).filter(file => file.endsWith('.html'))) {
    checkPublicPage(`articles/${file}`, read(`articles/${file}`));
}
for (const file of ['api/matches.js', 'matches-data.js', 'site-header.js', 'sw.js', 'manifest.json', 'vercel.json']) {
    assert(!retiredStreaming.test(read(file)), `Retired streaming reference in ${file}`);
}

function output(file, text) {
    if (file.endsWith('.html')) checkPublicPage(file, text);
    const previous = fs.existsSync(path.join(root, file)) ? read(file) : null;
    const unchanged = previous?.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n');
    if (check) assert(unchanged, `Stale generated output: ${file}`);
    else if (!unchanged) fs.writeFileSync(path.join(root, file), text);
}
const published = model.getPublishedArticles();
assert.equal(new Set(published.map(a => a.id)).size, published.length);
const escape = model.escapeArticleText;

// Render recommendations even when the live package omits news-data.js.
function readingCards(article, standings = false) {
    const exclude = new Set(article ? [article.id, ...model.getRelatedArticles(article).map(a => a.id)] : []);
    const beyond = standings && published.find(a => a.id === 16);
    if (beyond) exclude.add(beyond.id);
    const preferred = standings ? [33, 34, 15, 18, 19] : [35, 9, 17, 16, 21];
    const candidates = article ? model.getRelatedArticles(article, published.length) : published;
    const contextual = article ? candidates.filter(a => a.category === article.category ||
        (article.section && a.section === article.section)).map(a => a.id) : [];
    const picks = [...new Set([...contextual, ...preferred, ...candidates.map(a => a.id)])]
        .filter(id => !exclude.has(id)).map(id => published.find(a => a.id === id)).filter(Boolean).slice(0, 5);
    assert(picks.length >= 4, 'Too few published recommendations');
    const links = picks.map(a => `<li><a href="/articles/${a.id}">${escape(a.title)}</a></li>`).join('\n');
    const card = (title, icon, body) => `<div class="sidebar-widget">
    <h3 class="widget-title"><i class="fa-solid fa-${icon}" aria-hidden="true"></i>${title}</h3>
    ${body}
</div>`;
    const reading = card('Recommended Reading', 'fire', `<ul class="trending-list">${links}</ul>`);
    const follow = card('Following a competition', 'futbol',
        '<p>Follow football fixtures and live scores across 14 competitions, and explore standings from six major leagues.</p>\n    <p><a href="/matches">Matches</a> &middot; <a href="/standings">Standings</a></p>');
    const extra = beyond ? card('Beyond the table', 'chart-line',
        '<p><a href="/articles/16">What expected goals tell you about performance</a></p>') : '';
    return [reading, standings ? extra : follow].filter(Boolean).join('\n');
}
const template = read('.editorial/article-template.html');
const imageManifest = JSON.parse(read('.editorial/optimized-images.json'));
const deliveryImage = article => article.image === '/editorial-fallback.png' ? article.image : article.image ? article.image.replace(/\.png$/i, '.webp') : '';
const marker = '<!-- Generated by .editorial/generate-static.cjs; edit the central sources. -->';
if (!check) fs.mkdirSync(path.join(root, 'articles'), { recursive: true });
for (const article of published) {
    assert(Number.isSafeInteger(article.id) && article.id > 0);
    const url = `${origin}/articles/${article.id}`;
    const title = `${article.title} | TV96 Live`;
    const delivered = deliveryImage(article);
    if (delivered && delivered !== '/editorial-fallback.png') {
        const record = imageManifest[article.image];
        assert(record, `Unoptimized image: ${article.image}`);
        for (const [asset, expected] of [[article.image, record.sourceSha256], [delivered, record.deliverySha256]]) {
            assert(fs.existsSync(path.join(root, asset.slice(1))), `Missing image: ${asset}`);
            assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, asset.slice(1)))).digest('hex'), expected, `Stale optimized asset: ${asset}`);
        }
    }
    const image = new URL(delivered || '/editorial-fallback.png', origin).href;
    const schema = {
        '@context': 'https://schema.org', '@type': 'Article', headline: article.title,
        description: article.description, mainEntityOfPage: url, url,
        datePublished: article.publishedAt, articleSection: article.category,
        author: { '@type': 'Organization', name: article.author, url: origin + '/about#editorial' },
        publisher: { '@type': 'Organization', name: 'TV96 Live' },
        wordCount: article.wordCount, inLanguage: 'en'
    };
    if (article.updatedAt) schema.dateModified = article.updatedAt;
    if (article.image) schema.image = image;
    const head = `<title id="page-title">${escape(title)}</title>
    <meta id="meta-description" name="description" content="${escape(article.description)}">
    <link id="canonical-url" rel="canonical" href="${url}">
    <meta id="og-title" property="og:title" content="${escape(title)}">
    <meta id="og-description" property="og:description" content="${escape(article.description)}">
    <meta id="og-url" property="og:url" content="${url}">
    <meta property="og:type" content="article">
    <meta id="og-image" property="og:image" content="${escape(image)}">
    <meta property="article:published_time" content="${escape(article.publishedAt)}">
    <meta property="article:modified_time" content="${escape(article.updatedAt || article.publishedAt)}">
    <meta property="article:author" content="${escape(article.author)}">
    <script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>`;
    const date = value => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(value));
    const fields = {
        HEAD: head + ([37, 38, 39, 40, 41].includes(article.id) ? '<style>body.light-mode #articleHero{background:#eff8f7}body.light-mode #articleHero #articleTitle{color:#046248;-webkit-text-fill-color:#046248}body.light-mode #articleHero .hero-meta,body.light-mode #articleHero .hero-meta a{color:#223b48}</style>' : ''),
        TITLE: escape(article.title), PUBLISHED: escape(article.publishedAt), DATE: date(article.publishedAt),
        UPDATED: article.updatedAt ? ` · Updated <time datetime="${escape(article.updatedAt)}">${date(article.updatedAt)}</time>` : '',
        CATEGORY: escape(article.category), AUTHOR: escape(article.author), TYPE: escape(`${article.articleType} · ${model.getArticleReadingTime(article)}`),
        IMAGE: delivered ? `<img class="article-main-image" src="${escape(delivered)}" alt="${escape(article.imageAlt || article.title)}" decoding="async">\n        ` : '',
        BODY: model.articleContent[article.id],
        SOURCES: (article.sources || []).map(source => `<a href="${escape(source.url)}" target="_blank" rel="noopener noreferrer">${escape(source.name)}</a>`).join('; '),
        SIDEBAR: readingCards(article),
        RELATED: model.getRelatedArticles(article).map(model.renderArticleSummary).join('\n')
    };
    output(`articles/${article.id}.html`, template.replace('<!DOCTYPE html>', '<!DOCTYPE html>\n' + marker).replace(/\{\{([A-Z]+)\}\}/g, (_, key) => {
        assert(Object.hasOwn(fields, key), `Unknown template field: ${key}`);
        return fields[key];
    }));
}
// Unpublishing removes only files made by this generator, never unrelated files.
for (const name of fs.readdirSync(path.join(root, 'articles'))) {
    if (!/^\d+\.html$/.test(name) || published.some(a => name === `${a.id}.html`)) continue;
    assert(read(`articles/${name}`).includes(marker), `Refusing to remove non-generated file: ${name}`);
    assert(!check, `Stale unpublished page: ${name}`);
    fs.unlinkSync(path.join(root, 'articles', name));
}
output('news-data.js', '// Generated published-only metadata. Edit .editorial/news-data.js and regenerate.\nconst articles = ' + JSON.stringify(published.map(({ imageCandidate, imageReviewRequired, sourceReviewRequired, imageType, rightsStatus, brandingReview, ...publicRecord }) => ({ ...publicRecord, image: deliveryImage(publicRecord) })), null, 4) + ';\n\n' + model.helpers.map(name => model[name].toString()).join('\n\n') + '\n');
let news = read('news.html');
for (const [name, value] of Object.entries({ SIDEBAR: readingCards(), FEATURED: model.getFeaturedArticles(3).map(model.renderArticleSummary).join('\n'), NEWS: [...published].sort((a,b) => new Date(b.publishedAt) - new Date(a.publishedAt) || b.id - a.id).map(a => model.renderNewsCard({ ...a, image: deliveryImage(a) })).join('\n'), COUNT: `${published.length} articles · All` })) {
    const pattern = new RegExp(`(<!-- BEGIN STATIC ${name} -->)[\\s\\S]*?(<!-- END STATIC ${name} -->)`);
    assert(pattern.test(news), `Missing News marker: ${name}`);
    news = news.replace(pattern, (_, start, end) => start + value + end);
}
output('news.html', news);
const standings = read('standings.html');
const sidebarMarker = /(<!-- BEGIN STATIC SIDEBAR -->)[\s\S]*?(<!-- END STATIC SIDEBAR -->)/;
assert(sidebarMarker.test(standings), 'Missing standings sidebar marker');
output('standings.html', standings.replace(sidebarMarker, (_, start, end) => start + readingCards(null, true) + end));
const home = read('index.html');
const homeMarker = /(<!-- BEGIN STATIC HOME -->)[\s\S]*?(<!-- END STATIC HOME -->)/;
assert(homeMarker.test(home), 'Missing homepage Featured marker');
const homeStyle = /<style id="home-layout">[\s\S]*?<\/style>/;
assert(homeStyle.test(home), 'Missing homepage style marker');
output('index.html', home
    .replace(homeStyle, () => '<style id="home-layout">\n' + read('.editorial/home.css').trim() + '\n</style>')
    .replace(homeMarker, (_, start, end) => start + require('./home.cjs')() + end));
const pages = ['', 'matches', 'standings', 'news', 'about', 'contact', 'privacy', 'terms'];
const urls = pages.map(page => `  <url><loc>${origin}/${page}</loc></url>`);
for (const a of published) urls.push(`  <url><loc>${origin}/articles/${a.id}</loc><lastmod>${(a.updatedAt || a.publishedAt).slice(0,10)}</lastmod></url>`);
output('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.join('\n') + '\n</urlset>\n');
const config = JSON.parse(read('vercel.json'));
const verificationFile = 'googleae8e7d185b7c98c3.html';
assert.equal(read(verificationFile), `google-site-verification: ${verificationFile}`, 'Search Console verification file differs from its original bytes');
assert(home.includes('<meta name="google-site-verification" content="googleae8e7d185b7c98c3">'), 'Search Console verification tag changed');
// Only articles through 36 had legacy aliases. New articles use the clean static route.
const legacyArticles = published.filter(article => article.id <= 36);
const staticPaths = [...pages.filter(Boolean), 'offline', '404', ...legacyArticles.map(a => `articles/${a.id}`)]
    .map(page => `/${page}`);
const generatedRoute = source => /^\/articles\/(?:\d+(?:\.html)?|:id)$/.test(source) ||
    staticPaths.includes(source.replace(/\.html$/, '')) ||
    ['/index', '/index.html', '/article-template', '/article-template.html', '/' + verificationFile.slice(0, -5)].includes(source);
// Keep the verification filename literal while retaining clean public page URLs.
config.cleanUrls = false;
config.rewrites = (config.rewrites || []).filter(rule => !generatedRoute(rule.source));
config.rewrites.push(
    ...['/article-template', '/article-template.html'].map(source => ({ source, destination: '/api/article-redirect' })),
    ...staticPaths.map(source => ({ source, destination: source + '.html' }))
);
config.headers = config.headers.filter(rule => rule.source !== '/' + verificationFile);
config.headers.push({ source: '/' + verificationFile, headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] });
delete config.bulkRedirectsPath;
const retirements = require('./article-retirements.cjs');
config.redirects = config.redirects.filter(rule => !generatedRoute(rule.source));
config.redirects.push(
    ...['/index', '/index.html'].map(source => ({ source, destination: '/', permanent: true })),
    ...staticPaths.map(destination => ({ source: destination + '.html', destination, permanent: true })),
    { source: '/' + verificationFile.slice(0, -5), destination: '/' + verificationFile, permanent: true }
);
const destinations = Object.fromEntries(legacyArticles.map(a => [a.id, `/articles/${a.id}`]));
const retiredRewrites = [];
for (const [id, destination] of Object.entries(retirements.merged)) {
    assert(published.some(a => a.id === destination), `Unpublished merge destination: ${destination}`);
    destinations[id] = `/articles/${destination}`;
    for (const suffix of ['', '.html']) {
        retiredRewrites.push({ source: `/articles/${id}${suffix}`, destination: `/api/article-redirect?retiredId=${id}` });
    }
}
const handlerFile = 'api/article-redirect.js';
const handler = read(handlerFile);
const mapMarker = /(\/\/ BEGIN LEGACY ARTICLES)[\s\S]*?(\/\/ END LEGACY ARTICLES)/;
assert(mapMarker.test(handler), 'Missing legacy article redirect map marker');
output(handlerFile, handler.replace(mapMarker, (_, start, end) => `${start}\nconst destinations = ${JSON.stringify(destinations, null, 4)};\n${end}`));
config.rewrites.push(...retiredRewrites);
output('vercel.json', JSON.stringify(config, null, 2) + '\n');
console.log(`PASS: ${published.length} static articles ${check ? 'verified' : 'generated'}, published-only metadata, raw News discovery, sitemap and legacy redirects.`);
