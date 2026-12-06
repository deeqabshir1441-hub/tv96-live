import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Session } from 'node:inspector/promises';
import { createWorker } from './worker.mjs';
import { createFetchMock } from 'miniflare';
import { makeRuntime, mockProviderBinding, secret } from './local-runtime.mjs';

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
const fixtures = Array.from({ length: 250 }, (_, i) => ({
    id: i, utcDate: today + 'T12:00:00Z', status: 'FINISHED',
    competition: { code: 'PL' }, homeTeam: { id: 1, name: 'Arsenal' }, awayTeam: { id: 2, name: 'Liverpool' },
    score: { fullTime: { home: 2, away: 1 } }
}));
const table = playedGames => ({ standings: [{ type: 'TOTAL', table: Array.from({ length: 20 }, (_, index) => ({
    position: index + 1, team: { id: index + 1, name: 'Team ' + (index + 1) }, playedGames
})) }] });
const season = Array.from({ length: 380 }, (_, i) => ({
    ...fixtures[i % fixtures.length],
    utcDate: new Date(Date.UTC(2026, 7, 1) + i * 43_200_000).toISOString(),
    homeTeam: { id: i % 20 + 1 }, awayTeam: { id: (i + 3) % 20 + 1 }
}));
function upstream(size) {
    const mock = createFetchMock();
    mock.disableNetConnect();
    const football = mock.get('https://api.football-data.org');
    const headers = { 'x-auth-token': secret };
    for (const [route, body] of [
        [/^\/v4\/matches\?/, { matches: fixtures.slice(0, size) }],
        ['/v4/competitions/PL/standings', table(20)],
        ['/v4/competitions/SA/standings', table(0)],
        ['/v4/competitions/SA/matches?status=FINISHED', { matches: season }]
    ]) football.intercept({ path: route, headers }).reply(200, body).persist();
    return mock;
}

// Node's V8 profiler attributes shared application code. The process
// benchmark below independently measures the complete workerd request path.
async function profileHandlers() {
    const responses = [
        [/\/v4\/matches\?/, JSON.stringify({ matches: fixtures })],
        [/\/standings$/, JSON.stringify(table(0))],
        [/\/matches\?status=FINISHED$/, JSON.stringify({ matches: [...season].reverse() })]
    ];
    const platform = {
        now: Date.now,
        cache: { match: async () => undefined, put: async () => {} },
        fetch: async url => {
            const body = responses.find(([pattern]) => pattern.test(String(url)))?.[1];
            assert(body, 'Unexpected profiling upstream request');
            return new Response(body);
        }
    };
    const worker = createWorker(platform);
    const profileSession = new Session();
    profileSession.connect();
    try {
        await profileSession.post('Profiler.enable');
        await profileSession.post('Profiler.setSamplingInterval', { interval: 100 });
        for (const route of ['/api/matches', '/api/standings?league=SA']) {
            const send = async () => {
                const response = await worker.fetch(new Request('https://profile.tv96.test' + route),
                    { FOOTBALL_DATA_TOKEN: secret, PROVIDER_COORDINATOR: mockProviderBinding(platform) }, { waitUntil() {} });
                assert.equal(response.status, 200);
                await response.arrayBuffer();
            };
            for (let i = 0; i < 100; i++) await send();
            const before = process.threadCpuUsage();
            await profileSession.post('Profiler.start');
            for (let i = 0; i < 500; i++) await send();
            const { profile } = await profileSession.post('Profiler.stop');
            const cpu = process.threadCpuUsage(before);
            const nodes = new Map(profile.nodes.map(node => [node.id, node.callFrame]));
            const hits = new Map();
            for (const sample of profile.samples || []) {
                const frame = nodes.get(sample);
                if (!frame || frame.functionName === '(idle)') continue;
                const name = frame.functionName || '(anonymous)';
                const source = frame.url.startsWith('file:') ? frame.url.split('/').at(-1) + ':' + (frame.lineNumber + 1) : frame.url;
                const label = source ? name + ' [' + source + ']' : name;
                hits.set(label, (hits.get(label) || 0) + 1);
            }
            console.log(route + ' - Node/V8 thread CPU (including profiler/adapter): ' +
                ((cpu.user + cpu.system) / 500_000).toFixed(2) + ' ms/request');
            for (const [label, count] of [...hits].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log('  ' + count + ' ' + label);
        }
    } finally { profileSession.disconnect(); }
}
if (process.argv.includes('--profile')) {
    await profileHandlers();
    process.exit(0);
}

const powershell = script => execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim();
const listWindowsWorkers = () => new Set(powershell('(Get-Process -Name workerd -ErrorAction SilentlyContinue).Id').split(/\s+/).filter(Boolean));
let windowsWorkersBefore;
let workerPid;

function cpuMs() {
    if (windowsWorkersBefore) {
        if (!workerPid) {
            const started = [...listWindowsWorkers()].filter(pid => !windowsWorkersBefore.has(pid));
            assert.equal(started.length, 1, 'Run the benchmark with no concurrent workerd startups');
            workerPid = Number(started[0]);
        }
        return Number(powershell(`(Get-Process -Id ${workerPid}).TotalProcessorTime.TotalMilliseconds.ToString([Globalization.CultureInfo]::InvariantCulture)`));
    }
    const children = execFileSync('ps', ['-axo', 'ppid=,pid=,time=,comm='], { encoding: 'utf8' }).trim().split('\n');
    const row = children.map(line => line.trim().split(/\s+/)).find(([parent, , , name]) =>
        Number(parent) === process.pid && /(?:^|\/)workerd$/.test(name));
    assert(row, 'Expected a local workerd child');
    return row[2].split(':').reduce((total, part) => 60 * total + Number(part), 0) * 1000;
}
for (const [label, route, cold, size] of [
        ['fixtures 74, cold edge', '/api/matches', true, 74],
        ['fixtures 250, cold edge', '/api/matches', true, 250],
        ['fixtures 250, warm cache', '/api/matches', false, 250],
        ['official standings 20 teams, cold edge', '/api/standings?league=PL', true],
        ['calculated standings 380 results, cold edge', '/api/standings?league=SA', true]
    ]) {
    windowsWorkersBefore = process.platform === 'win32' ? listWindowsWorkers() : null;
    workerPid = undefined;
    const runtime = makeRuntime(upstream(size));
    try {
        await runtime.ready;
        const send = async index => {
            const host = cold ? `case-${size || 'table'}-${index}.tv96.test` : 'warm.tv96.test';
            const response = await runtime.dispatchFetch('https://' + host + route);
            assert.equal(response.status, 200);
            const body = await response.json();
            if (route === '/api/matches') assert.equal(body.matchesData.maanta.length, size);
            else if (route.includes('SA')) assert.equal(body.standingsSource, 'calculated-from-finished-matches');
            else assert.equal(body.standingsSource, 'official');
        };
        const first = performance.now();
        await send(-26);
        const firstElapsed = performance.now() - first;
        for (let i = 0; i < 25; i++) await send(-i - 1);
        const before = cpuMs();
        const started = performance.now();
        const count = 80;
        for (let i = 0; i < count; i++) await send(i);
        const elapsed = performance.now() - started;
        const used = cpuMs() - before;
        console.log(`${label}: ${firstElapsed.toFixed(2)} ms first response wall time (cold coordinator), ${count} warm-coordinator requests, ${(used / count).toFixed(2)} ms mean workerd process CPU, ${(elapsed / count).toFixed(2)} ms mean local wall time`);
    } finally { await runtime.dispose(); }
}
