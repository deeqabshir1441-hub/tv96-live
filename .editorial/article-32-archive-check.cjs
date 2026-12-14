const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const model = require('./content-model.cjs');
const phases = require('./phase-1-6-preservation.cjs');
const review = require('./p0-review.json');
const { previous } = require('./p0-check.cjs');
const article = model.articles.find(a => a.id === 32);
const original = previous.articles.find(a => a.id === 32);

assert.equal(article.title, 'JJ Gabriel’s Manchester United exit request: What BBC Sport reported on 15 September 2026');
assert.equal(article.publishedAt, original.publishedAt);
assert.equal(article.updatedAt, '2026-12-05');
assert.equal(article.articleType, 'Archived report');
assert.equal(article.category, 'Manchester United / Archived Reports');
assert.equal(article.section, 'Archived Reports');
assert.equal(article.image, '/images/articles/academy-training.png');
const academy = require('./optimized-images.json')[article.image];
const imageEvidence = { png: academy.sourceSha256, webp: academy.deliverySha256 };
for (const [extension, digest] of Object.entries(imageEvidence)) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(`images/articles/academy-training.${extension}`)).digest('hex'), digest);
}

const body = model.articleContent[32].replace(/\r\n/g, '\n');
const digest = crypto.createHash('sha256').update(body).digest('hex');
assert.equal(digest, phases.article32BodyDigest(review.followupRevision.bodies[32].after));
assert(body.startsWith('<p><em>Archive of the reporting on 15 September 2026'));
assert(body.includes('no announcement of a completed release or move'));
assert(body.includes('Editorial revision, 5 December 2026'));
assert(body.includes('Article 31'));
assert.equal(article.sources.length, 5);
assert.deepEqual(Array.from(article.sources, source => new URL(source.url).hostname), [
    'www.bbc.co.uk', 'www.manchestereveningnews.co.uk', 'www.manutd.com', 'www.manutd.com', 'documents.uefa.com'
]);
for (const file of ['index.html', 'news.html', 'articles/32.html']) {
    const html = fs.readFileSync(file, 'utf8');
    assert(html.includes(article.title), `Dated BBC attribution missing: ${file}`);
    assert(html.includes(article.publishedAt), `Historical date missing: ${file}`);
    assert(html.includes('/articles/32'), `Article destination missing: ${file}`);
}
const page = fs.readFileSync('articles/32.html', 'utf8');
assert(page.includes('rel="canonical" href="https://www.tv96live.org/articles/32"'));
assert(!page.includes('Breaking news'));
console.log('PASS: Article 32 approved revision, source attributions, canonical URL, original publication date, and approved academy illustration.');
