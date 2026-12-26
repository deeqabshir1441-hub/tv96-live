const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sportApi = process.argv.includes('--sportapi');
// Opt-in only. Never infer a namespace or reuse a provider binding.
const recapArgs = process.argv.filter(arg => arg.startsWith('--highlights-kv-id'));
assert(recapArgs.length <= 1 && recapArgs.every(arg => sportApi && /^--highlights-kv-id=[0-9a-f]{32}$/.test(arg)),
    'Provide one dedicated highlights KV namespace ID with --sportapi');
const recapId = recapArgs[0]?.split('=')[1];
const liveChecks = process.argv.filter(arg => arg.startsWith('--live-checks='));
assert(liveChecks.length <= 1 && liveChecks.every(arg => sportApi && /^--live-checks=[0-6]$/.test(arg)),
    'Only 0 through 6 additional attempts on 14 December 2026 UTC are supported');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'wrangler.jsonc'), 'utf8'));
assert.equal(config.name, 'tv96-live');
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert(!config.route && !config.routes && !config.env && !config.services);
assert.deepEqual(config.migrations, [{ tag: 'provider-v1', new_sqlite_classes: ['FootballProvider'] }]);
assert.deepEqual(config.durable_objects.bindings, [{ name: 'PROVIDER_COORDINATOR', class_name: 'FootballProvider' }]);

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'tv96-live-production-'));
const worker = path.join(output, 'worker');
fs.mkdirSync(worker);
fs.mkdirSync(path.join(output, 'api'));
const entry = sportApi ? 'sportapi-production.mjs' : 'production-maintenance.mjs';
const extra = sportApi ? ['sportapi-coordinator.mjs', 'sportapi-transport.mjs'] : [];
if (recapId) {
    extra.push('manual-recaps.mjs', 'recaps-entry.mjs');
    fs.copyFileSync(path.join(__dirname, '../match-recaps.js'), path.join(output, 'match-recaps.js'));
}
for (const file of [entry, ...extra, 'worker.mjs', 'provider-coordinator.mjs']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(worker, file));
}
const providers = ['api-football-mock.mjs', 'football-data.mjs', 'service.mjs', 'settings.mjs', 'validation.mjs'];
if (sportApi) providers.push('sportapi.mjs');
fs.mkdirSync(path.join(worker, 'providers'));
for (const file of providers) {
    fs.copyFileSync(path.join(__dirname, 'providers', file), path.join(worker, 'providers', file));
}
fs.copyFileSync(path.join(__dirname, '../api/article-redirect.js'), path.join(output, 'api/article-redirect.js'));
execFileSync(process.execPath, [path.join(__dirname, 'build-assets.cjs'), ...(sportApi ? ['--sportapi'] : []), '--output=' + path.join(output, 'assets')]);

delete config.$schema;
delete config.secrets;
config.name = 'tv96-live-production';
// Preserve the existing www Worker route in future maintenance packages.
config.routes = [{ pattern: 'www.tv96live.org/*', zone_name: 'tv96live.org' }];
config.main = './worker/' + (recapId ? 'recaps-entry.mjs' : entry);
if (recapId) {
    config.kv_namespaces = [{ binding: 'TV96_HIGHLIGHTS', id: recapId }];
    config.assets.run_worker_first.push('/match-recaps.json');
}
config.assets.directory = './assets';
config.vars = { FOOTBALL_PROVIDER_MODE: 'maintenance' };
if (sportApi) {
    config.vars = { FOOTBALL_PROVIDER_MODE: 'live', FOOTBALL_PROVIDER: 'sportapi',
        SPORTAPI_QUOTA_OWNER: config.name, SPORTAPI_DEC14_CHECKS: liveChecks[0]?.split('=')[1] ?? '0' };
    config.secrets = { required: ['SPORTAPI_KEY'] };
}
config.observability = { enabled: false, logs: { enabled: false }, traces: { enabled: false }, issues: { enabled: false } };
fs.writeFileSync(path.join(output, 'wrangler.jsonc'), JSON.stringify(config, null, 2) + '\n');
const files = fs.readdirSync(output, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(output, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
const checksums = files.map(file => createHash('sha256').update(fs.readFileSync(path.join(output, file)))
    .digest('hex') + '  ' + file);
fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
console.log(path.join(output, 'wrangler.jsonc'));
