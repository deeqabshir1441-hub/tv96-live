// Offline only. The transport receives a fake sender. Never read process credentials.
import prepareDataPage from './sportapi-pages.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { Script } from 'node:vm';
import { transport, FootballProvider, seedVerification } from './sportapi-staging.mjs';
import { SportApiCoordinator } from './sportapi-coordinator.mjs';
import { mockProviderStorage } from './local-runtime.mjs';
import production from './production-maintenance.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const config = JSON.parse(read('wrangler.sportapi-staging.jsonc').replace(/^\s*\/\/.*$/gm, ''));
const stamp = Date.parse('2026-12-14T15:00:00Z');
const fake = 'synthetic-only-test-value';
function coordinator(respond, now = stamp) {
    return new SportApiCoordinator(mockProviderStorage(), { now: () => now, objectName: 'sportapi:default', respond });
}

test('server-side allowlist, single manual redirect, no browser header forwarding or secret diagnostics', async () => {
    let sent = 0;
    const request = transport(fake, async (url, init) => {
        sent++;
        assert.equal(url, 'https://sportapi.ai/api/standings/24');
        assert.equal(init.redirect, 'manual');
        assert.equal(init.headers.get('X-Api-Key') === fake, true);
        assert.equal(init.headers.get('If-None-Match'), '"v1"');
        assert(!init.headers.has('Cookie') && !init.headers.has('Authorization'));
        return new Response(null, { status: 302, headers: { Location: 'https://invalid.example/' } });
    });
    const init = { headers: { Cookie: 'private', Authorization: 'private', 'If-None-Match': '"v1"' } };
    for (const path of ['/standings/99','/standings/24?test','//other.invalid','/leagues','/fixtures/date/../etc'])
        await assert.rejects(request(path, init));
    assert.equal((await request('/standings/24', init)).status, 302);
    assert.equal(sent, 1);
    const fails = transport(fake, async () => { throw Error(fake); });
    await assert.rejects(fails('/fixtures/date/2026-12-13', init), e => !e.message.includes(fake));
});

test('verification floor, header reconciliation, late counter responses and UTC rollover', async () => {
    const lab = coordinator(async () => new Response(null, { status: 500 }));
    seedVerification(lab);
    const used = type => lab.kv.get(lab.quotaPrefix + type + '-attempts')?.count ?? 0;
    assert.equal(used('daily'), 9);
    assert.equal(used('monthly'), 9);
    await lab.get('PL');
    assert.equal(used('monthly'), 10);
    lab.reconcile(new Headers({ 'X-RateLimit-Remaining':'801', 'X-RateLimit-Month-Remaining':'1002' }));
    lab.reconcile(new Headers({ 'X-RateLimit-Remaining':'900', 'X-RateLimit-Month-Remaining':'6500' }));
    assert.equal(used('daily'), 199);
    assert.equal(used('monthly'), 5998);
    assert.equal(lab.reserve({}), null);
    assert.equal(lab.reserve({}).status, 429);
    lab.now = () => Date.parse('2026-12-15T00:01Z');
    assert.equal(lab.reserve({}), null);
    assert.equal(lab.reserve({}).retryAt, Date.parse('2027-01-01T00:00Z'));
    lab.now = () => Date.parse('2027-01-01T00:01Z');
    assert.equal(lab.reserve({}), null);
    seedVerification(lab);
    assert.equal(used('daily'), 1);
    assert.equal(used('monthly'), 1);
});

test('staging is fail-closed and production maintenance ignores live staging flags', async () => {
    assert.equal(config.name,'tv96-live-staging');
    assert.equal(config.vars.FOOTBALL_PROVIDER_MODE,'live');
    assert(!config.routes && !config.route && config.workers_dev && !config.preview_urls);
    assert(!Object.hasOwn(config.vars, 'SPORTAPI_KEY'));
    const live = { ...config.vars, FOOTBALL_PROVIDER_MODE:'live', SPORTAPI_KEY:fake };
    const ctx = { id:{ name:'sportapi:default' }, storage:mockProviderStorage() };
    for (const env of [config.vars, {...live,SPORTAPI_KEY:''}, {...live,SPORTAPI_QUOTA_OWNER:'production'}]) {
        const obj = new FootballProvider(ctx,env);
        assert.equal((await obj.fetch(new Request('https://local.invalid/PL'))).status,503);
    }
    assert(!new FootballProvider({ ...ctx,id:{name:'other'} },live).coordinator);
    assert.equal((await production.fetch(new Request('https://local.invalid/api/matches'),live,{})).status,503);
});

test('isolated rendered data pages and scripts contain no legacy attribution or remote media', () => {
    const asset = file => read(config.assets.directory + '/' + file);
    for (const file of ['index.html','matches.html','standings.html','matches-data.js']) {
        const source = asset(file);
        assert.doesNotMatch(prepareDataPage.withoutProfiles(source),/football-data\.org|sportapi\.ai|sportapi_key|X-Api-Key|api-sports\.io|youtube\.com|tiktok\.com|facebook\.com|free-highlights|watch-live|streams\.js|<iframe|<video|\.m3u8|news-data\.js|data-live-football|adsbygoogle/i);
        if (file.endsWith('.js')) { new Script(source); continue; }
        for (const m of source.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(m[1]);
        assert.match(source,/football-fallback\.svg/);
        assert.match(source,file === 'standings.html' ? /api\/standings/ : /matches-data\.js/);
    }
});

test('authenticated staging Worker through SQLite DO, synthetic outbound service only', async () => {
    const credential = 'tv96-staging:' + '0'.repeat(64);
    const headers = { authorization: 'Basic ' + Buffer.from(credential).toString('base64') };
    const root = resolve(import.meta.dirname, '..');
    const modules = ['sportapi-transport.mjs','sportapi-staging.mjs','staging.mjs','worker.mjs','sportapi-coordinator.mjs','sportapi-phase77.mjs',
        'provider-coordinator.mjs','../api/article-redirect.js',
        ...readdirSync(resolve(import.meta.dirname,'providers')).map(n => 'providers/' + n)];
    let calls = 0;
    const mf = new Miniflare({
        modulesRoot: root, modules: modules.map(name=>({type:'ESModule',path:resolve(import.meta.dirname,name)})),
        compatibilityDate:config.compatibility_date, host:'127.0.0.1',
        bindings:{...config.vars, FOOTBALL_PROVIDER_MODE:'live', SPORTAPI_KEY:fake,
            STAGING_BASIC_VERIFIER:createHash('sha256').update(credential).digest('hex')},
        durableObjects:{PROVIDER_COORDINATOR:{className:'FootballProvider',useSQLite:true}},
        outboundService: async request => {
            calls++;
            const url = new URL(request.url);
            if (url.origin !== 'https://sportapi.ai' || !url.pathname.startsWith('/api/fixtures/date/') ||
                request.headers.get('X-Api-Key') !== fake || request.headers.has('authorization'))
                return new Response(null,{status:403});
            const dayUsed = new Date().toISOString().startsWith('2026-12-14') ? 9 : 0;
            const monthUsed = new Date().toISOString().startsWith('2026-12') ? 9 : 0;
            return Response.json({success:true,date:url.pathname.split('/').at(-1),data:[]},
                {headers:{'X-RateLimit-Limit':'1000','X-RateLimit-Month-Limit':'7000',
                    'X-RateLimit-Remaining':String(1000-dayUsed-calls),'X-RateLimit-Month-Remaining':String(7000-monthUsed-calls)}});
        }
    });
    try {
        const url='https://stage.invalid/api/matches';
        assert.equal((await mf.dispatchFetch(url)).status,401);
        assert.equal(calls,0);
        for (let i=0;i<2;i++) {
            const response=await mf.dispatchFetch(url,{headers});
            assert.equal(response.status,200);
            assert.match(response.headers.get('x-robots-tag'),/noindex/);
            const text=await response.text();
            assert(!text.includes(fake));
            assert.equal(JSON.parse(text).provider,'sportapi');
        }
        assert.equal(calls,4);
    } finally {await mf.dispose();}
});
