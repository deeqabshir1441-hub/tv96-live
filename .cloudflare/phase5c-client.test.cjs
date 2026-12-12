const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { promisify } = require('node:util');
const test = require('node:test');
const { Miniflare, createFetchMock } = require('miniflare');

test('PowerShell 5.1 verifies independent location caches and bounded benchmark failures',
    { timeout: 90000, skip: process.platform !== 'win32' }, async () => {
    const artifacts = [74, 250, 74, 74, 74].map(size => {
        const file = execFileSync(process.execPath, [path.join(__dirname, 'phase5c-prepare.cjs'),
            'benchmark-' + size, 'off'], { encoding: 'utf8' }).trim();
        const root = path.dirname(file);
        const manifest = path.join(root, 'benchmark.json');
        // Miniflare has one cache. Partition only the local copy by simulated colo.
        const worker = path.join(root, 'worker/worker.mjs');
        fs.writeFileSync(worker, fs.readFileSync(worker, 'utf8')
            .replace('const entry = await platform.cache.match', `cacheKey.searchParams.set('local-test-colo', request.cf.colo);
    if (request.cf.testMode === 'evict') await platform.cache.delete(cacheKey.href);
    const entry = await platform.cache.match`)
            .replace('await platform.cache.put(cacheKey.href, cached);', `if (request.cf.testMode === 'error') throw new Error('test-write-error');
            if (request.cf.testMode !== 'miss') await platform.cache.put(cacheKey.href, cached);`));
        return { root, manifest, config: JSON.parse(fs.readFileSync(file)),
            plan: JSON.parse(fs.readFileSync(manifest)) };
    });
    const credentials = 'tv96-staging:' + '0'.repeat(64);
    const authorization = 'Basic ' + Buffer.from(credentials).toString('base64');
    const outbound = createFetchMock();
    outbound.disableNetConnect();
    const storage = path.join(artifacts[0].root, 'sqlite');
    let runtime;
    function startRuntime({ root, config }) {
        runtime = new Miniflare({
            modules: ['worker/staging.mjs', 'worker/worker.mjs', 'worker/provider-coordinator.mjs',
                'worker/mock-provider.mjs', 'api/article-redirect.js',
                ...fs.readdirSync(path.join(root, 'worker/providers')).map(file => 'worker/providers/' + file)]
                .map(file => ({ type: 'ESModule', path: path.join(root, file) })),
            modulesRoot: root, compatibilityDate: config.compatibility_date,
            durableObjects: { PROVIDER_COORDINATOR: { className: 'FootballProvider', useSQLite: true } },
            durableObjectsPersist: storage, fetchMock: outbound,
            bindings: { STAGING_BASIC_VERIFIER: createHash('sha256').update(credentials).digest('hex'),
                FOOTBALL_DATA_TOKEN: 'local-mock-only' },
            assets: { directory: config.assets.directory, binding: 'ASSETS',
                routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
                assetConfig: { html_handling: 'drop-trailing-slash', not_found_handling: '404-page' } }
        });
    }
    const ingress = [];
    let loseResponse = false;
    let lostPath;
    let scenario = 'normal';
    const perRoute = new Map();
    const dispatch = (route, headers, cf = { colo: 'LHR' }) =>
        runtime.dispatchFetch('https://loopback.staging.test' + route, { headers, redirect: 'manual', cf });
    const server = http.createServer(async (req, res) => {
        try {
            const { authorization: received, 'x-tv96-benchmark-probe': probe } = req.headers;
            ingress.push({ probe, authorized: received === authorization });
            assert.equal(req.headers['accept-encoding'], 'identity');
            const index = perRoute.get(req.url) ?? 0;
            perRoute.set(req.url, index + 1);
            const cf = { colo: index % 2 ? 'JNB' : 'LHR' };
            if (scenario === 'write-faults' && req.url === '/api/matches' && index > 0) {
                cf.colo = 'JNB';
                cf.testMode = [null, 'miss', 'error', null, 'evict'][index];
            }
            if (scenario === 'rotation' && req.url === '/api/matches' && index > 0) {
                cf.colo = 'XA' + String.fromCharCode(65 + index);
            }
            const result = await dispatch(req.url, req.headers, cf);
            let bytes = Buffer.from(await result.arrayBuffer());
            if (loseResponse) {
                loseResponse = false;
                lostPath = result.headers.get('x-tv96-benchmark-path');
                return res.destroy();
            }
            const headers = Object.fromEntries(result.headers);
            if (scenario === 'deadline' && req.url === '/api/matches' && index === 0) {
                const data = JSON.parse(bytes);
                data.updatedAt = Date.now() - 46000;
                headers['x-tv96-benchmark-updated-at'] = String(data.updatedAt);
                bytes = Buffer.from(JSON.stringify(data));
            }
            delete headers['transfer-encoding'];
            // Exercise identity responses with either length framing or chunk framing.
            delete headers['content-length'];
            if (req.url === '/icon-192.png') headers['content-length'] = bytes.length;
            res.writeHead(result.status, headers);
            res.end(bytes);
        } catch {
            res.writeHead(500).end();
        }
    });
    startRuntime(artifacts[0]);
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        function quote(file) { return "'" + file.replace(/'/g, "''") + "'"; }
        async function run({ manifest }, instructions) {
            const code = [
                "$ErrorActionPreference='Stop'",
                '$tokens=$null;$syntax=$null',
                '$ast=[System.Management.Automation.Language.Parser]::ParseFile(' +
                    quote(path.join(__dirname, 'phase5c-benchmark.ps1')) + ',[ref]$tokens,[ref]$syntax)',
                "if($syntax.Count){throw 'Benchmark script did not parse'}",
                'Add-Type -Path ' + quote(path.join(__dirname, 'phase5c-single-send.cs')),
                "foreach ($name in @('Invoke-BenchmarkProbe','Invoke-BenchmarkSequence')) {",
                '  $definition=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)',
                '  . ([scriptblock]::Create($definition.Extent.Text))',
                '}',
                '$plan=Get-Content -Raw -LiteralPath ' + quote(manifest) + ' | ConvertFrom-Json',
                "$origin='http://127.0.0.1:" + server.address().port + "'",
                "$basic=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('tv96-staging:' + ('0' * 64)))",
                "$records=New-Object 'System.Collections.Generic.List[object]'",
                instructions,
                'ConvertTo-Json -InputObject $records.ToArray() -Depth 4'
            ].join('\n');
            const { stdout } = await promisify(execFile)('powershell.exe',
                ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { timeout: 25000 });
            return JSON.parse(stdout);
        }
        const [first, second] = artifacts;
        function valid(artifact) {
            return { Authorization: authorization, 'x-tv96-benchmark-run': artifact.plan.runId,
                'x-tv96-benchmark-probe': 'a'.repeat(32) };
        }
        async function direct(route, headers, status) {
            const response = await dispatch(route, headers);
            assert.equal(response.status, status, route);
            await response.arrayBuffer();
            return response.headers;
        }
        const { Authorization, ...withoutAuth } = valid(first);
        await direct('/api/matches', withoutAuth, 401);
        await direct('/api/matches', { Authorization }, 404);
        await direct('/api/matches/', valid(second), 404);
        await direct('/api/standings/?league=PL', { ...valid(first), 'x-tv96-benchmark-run': 'malformed' }, 404);
        await direct('/api/standings?league=PL', { ...valid(first), 'x-tv96-benchmark-probe': 'bad' }, 404);
        for (let i = 0; i < 10; i++) {
            await direct('/api/matches', { ...valid(first), 'x-tv96-benchmark-run': i.toString(16).padStart(32, '0') }, 404);
        }
        await direct('/api/standings/?league=EL', valid(first), 400);
        await direct('/api/nonexistent', valid(first), 404);
        async function sequence(artifact) {
            perRoute.clear();
            const start = ingress.length;
            const results = await run(artifact, 'Invoke-BenchmarkSequence -CohortPauseSeconds 0');
            const requests = ingress.slice(start);
            assert.equal(results.length, 46);
            assert.equal(requests.length, 46);
            assert(requests.every(item => item.authorized));
            assert.equal(new Set(requests.map(item => item.probe)).size, 46);
            assert(results.slice(0, 10).every(item => item.ResponseBytes === 1540419));
            for (const name of ['Fixtures', 'Official', 'Calculated']) {
                const group = results.filter(item => item.Cohort === name);
                assert.deepEqual(group.slice(0, 5).map(item => [item.WorkerLocation, item.Classification]), [
                    ['LHR', 'cold'], ['JNB', 'cross-location-fill'], ['LHR', 'location-fill'],
                    ['JNB', 'verified-edge'], ['LHR', 'verified-edge']
                ]);
                assert.equal(group.filter(item => item.Classification === 'verified-edge').length, 9);
                assert(group.slice(1, 3).every(item => item.StorageVerification === 'stored'));
            }
            return results[10];
        }
        const cold = await sequence(first);
        await runtime.dispose();
        startRuntime(first);
        const restored = await direct('/api/matches/', valid(first), 200);
        assert.equal(restored.get('x-tv96-benchmark-path'), 'coordinator');
        assert.equal(restored.get('x-tv96-benchmark-seed'), cold.ProbeId);
        assert.equal(restored.get('x-tv96-benchmark-updated-at'), cold.SnapshotUpdatedAt);
        await runtime.dispose();
        startRuntime(second);
        await direct('/api/matches', valid(first), 404);
        await sequence(second);

        const faultStart = ingress.length;
        const controls = await run(second, [
            "$correct=$basic;$basic='aW52YWxpZA=='",
            "try {Invoke-BenchmarkProbe Static '/icon-192.png' static} catch {}",
            '$basic=$correct',
            "try {Invoke-BenchmarkProbe Static '/articles/8' static} catch {}"
        ].join('\n'));
        assert.equal(ingress.length, faultStart + 2);
        assert.deepEqual(controls.map(result => result.HttpStatus), [401, 308]);
        loseResponse = true;
        const lost = await run(second, [
            "try {Invoke-BenchmarkProbe Official '/api/standings?league=CL' cold} catch {",
            "    if ($_.Exception.Message -ne 'Benchmark transport failed. No retry was attempted.') { throw }",
            '}'
        ].join('\n'));
        const attempts = ingress.slice(faultStart + 2);
        assert.equal(attempts.length, 1);
        assert.equal(lostPath, 'cold');
        assert.equal(attempts[0].probe, lost[0].ProbeId);
        assert.equal(lost[0].HttpStatus, null);
        const seeded = await direct('/api/standings?league=CL', valid(second), 200);
        assert.equal(seeded.get('x-tv96-benchmark-seed'), lost[0].ProbeId);

        async function scenarioRun(index, mode, expectedError) {
            await runtime.dispose();
            const artifact = artifacts[index];
            startRuntime(artifact);
            scenario = mode;
            perRoute.clear();
            const result = await run(artifact, expectedError ?
                "try { Invoke-BenchmarkSequence -CohortPauseSeconds 0; throw 'Expected scenario to stop.' } catch { if ($_.Exception.Message -ne '" +
                    expectedError + "') { throw } }" : 'Invoke-BenchmarkSequence -CohortPauseSeconds 0');
            return result.filter(item => item.Cohort === 'Fixtures');
        }
        const faults = await scenarioRun(2, 'write-faults');
        assert.deepEqual(faults.slice(1, 6).map(item => [item.StorageVerification, item.Classification]), [
            ['miss', 'cross-location-fill'], ['error', 'cross-location-fill'],
            ['stored', 'cross-location-fill'], ['stored', 'same-location-miss'], [null, 'verified-edge']
        ]);
        const rotated = await scenarioRun(3, 'rotation', 'Insufficient probe budget for three verified edge hits.');
        assert.equal(rotated.length, 10);
        assert(rotated.slice(1).every(item => item.Classification === 'cross-location-fill'));
        const expired = await scenarioRun(4, 'deadline',
            'Benchmark freshness deadline reached before three verified edge hits.');
        assert.equal(expired.length, 1);
        console.log('Both fixture sizes: 46 unique probes each. Location fills, write miss/error, eviction, rotation cap and freshness deadline verified.');
    } finally {
        await new Promise(resolve => server.close(resolve));
        await runtime.dispose();
        for (const artifact of artifacts) fs.rmSync(artifact.root, { recursive: true, force: true });
    }
});
