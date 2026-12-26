// Explicit September 2026 editorial revision approvals; historical guards remain.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const review = require('./p0-review.json');
const research = require('./research-approvals.json');
assert(research.authorization);
assert.equal(research.articles[40].approvedAt, '2026-12-21');
assert.equal(research.articles[41].approvedAt, '2026-12-26');
const additions = Object.keys(research.articles).map(Number);
const model = require('./content-model.cjs');
const readCurrent = file => fs.readFileSync(path.join(root, file), 'utf8');
const baseline = file => execFileSync('git', ['show', `${review.baseCommit}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 24 });
const hash = text => require('node:crypto').createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
// Later AdSense phases changed these files after the historical approvals below.
const phaseFiles = {
    'matches.html': '937f8ce9b578a31bcd4c32b9726e01b740ac45a20addad4e26fd841e842fabc1',
    'standings.html': 'a635c42d1e57acdf0f95dbe6adc31e71e2bd58022bda1d5b92c483312d047b89',
    'privacy.html': '5c208143849a50563ac0e901d6a28e405767fce9129dc32837328ef6e0992607',
    'api/standings.js': '1feec16033f6afb69ccdb3d76151abc6309e521e19f6ad9e385eee5c3edec1fc',
    'api/matches.js': 'b845a92f2d0a4a350cd0558162abdd10cfe1bbe3d59a3c722b97e43ebba8c612',
    'matches-data.js': 'b71de3a0f640e923316a0a8e5e541150bd9fe3cc2d923ac9e0ce87158baee88b',
    'sw.js': '867df189682b5aae73598966f9061c8daaa724d8dc8ecb9a28ce9c75ce35faa6',
    'style.css': 'c81206d579cd2c6780ff01caba4f0e495b3b69d5a980f46671f2e5485f14a17b',
    'site-header.js': '9debbcf357f62c32d506559743476331473cf5ae27c6b19412bafbdc65b6210c',
    'site-chrome.css': '1c0dc3fd964d6bab315276c24529cae814d6414baa0ee91df359055d62b5e6bf',
    '.editorial/article-template.html': '2bcd9864f711ca270c401732879115d65dbd87a3df4f5c086d0e9ace0afd5164'
};
for (const [file, expected] of Object.entries(phaseFiles)) {
    assert.equal(hash(readCurrent(file)), expected, `Approved AdSense phase file changed: ${file}`);
}
const read = file => Object.hasOwn(phaseFiles, file)
    ? execFileSync('git', ['show', `9226301:${file}`], { cwd: root, encoding: 'utf8' })
    : readCurrent(file);
// Later user-authorized match coverage changes have their own narrow approvals.
// Keep validating all original P0 protections against their original baselines.
const coverage = review.coverageRevision;
const coverageBefore = file => coverage?.files[file]
    ? execFileSync('git', ['show', `${coverage.baseCommit}:${file}`], { cwd: root, encoding: 'utf8' })
    : read(file);
for (const [file, approval] of Object.entries(coverage?.files || {})) {
    assert.equal(hash(coverageBefore(file)), approval.before, `Coverage baseline: ${file}`);
    assert.equal(hash(read(file)), approval.after, `Unreviewed coverage change: ${file}`);
}
const context = vm.createContext({});
vm.runInContext(baseline('.editorial/article-content.js') + '\n' + baseline('.editorial/news-data.js') + '\nglobalThis.previous = { articleContent, articles };', context);
const previous = context.previous;
for (const [id, body] of Object.entries(model.articleContent)) {
    const approval = review.bodies[id];
    const followup = review.followupRevision?.bodies?.[id];
    if (approval) {
        assert(approval.reason, `Missing revision reason: ${id}`);
        assert.equal(hash(previous.articleContent[id]), approval.before, `P0 body baseline: ${id}`);
        if (followup) {
            assert(followup.reason && review.followupRevision.authorizedAt, `Missing follow-up authorization: ${id}`);
            assert.equal(followup.before, approval.after, `Follow-up must preserve prior approved hash: ${id}`);
            let approvedHash=followup.after;
            for(const revision of followup.revisions||[]){
                assert(revision.reason&&revision.authorizedAt&&revision.authorization,`Missing subsequent authorization: ${id}`);
                assert.equal(revision.before,approvedHash,`Subsequent body approval chain: ${id}`);
                approvedHash=revision.after;
            }
            assert.equal(hash(body), approvedHash, `Unreviewed follow-up body change: ${id}`);
        } else assert.equal(hash(body), approval.after, `Unreviewed P0 body change: ${id}`);
    } else if (Object.hasOwn(research.articles, id)) {
        const record = research.articles[id];
        assert(!Object.hasOwn(previous.articleContent, id) && record.origin, 'New release evidence: ' + id);
        assert.equal(hash(body), record.bodySha256, 'Research body: ' + id);
    } else assert.equal(body, previous.articleContent[id], `Unapproved body change: ${id}`);
}
for (const [file, approval] of Object.entries(review.files)) {
    assert.equal(hash(baseline(file)), approval.before, `P0 file baseline: ${file}`);
    const followup = review.followupRevision?.files?.[file];
    if (followup) {
        const evidence = require('./standings-source-revision.json');
        assert.equal(file, 'standings.html', 'Only approved Standings UI follow-up');
        assert(followup.reason && followup.authorizedAt && followup.authorization);
        assert.equal(hash(evidence.beforeText), approval.after, `Original approved P0 page: ${file}`);
        assert.equal(followup.before, approval.after, `P0 page approval chain: ${file}`);
        assert.equal(hash(coverageBefore(file)), followup.after, `Unreviewed page follow-up: ${file}`);
    } else assert.equal(hash(coverageBefore(file)), approval.after, `Unreviewed P0 page change: ${file}`);
}
const protectedFiles = ['api/matches.js', 'api/standings.js', 'matches-data.js', 'streams.js', 'site-config.js', 'history-data.js', 'ads.txt', 'robots.txt', 'sw.js', 'site-header.js', 'site-chrome.css', 'style.css', '.editorial/article-template.html'];
for (const file of protectedFiles) assert.equal(hash(coverageBefore(file)), hash(baseline(file)), `Protected system: ${file}`);
assert(fs.readFileSync(path.join(root, 'logo/Logo.png')).equals(execFileSync('git', ['show', `${review.baseCommit}:logo/Logo.png`], { cwd: root })), 'Logo changed');
const scripts = html => [...html.replace(/\r\n/g, "\n").matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(m => ({ attributes: m[1], body: m[2] }));
const watchPlayer = html => scripts(html).find(s => s.body.includes("const video = document.getElementById('live-video')")).body;
assert.equal(watchPlayer(read('watch-live.html')), watchPlayer(baseline('watch-live.html')), 'Enabled HLS/player implementation changed');
const loaders = html => scripts(html).filter(s => /googlesyndication|umami|_vercel\/insights|consent|fundingchoices/.test(s.attributes + s.body));
for (const file of ['index.html', 'news.html', 'matches.html', 'standings.html', 'watch-live.html', 'about.html', 'privacy.html']) {
    const previousLoaders = loaders(baseline(file));
    const expected = file === 'index.html'
        ? previousLoaders.filter(script => !script.attributes.includes('adsbygoogle.js'))
        : previousLoaders;
    // cc22364 retired this exact loader on these two surfaces.
    if (['index.html','news.html'].includes(file)) {
        const index = expected.findIndex(s => s.attributes === ' defer src="/_vercel/insights/script.js"' && !s.body);
        assert(index >= 0, 'Missing historical Insights loader');
        expected.splice(index, 1);
    }
    assert.deepEqual(loaders(read(file)), expected, `Advertising/analytics/consent changed: ${file}`);
}
const styles = html => [...html.replace(/\r\n/g, "\n").matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]);
assert.deepEqual(styles(read('index.html')), styles(execFileSync('git', ['show','5830244:index.html'], {cwd:root,encoding:'utf8'})), 'Homepage design CSS changed');
assert.deepEqual(Array.from(model.getPublishedArticles(), a => a.id), [3,9,10,12,13,14,15,16,17,18,19,21,22,23,24,32,...additions]);
for (const a of model.articles) {
    const original = previous.articles.find(old => old.id === a.id);
    const record = research.articles[a.id];
    assert(original || record, 'Unregistered article: ' + a.id);
    assert.equal(a.publishedAt, (original || record).publishedAt, 'Historical publication date changed: ' + a.id);
    if (record) {
        assert.equal(a.image, record.image);
        assert.equal(a.section, 'Original Research');
        assert(model.articleContent[a.id]);
    }
    const revision = review.followupRevision?.bodies?.[a.id];
    if (revision?.revisionDate) assert.equal(a.updatedAt, revision.revisionDate, 'Approved revision: ' + a.id);
}
// Date-only editorial revisions use the site's Nairobi calendar date. Publication
// timestamps remain absolute instants; future calendar dates are still rejected.
const editorialToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
for (const a of model.getPublishedArticles()) {
    const related = Array.from(model.getRelatedArticles(a), item => item.id);
    assert.equal(new Set(related).size, 3, 'Duplicate recommendation: ' + a.id);
    assert(!related.includes(a.id), 'Self recommendation: ' + a.id);
    for (const [from,to] of [[17,39],[36,35],[33,40],[18,41]]) {
        if (a.id === from) assert(related.includes(to), 'Missing approved recommendation: ' + from);
        if (a.id === to) assert(!related.includes(from), 'Reciprocal recommendation: ' + to);
    }
    assert(Date.parse(a.publishedAt) <= Date.now(), `Future publication: ${a.id}`);
    assert(!a.updatedAt || (/^\d{4}-\d{2}-\d{2}$/.test(a.updatedAt) ? a.updatedAt <= editorialToday : Date.parse(a.updatedAt) <= Date.now()), `Future update: ${a.id}`);
    assert(model.getPublishedArticles().some(other => other.id !== a.id && model.getRelatedArticles(other).some(related => related.id === a.id)), `No incoming related links: ${a.id}`);
}
console.log('PASS: explicit P0 body/page approvals, original publication dates, no orphans, protected APIs/player/ads/analytics/logo/home styles.');
module.exports = { review, previous, baseline, coverageBefore };
