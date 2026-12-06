// Explicit September 2026 editorial revision approvals; historical guards remain.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const review = require('./p0-review.json');
const model = require('./content-model.cjs');
const readCurrent = file => fs.readFileSync(path.join(root, file), 'utf8');
const baseline = file => execFileSync('git', ['show', `${review.baseCommit}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 24 });
const hash = text => require('node:crypto').createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
// Later AdSense phases changed these files after the historical approvals below.
const phaseFiles = {
    'matches.html': '6de97ef4f292585ba19bb27a37cabee50f5b83594b949af322e1c4d0e1b6ef9e',
    'standings.html': '2e4e7214101def926a5dea457be642b881790cd51dc621500523f4c19748cd1d',
    'privacy.html': '2d8f4404dcac13702d7e1dacdd5944b33962e9c89b07aed084679f753a033a09',
    'api/standings.js': '1feec16033f6afb69ccdb3d76151abc6309e521e19f6ad9e385eee5c3edec1fc',
    'api/matches.js': 'b845a92f2d0a4a350cd0558162abdd10cfe1bbe3d59a3c722b97e43ebba8c612',
    'matches-data.js': 'a3eba4ed67b59164235faf614f10f9733bd39ae3d0758d418bb18d0d311d3e0e',
    'sw.js': '867df189682b5aae73598966f9061c8daaa724d8dc8ecb9a28ce9c75ce35faa6',
    'style.css': '9651ca454b358613a6929fac4fa8100a3d293617c37f4c5e1e45637d1cce2a11',
    'site-header.js': '54cf3a5c7d307fecf950795d0320dead5d48343eabb9e2a42314707e579e2c73',
    'site-chrome.css': '21446d5d5802b90ee2ab2bc8b7a4d50243c1e08c1c6d378c41814f1076abe4bd',
    '.editorial/article-template.html': '502dc7ea0478bb7d8c30fcda28b9c9d960a8a36b16204d1b139b1aee1d067026'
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
    assert.deepEqual(loaders(read(file)), expected, `Advertising/analytics/consent changed: ${file}`);
}
const styles = html => [...html.replace(/\r\n/g, "\n").matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]);
assert.deepEqual(styles(read('index.html')), styles(baseline('index.html')), 'Homepage design CSS changed');
assert.deepEqual(Array.from(model.getPublishedArticles(), a => a.id), [3,9,10,12,13,14,15,16,17,18,19,21,22,23,24,32]);
for (const a of model.articles) assert.equal(a.publishedAt, previous.articles.find(old => old.id === a.id).publishedAt, `Historical publication date changed: ${a.id}`);
// Date-only editorial revisions use the site's Nairobi calendar date. Publication
// timestamps remain absolute instants; future calendar dates are still rejected.
const editorialToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
for (const a of model.getPublishedArticles()) {
    assert(Date.parse(a.publishedAt) <= Date.now(), `Future publication: ${a.id}`);
    assert(!a.updatedAt || (/^\d{4}-\d{2}-\d{2}$/.test(a.updatedAt) ? a.updatedAt <= editorialToday : Date.parse(a.updatedAt) <= Date.now()), `Future update: ${a.id}`);
    assert(model.getPublishedArticles().some(other => other.id !== a.id && model.getRelatedArticles(other).some(related => related.id === a.id)), `No incoming related links: ${a.id}`);
}
console.log('PASS: explicit P0 body/page approvals, original publication dates, no orphans, protected APIs/player/ads/analytics/logo/home styles.');
module.exports = { review, previous, baseline, coverageBefore };
