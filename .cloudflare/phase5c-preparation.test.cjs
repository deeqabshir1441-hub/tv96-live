const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { Miniflare, createFetchMock } = require('miniflare');

test('timed mock changes scenario without a route and only changes hostname by explicit selection', async t => {
    const cutoff = Date.now() + 120_000;
    const file = execFileSync(process.execPath, [path.join(__dirname, 'phase5c-prepare.cjs'),
        'mock-cycle', 'preserve-enabled', new Date(cutoff).toISOString()], { encoding: 'utf8' }).trim();
    const root = path.dirname(file);
    try {
        const config = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.equal(config.workers_dev, true);
        assert.equal(config.preview_urls, false);
        assert(!config.route && !config.routes);
        const { default: mock } = await import(pathToFileURL(path.join(root, 'worker/mock-provider.mjs')).href);
        const now = t.mock.method(Date, 'now', () => cutoff - 1);
        const endpoint = 'https://api.football-data.org/v4/matches';
        assert.equal((await mock(endpoint)).status, 200);
        now.mock.mockImplementation(() => cutoff);
        assert.equal((await mock(endpoint)).headers.get('retry-after'), '90');
        assert.throws(() => mock('https://example.invalid/'), /Unexpected provider origin/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('staging benchmarks, recovery, and mocked cooldowns', { timeout: 60000 }, async () => {
    const password = '0'.repeat(64);
    const credential = `tv96-staging:${password}`;
    const headers = { Authorization: 'Basic ' + Buffer.from(credential).toString('base64') };
    const bindings = {
        STAGING_BASIC_VERIFIER: createHash('sha256').update(credential).digest('hex'),
        FOOTBALL_DATA_TOKEN: 'local-mock-only'
    };
    const artifacts = [];
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'tv96-phase5c-storage-'));
    let runtime;
    async function start(variant, database = storage, prepare) {
        if (runtime) await runtime.dispose();
        runtime = undefined;
        const configFile = execFileSync(process.execPath, [path.join(__dirname, 'phase5c-prepare.cjs'), variant, 'off'], { encoding: 'utf8' }).trim();
        const root = path.dirname(configFile);
        artifacts.push(root);
        if (prepare) prepare(root);
        const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        assert.equal(config.workers_dev, false);
        assert.equal(config.preview_urls, false);
        assert.equal(config.keep_vars, true);
        assert.deepEqual(config.secrets.required, ['FOOTBALL_DATA_TOKEN', 'STAGING_BASIC_VERIFIER']);
        const outbound = createFetchMock();
        outbound.disableNetConnect();
        const files = ['worker/staging.mjs', 'worker/worker.mjs', 'worker/provider-coordinator.mjs',
            'api/article-redirect.js',
                ...fs.readdirSync(path.join(root, 'worker/providers')).map(file => 'worker/providers/' + file)];
        if (variant.startsWith('mock-') || variant.startsWith('benchmark-')) files.push('worker/mock-provider.mjs');
        runtime = new Miniflare({
            modules: files.map(file => ({ type: 'ESModule', path: path.join(root, file) })),
            modulesRoot: root, compatibilityDate: config.compatibility_date,
            durableObjects: { PROVIDER_COORDINATOR: { className: 'FootballProvider', useSQLite: true } },
            durableObjectsPersist: database, fetchMock: outbound, bindings,
            assets: { directory: config.assets.directory, binding: 'ASSETS',
                routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
                assetConfig: { html_handling: 'drop-trailing-slash', not_found_handling: '404-page' } }
        });
        return { config, root };
    }
    const get = (route, options = {}) => runtime.dispatchFetch('https://staging.test' + route,
        { headers, redirect: 'manual', ...options });
    try {
        await start('mock-success');
        const fixtures = await (await get('/api/matches')).json();
        assert.equal(fixtures.matchesData.maanta[0].home, 'Mock Home');
        for (const league of ['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL']) {
            const response = await get('/api/standings?league=' + league);
            assert.equal(response.status, 200, league);
            const data = await response.json();
            assert.equal(data.competition.name, 'Mock ' + league);
            if (league === 'CL') assert.equal(data.standingsSource, 'calculated-from-finished-matches');
        }
        await start('recovery');
        for (const route of ['/', '/icon-192.png', '/api/matches', '/api/standings', '/watch-live']) {
            assert.equal((await get(route, { headers: {} })).status, 401, route);
        }
        const maintenance = await get('/api/matches');
        assert.equal(maintenance.status, 503);
        assert.equal(maintenance.headers.get('retry-after'), '300');
        assert.equal(maintenance.headers.get('cache-control'), 'private, no-store');
        assert.match(maintenance.headers.get('x-robots-tag'), /noindex/);
        assert.match(maintenance.headers.get('content-security-policy'), /connect-src 'self'/);
        assert.equal(await (await get('/api/matches', { method: 'HEAD' })).text(), '');
        assert.equal((await get('/icon-192.png')).status, 200);
        assert.equal((await get('/watch-live')).status, 404);
        assert.equal((await get('/articles/8')).status, 308);
        await start('mock-success');
        assert.equal((await (await get('/api/matches')).json()).updatedAt, fixtures.updatedAt);
        // Exercise both header formats with clean quota state and all outbound networking disabled.
        for (const variant of ['mock-rate', 'mock-date']) {
            await start(variant, path.join(storage, variant));
            const response = await get('/api/matches');
            assert.equal(response.status, 429);
            assert(Number(response.headers.get('retry-after')) >= 85);
            assert.equal((await get('/api/standings?league=CL')).status, 429);
        }
        for (const size of [74, 250]) {
            const { config, root } = await start('benchmark-' + size);
            const manifest = JSON.parse(fs.readFileSync(path.join(root, 'benchmark.json')));
            assert.equal(manifest.fixtureCount, size);
            assert.equal(config.observability.enabled, false);
            assert.deepEqual(config.migrations, [{ tag: 'provider-v1', new_sqlite_classes: ['FootballProvider'] }]);
            assert.equal((await get('/api/matches', { headers: {} })).status, 401);
            const benchmarkHeaders = { ...headers, 'x-tv96-benchmark-run': manifest.runId,
                'x-tv96-benchmark-probe': 'a'.repeat(32) };
            const asset = await get('/icon-192.png');
            assert.equal(asset.status, 200);
            assert.equal(asset.headers.get('x-tv96-benchmark-id'), manifest.id);
            await asset.arrayBuffer();
            for (const [route, source] of [['/api/matches'], ['/api/standings?league=PL', 'official'],
                ['/api/standings?league=SA', 'calculated-from-finished-matches']]) {
                let seed;
                for (const expected of ['cold', 'coordinator', 'edge']) {
                    const response = await get(route, { headers: benchmarkHeaders });
                    assert.equal(response.status, 200, route);
                    assert.equal(response.headers.get('x-tv96-benchmark-path'), expected, route);
                    assert.equal(response.headers.get('x-tv96-benchmark-id'), manifest.id);
                    assert.equal(response.headers.get('cache-control'), 'private, no-store');
                    const data = await response.json();
                    seed ??= data.updatedAt;
                    assert.equal(data.updatedAt, seed);
                    if (source) {
                        assert.equal(data.standings.length, 20);
                        assert.equal(data.standingsSource, source);
                        if (source.startsWith('calculated')) assert(data.standings.every(team => team.played === 38));
                    } else {
                        assert.equal(Object.values(data.matchesData).flat().length, size);
                        assert(Object.values(data.matchesData).every(group => group.length > 0));
                    }
                }
            }
        }
        // Add one fallback to the synthetic workload to reach nine attempts before the window expires.
        const { root } = await start('benchmark-74', storage, directory => {
            const file = path.join(directory, 'worker/mock-provider.mjs');
            const source = fs.readFileSync(file, 'utf8').replace("url.pathname === '/v4/competitions/SA/matches'",
                "/^\\/v4\\/competitions\\/(SA|PL)\\/matches$/.test(url.pathname)")
                .replace("league === 'SA' ? 0", "['SA', 'PL'].includes(league) ? 0");
            fs.writeFileSync(file, source);
        });
        const manifest = JSON.parse(fs.readFileSync(path.join(root, 'benchmark.json')));
        const quotaHeaders = { ...headers, 'x-tv96-benchmark-run': manifest.runId, 'x-tv96-benchmark-probe': 'b'.repeat(32) };
        const unsupported = await get('/api/standings/?league=EL', { headers: quotaHeaders });
        assert.equal(unsupported.status, 400);
        await unsupported.arrayBuffer();
        for (const route of ['/api/matches', ...['PL', 'SA', 'PD', 'BL1', 'FL1'].map(code => '/api/standings?league=' + code)]) {
            const response = await get(route, { headers: quotaHeaders });
            assert.equal(response.status, 200);
            await response.arrayBuffer();
        }
        const limited = await get('/api/standings?league=CL', { headers: quotaHeaders });
        assert.equal(limited.status, 429);
        assert(Number(limited.headers.get('retry-after')) > 0);
        await limited.arrayBuffer();
    } finally {
        if (runtime) await runtime.dispose();
        for (const directory of [...artifacts, storage]) fs.rmSync(directory, { recursive: true, force: true });
    }
});
