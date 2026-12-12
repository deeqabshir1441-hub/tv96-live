// Generate local, untracked staging artifacts. This script performs no network I/O.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

const [variant, hostname, cutover] = process.argv.slice(2);
const benchmarkSize = { 'benchmark-74': 74, 'benchmark-250': 250 }[variant];
assert(benchmarkSize || ['recovery', 'mock-success', 'mock-rate', 'mock-date', 'mock-cycle'].includes(variant), 'Select a staging variant');
assert(['off', 'preserve-enabled'].includes(hostname), 'Select the separately approved hostname policy');
if (variant === 'mock-cycle') {
    assert(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(cutover ?? '') &&
        Date.parse(cutover) > Date.now(), 'Specify the planned future UTC cutoff for this mocked build');
} else {
    assert.equal(cutover, undefined);
}
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'wrangler.staging.jsonc'), 'utf8'));
assert.equal(config.name, 'tv96-live-staging');
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert.equal(config.assets.run_worker_first, true);
assert(!config.routes && !config.route);
assert.deepEqual(config.migrations, [{ tag: 'provider-v1', new_sqlite_classes: ['FootballProvider'] }]);
assert.deepEqual(config.durable_objects.bindings, [{ name: 'PROVIDER_COORDINATOR', class_name: 'FootballProvider' }]);
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'tv96-phase5c-'));
const source = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
function replaceOnce(original, search, replacement) {
    assert.equal(original.split(search).length, 2, 'Expected exactly one source anchor: ' + search);
    return original.replace(search, replacement);
}
fs.mkdirSync(path.join(output, 'api'));
fs.mkdirSync(path.join(output, 'worker'));
for (const file of ['article-redirect']) {
    fs.writeFileSync(path.join(output, 'api', file + '.js'), source('../api/' + file + '.js'));
}
fs.cpSync(path.join(__dirname, 'providers'), path.join(output, 'worker/providers'), { recursive: true });
let staging = replaceOnce(source('staging.mjs'), ' https://crests.football-data.org', '');
let worker = source('worker.mjs');
let coordinator = source('provider-coordinator.mjs');
if (benchmarkSize) {
    const id = randomUUID();
    const runId = randomUUID().replaceAll('-', '');
    const namespace = `${id}-${runId}`;
    worker = replaceOnce(worker, "getByName(settings.objectName)", `getByName('football-data-bench-${namespace}')`);
    worker = replaceOnce(worker, "set('tv96-cache-v3'", `set('tv96-bench-${namespace}'`);
    worker = replaceOnce(worker, 'fetch: (...args) => fetch(...args)', 'fetch: mockProvider');
    worker = "import mockProvider from './mock-provider.mjs';\n" + worker;
    worker = replaceOnce(worker, "'content-type': 'application/json', 'cache-control': 'public, max-age=0'",
        `'content-type': 'application/json', 'cache-control': 'public, max-age=0', 'x-tv96-benchmark-path': 'edge',
                'x-tv96-benchmark-seed': entry.headers.get('x-tv96-benchmark-seed') ?? '',
                'x-tv96-benchmark-updated-at': entry.headers.get('x-tv96-benchmark-updated-at') ?? ''`);
    worker = replaceOnce(worker, "const response = await coordinator.fetch('https://provider.internal/' + resource);",
        `const probe = request.headers.get('x-tv96-benchmark-probe');
        const headers = /^[0-9a-f]{32}$/.test(probe ?? '') ? { 'x-tv96-benchmark-probe': probe } : {};
        const response = await coordinator.fetch('https://provider.internal/' + resource, { headers });`);
    worker = replaceOnce(worker, 'this.coordinator.get(key)', "this.coordinator.get(key, request.headers.get('x-tv96-benchmark-probe'))");
    worker = replaceOnce(worker, 'const response = publicData(record, completed);',
        `const response = publicData(record, completed);
    response.headers.set('x-tv96-benchmark-path', record.benchmarkPath ?? 'unavailable');
    if (record.benchmarkSeed) response.headers.set('x-tv96-benchmark-seed', record.benchmarkSeed);
    if (record.data.updatedAt) response.headers.set('x-tv96-benchmark-updated-at', String(record.data.updatedAt));`);
    // Leave the edge empty for the next request to prove a coordinator hit.
    worker = replaceOnce(worker, 'if (record.freshUntil > completed) {',
        "if (record.freshUntil > completed && record.benchmarkPath === 'coordinator') {");
    worker = replaceOnce(worker, "'x-tv96-stale-until': String(record.staleUntil),",
        `'x-tv96-stale-until': String(record.staleUntil),
            'x-tv96-benchmark-seed': record.benchmarkSeed ?? '',
            'x-tv96-benchmark-updated-at': String(record.data.updatedAt),`);
    worker = replaceOnce(worker, 'ctx.waitUntil(platform.cache.put(cacheKey.href, cached).catch(() => {}));',
        `const writeStarted = platform.now();
        let storage = 'error';
        try {
            await platform.cache.put(cacheKey.href, cached);
            const readback = await platform.cache.match(cacheKey.href);
            storage = readback?.status === 200 &&
                readback.headers.get('x-tv96-benchmark-seed') === record.benchmarkSeed &&
                readback.headers.get('x-tv96-benchmark-updated-at') === String(record.data.updatedAt) &&
                Number(readback.headers.get('x-tv96-fresh-until')) > platform.now() ? 'stored' : 'miss';
            await readback?.body?.cancel();
        } catch {
            storage = 'error';
        }
        response.headers.set('x-tv96-benchmark-storage', storage);
        response.headers.set('x-tv96-benchmark-write-ms', String(platform.now() - writeStarted));`);
    coordinator = replaceOnce(coordinator, 'get(key) {', 'get(key, probe) {');
    coordinator = replaceOnce(coordinator, 'this.refresh(key, day, current)', 'this.refresh(key, day, current, probe)');
    coordinator = replaceOnce(coordinator, 'async refresh(key, day, current) {', 'async refresh(key, day, current, probe) {');
    coordinator = replaceOnce(coordinator, "this.kv.put(this.snapshotVersion + '/' + key, { day, snapshot });",
        "snapshot.benchmarkSeed = /^[0-9a-f]{32}$/.test(probe ?? '') ? probe : null;\n            this.kv.put(this.snapshotVersion + '/' + key, { day, snapshot });");
    coordinator = replaceOnce(coordinator, 'return current.snapshot;', "return { ...current.snapshot, benchmarkPath: 'coordinator' };");
    coordinator = replaceOnce(coordinator, 'return snapshot;', "return { ...snapshot, benchmarkPath: 'cold' };");
    staging = replaceOnce(staging, "            upstreamHeaders.delete('Authorization');", `            upstreamHeaders.delete('Authorization');
            const path = new URL(request.url).pathname.replace(/\\/$/, '');
            if ((path === '/api/matches' || path === '/api/standings') &&
                (request.headers.get('x-tv96-benchmark-run') !== '${runId}' ||
                    !/^[0-9a-f]{32}$/.test(request.headers.get('x-tv96-benchmark-probe') ?? ''))) {
                return reject(request, 404, 'Benchmark unavailable');
            }
            upstreamHeaders.delete('x-tv96-benchmark-run');`);
    staging = replaceOnce(staging, 'const headers = new Headers(response.headers);',
        `const headers = new Headers(response.headers);
            headers.set('x-tv96-benchmark-id', '${id}');
            const colo = request.cf?.colo;
            if (/^[A-Z]{3}$/.test(colo ?? '')) headers.set('x-tv96-benchmark-colo', colo);
            const probe = request.headers.get('x-tv96-benchmark-probe');
            if (/^[0-9a-f]{32}$/.test(probe ?? '')) headers.set('x-tv96-benchmark-probe', probe);`);
    fs.writeFileSync(path.join(output, 'worker/mock-provider.mjs'),
        replaceOnce(source('phase5c-benchmark-provider.mjs'), '/* fixture-count */ 0', String(benchmarkSize)));
    fs.writeFileSync(path.join(output, 'benchmark.json'), JSON.stringify({ id, runId, fixtureCount: benchmarkSize }));
} else if (variant === 'recovery') {
    staging = replaceOnce(staging, 'const response = await worker.fetch(new Request(request, { headers: upstreamHeaders }), env, ctx);', `const maintenance = /^\\/api\\/(matches|standings)\\/?$/.test(new URL(request.url).pathname);
            const response = maintenance
                ? Response.json({ error: 'Football data is temporarily unavailable' }, { status: 503, headers: { 'retry-after': '300' } })
                : await worker.fetch(new Request(request, { headers: upstreamHeaders }), env, ctx);`);
    worker = replaceOnce(worker, 'fetch: (...args) => fetch(...args)', 'fetch: () => { throw new Error("Staging recovery has no provider transport"); }');
} else {
    // Success and failure variants deliberately reuse isolated mock state to exercise stale data.
    worker = replaceOnce(worker, "getByName(settings.objectName)", "getByName('football-data-phase5c-mock-v1')");
    worker = replaceOnce(worker, "set('tv96-cache-v3'", "set('tv96-phase5c-mock-v1'");
    worker = replaceOnce(worker, 'fetch: (...args) => fetch(...args)', 'fetch: mockProvider');
    worker = `import mockProvider from './mock-provider.mjs';\n` + worker;
    const mock = replaceOnce(source('phase5c-mock-provider.mjs'), "'__SCENARIO__'", JSON.stringify(variant));
    fs.writeFileSync(path.join(output, 'worker/mock-provider.mjs'),
        replaceOnce(mock, '/* mock-cutoff */ 0', String(cutover ? Date.parse(cutover) : 0)));
}
fs.writeFileSync(path.join(output, 'worker/staging.mjs'), staging);
fs.writeFileSync(path.join(output, 'worker/worker.mjs'), worker);
fs.writeFileSync(path.join(output, 'worker/provider-coordinator.mjs'), coordinator);
delete config.$schema;
config.main = './worker/staging.mjs';
config.assets.directory = path.join(__dirname, 'staging-public');
config.workers_dev = hostname === 'preserve-enabled';
if (benchmarkSize || variant === 'recovery') {
    config.observability = { enabled: false, logs: { enabled: false }, traces: { enabled: false }, issues: { enabled: false } };
}
// keep_vars and the required-secret declarations are carried over verbatim.
fs.writeFileSync(path.join(output, 'wrangler.jsonc'), JSON.stringify(config, null, 2));
console.log(path.join(output, 'wrangler.jsonc'));
