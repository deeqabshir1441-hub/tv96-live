const phases = require('./phase-1-6-preservation.cjs');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const evidence = require('./standings-source-revision.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
phases.assertFile('standings.html', evidence.afterRaw);
assert.equal(hash(evidence.beforeText), evidence.beforeRaw, 'Original standings source evidence');
const standings = fs.readFileSync('standings.html', 'utf8');
for (const id of ['standingsSourceNotice', 'standings-update-status', 'retry-standings']) assert(standings.includes(`id="${id}"`), id);
assert(!/adsbygoogle/.test(standings), 'Standings is ad-free');
for (const source of ['official', 'calculated-from-finished-matches']) assert(standings.includes(`source === "${source}"`), source);
const article3 = require('./article-3-revision-evidence.json');
for (const [file,digest] of Object.entries(evidence.protectedFiles)) {
    const approval = article3.sourceFiles[file] || article3.generatedFiles[file];
    if (approval) assert.equal(approval.before, digest, `Article 3 preserves Standings-era baseline: ${file}`);
    const article9 = require('./article-9-revision-evidence.json');
    const next = article9.sourceFiles[file] || article9.generatedFiles[file];
    if(next)assert.equal(next.before,approval?.after || digest,`Article 9 preserves prior approved baseline: ${file}`);
    phases.assertFile(file, require('./article-21-preservation.cjs').file(file, next?.after || approval?.after || digest));
}
console.log('PASS: approved Standings page hash; API, ranking implementation, other pages, article sources, Article 32 and image bytes preserved.');
