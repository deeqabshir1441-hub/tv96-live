const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const evidence = require('./phase-1-6-preservation.json');
const review = require('./p0-review.json');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const normalize = text => text.replace(/\r\n/g, '\n');

function withoutApprovedVercelGit(config) {
    const { git, ...historicalConfig } = config;
    assert.deepEqual(git, { deploymentEnabled: { 'cloudflare-workers-migration': false } },
        'Only the approved Vercel deployment exclusion may change');
    return historicalConfig;
}

function approvedFile(file) {
    if (!Object.hasOwn(evidence.files, file)) return false;
    const current = normalize(fs.readFileSync(file, 'utf8'));
    // Check the new exception independently. The remaining configuration must
    // still match the pinned Phase 1-6 artifact.
    const comparable = file === 'vercel.json'
        ? JSON.stringify(withoutApprovedVercelGit(JSON.parse(current)), null, 2) + '\n'
        : current;
    assert.equal(hash(comparable), evidence.files[file], `Approved Phase 1–6 file: ${file}`);
    return true;
}

function assertFile(file, historicalDigest) {
    if (approvedFile(file)) return;
    assert.equal(hash(fs.readFileSync(file)), historicalDigest, `Protected historical file: ${file}`);
}

function relatedCard(html, id, kind = 'editorial-summary') {
    const cards = [...html.matchAll(/<article class="[^"]+"[^>]*>[\s\S]*?<\/article>/g)]
        .map(match => match[0])
        .filter(card => card.includes('class="' + kind) && card.includes('href="/articles/' + id + '"'));
    assert.equal(cards.length, 1, 'Unique article card for ' + id);
    return cards[0];
}

function assertReadingTime(file, id, minutes, kind) {
    const card = relatedCard(fs.readFileSync(file, 'utf8'), id, kind);
    assert(new RegExp('(?:^|[>\\s])' + minutes + ' min read(?:<|$)').test(card), `Reading time for article ${id} in ${file}`);
}

const revisedFields = new Set(['title', 'description', 'updatedAt', 'sources', 'wordCount']);
function metadataField(before, after, key) {
    if (before.id === 32 && revisedFields.has(key)) {
        assert.equal(hash(JSON.stringify(after)), evidence.article32Metadata, 'Approved Article 32 metadata');
        return;
    }
    assert.deepEqual(after[key], before[key], `Protected metadata ${before.id}.${key}`);
}

function article32BodyDigest(historicalDigest) {
    const revision = review.followupRevision.bodies[32];
    const approved = revision.revisions.at(-1);
    assert.equal(approved.before, revision.after, 'Article 32 Phase 3 approval chain');
    assert.equal(historicalDigest, revision.after, 'Article 32 historical archive body hash');
    return approved.after;
}

module.exports = { withoutApprovedVercelGit, assertFile, relatedCard, assertReadingTime, metadataField, article32BodyDigest };
