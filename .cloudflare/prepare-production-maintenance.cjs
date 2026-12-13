const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
for (const file of ['production-maintenance.mjs', 'worker.mjs', 'provider-coordinator.mjs']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(worker, file));
}
const providers = ['api-football-mock.mjs', 'football-data.mjs', 'service.mjs', 'settings.mjs', 'validation.mjs'];
fs.mkdirSync(path.join(worker, 'providers'));
for (const file of providers) {
    fs.copyFileSync(path.join(__dirname, 'providers', file), path.join(worker, 'providers', file));
}
fs.copyFileSync(path.join(__dirname, '../api/article-redirect.js'), path.join(output, 'api/article-redirect.js'));
execFileSync(process.execPath, [path.join(__dirname, 'build-assets.cjs'), '--output=' + path.join(output, 'assets')]);

delete config.$schema;
delete config.secrets;
config.name = 'tv96-live-production';
// Preserve the existing www Worker route in future maintenance packages.
config.routes = [{ pattern: 'www.tv96live.org/*', zone_name: 'tv96live.org' }];
config.main = './worker/production-maintenance.mjs';
config.assets.directory = './assets';
config.vars = { FOOTBALL_PROVIDER_MODE: 'maintenance' };
config.observability = { enabled: false, logs: { enabled: false }, traces: { enabled: false }, issues: { enabled: false } };
fs.writeFileSync(path.join(output, 'wrangler.jsonc'), JSON.stringify(config, null, 2) + '\n');
const files = fs.readdirSync(output, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(output, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
const checksums = files.map(file => createHash('sha256').update(fs.readFileSync(path.join(output, file)))
    .digest('hex') + '  ' + file);
fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
console.log(path.join(output, 'wrangler.jsonc'));
