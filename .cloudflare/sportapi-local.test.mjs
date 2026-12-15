import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { SportApiLab, createSportApiLab } from './sportapi-local.mjs';
import { calendar, europeDate, leagues, normalizeTable, featuredTeams, teamFilter } from './providers/sportapi.mjs';
import { fixtureDay } from './provider-coordinator.mjs';
import production, { FootballProvider } from './production-maintenance.mjs';
import { providerSettings } from './providers/settings.mjs';

const minute = 60000, day = 86400000;
const start = Date.parse('2026-12-14T12:00:00Z');
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
function storage(t, file = ':memory:') {
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
    const get = db.prepare('SELECT v FROM kv WHERE k=?');
    const put = db.prepare('INSERT OR REPLACE INTO kv VALUES(?, ?)');
    const del = db.prepare('DELETE FROM kv WHERE k=?');
    t.after(() => { if (db.isOpen) db.close(); });
    return {
        db, kv: {
            get(k) { const row = get.get(k); return row && JSON.parse(row.v); },
            put(k, v) { put.run(k, JSON.stringify(v)); },
            delete(k) { del.run(k); }
        },
        transactionSync(fn) {
            db.exec('BEGIN IMMEDIATE');
            try { const r = fn(); db.exec('COMMIT'); return r; }
            catch (e) { db.exec('ROLLBACK'); throw e; }
        },
        async sync() {}
    };
}
function fixture(id, extra = {}) {
    return { id, league_id: 24, home_id: 710, away_id: 711, home_team: 'Home', away_team: 'Away',
        kickoff_utc: '2026-12-14T05:00:00Z', home_score: null, away_score: 0,
        home_logo: 'https://invalid.example/crest', status: 'Scheduled', ...extra };
}
function table(id = 24) {
    return { success: true, season: '2026/27', format: id === 18 ? 'cup' : 'league',
        league: { id, name: 'Test league' }, groups: [], stage: null,
        data: Array.from({ length: id === 18 ? 36 : [2, 9].includes(id) ? 18 : 20 }, (_, i) => ({
            position: i + 1, team: { id: 801 + i, name: 'Club ' + i, logo: 'remote' }, played: 2,
            won: 0, draw: 1, lost: 1, goals_for: 0, goals_against: 1, goal_difference: -1, points: -2,
            form: [{ result: 'L' }, { result: 'D' }]
        })) };
}
function json(body) { return Response.json(body, { headers: { ETag: '"test"' } }); }
function dates(entries, path) {
    const date = path.split('/').at(-1);
    return json({ success: true, date, data: entries.filter(f => europeDate(Date.parse(f.kickoff_utc)) === date) });
}
function harness(t, entries = [], syntheticIds) {
    const calls = [];
    const state = { now: start, reply: path => path.startsWith('/standings/') ?
        json(table(Number(path.split('/').at(-1)))) : dates(entries, path) };
    const store = storage(t);
    const options = { syntheticIds, now: () => state.now, respond(path, init) {
        assert(!Object.keys(init.headers).some(k => /key|auth/i.test(k)));
        calls.push({ path, init });
        return state.reply(path, init);
    } };
    const { lab, fetch } = createSportApiLab(store, options);
    return { state, store, options, lab, calls, request: path => fetch(new Request('https://local.invalid/api/' + path)) };
}

test('Worker contract, provider statuses, null vs zero, local images and deduplication', async t => {
    const statuses = ['Scheduled', 'LIVE', 'FT', 'AET', 'PENS', 'Suspended', 'Postponed', 'Cancelled', 'Unexpected'];
    const entries = statuses.map((status, i) => fixture(i + 1, { status }));
    entries.push(fixture(1), fixture(10, { league_id: 18 }), fixture(11, { league_id: 999 }));
    const h = harness(t, entries);
    const res = await h.request('matches');
    assert.equal(res.status, 200);
    const payload = await res.json();
    const list = payload.matchesData.maanta;
    assert.deepEqual(list.map(x => x.status), ['Upcoming','Live','Finished','Finished','Finished','Suspended','Postponed','Cancelled','Unknown','Upcoming']);
    assert.equal(list[0].id, 'sportapi-1');
    assert.equal(list[0].homeScore, null);
    assert.equal(list[0].awayScore, 0);
    assert.equal(list[0].displayTime, '08:00');
    assert.equal(list[0].homeLogo, '/football-fallback.svg');
    assert(!JSON.stringify(payload).includes('https:'));
    assert.deepEqual(payload.availableCompetitions, ['PL','CL']);
    assert.deepEqual(payload.unavailableCompetitions, []);
    assert.equal((await h.request('standings?league=WC')).status, 400);
});
test('featured-team filtering: verified 2026/27 IDs on either side, scoped by league', async t => {
    const entries = [];
    const accepted = [];
    assert.deepEqual(teamFilter().pending, []);
    for (const [league_id, ids] of [[1,[114,120,5]], [3,[26,135,23,130,133]], [2,[16,12]], [9,[196]]]) {
        for (const id of ids) {
            for (const side of ['home_id','away_id']) {
                const n = entries.length + 1;
                entries.push(fixture(n, { league_id, [side]: id }));
                accepted.push('sportapi-' + n);
            }
            entries.push(fixture(entries.length + 1, { league_id: league_id === 1 ? 3 : 1, home_id: id }));
        }
    }
    entries.push(fixture(100, { league_id: 9, home_id: 297, home_team: 'PSG' }),
        fixture(101, { league_id: 999, away_id: 196 }));
    const result = await harness(t, entries).lab.get('matches');
    assert.deepEqual(result.data.matchesData.maanta.map(m => m.id), accepted);
    assert.deepEqual(result.data.unavailableCompetitions, []);
});
test('featured-team filtering: synthetic overrides, wrong league, name spoofing and unresolved IDs', async t => {
    const ids = {}, entries = [];
    assert.equal(teamFilter({}).pending.length, 11);
    let id = 90000;
    for (const [code, names] of Object.entries(featuredTeams)) {
        for (const name of names) {
            ids[code + ':' + name] = ++id;
            for (const side of ['home_id','away_id']) entries.push(fixture(entries.length + 1, { league_id: leagues[code], [side]: id }));
            entries.push(fixture(entries.length + 1, { league_id: leagues[code], home_team: name }));
        }
    }
    entries.push(fixture(99, { league_id: 3, home_id: ids['PD:Barcelona'] }));
    assert.equal((await harness(t, entries, {}).lab.get('matches')).data.matchesData.maanta.length, 0);
    const list = (await harness(t, entries, ids).lab.get('matches')).data.matchesData.maanta;
    assert.equal(list.length, 22);
    assert.throws(() => teamFilter({ 'PD:Extra': 5 }));
    assert.throws(() => teamFilter({ 'PD:Barcelona': 0 }));
    assert.throws(() => teamFilter({ 'PD:Barcelona': 1, 'SA:Inter': 1 }));
});
test('six full tables, signed totals, form, season labels and strict table validation', async t => {
    assert.deepEqual(leagues, { PL:24, PD:1, SA:3, BL1:2, FL1:9, CL:18 });
    const h = harness(t);
    for (const [code, id] of Object.entries(leagues)) {
        const payload = await (await h.request('standings?league=' + code)).json();
        assert.equal(h.calls.at(-1).path, '/standings/' + id);
        assert.deepEqual(payload.season, { label:'2026/27' });
        assert.equal(payload.standings.length, table(id).data.length);
        assert.deepEqual(payload.standings[0], { name:'Club 0', logo:'/football-fallback.svg', position:1,
            played:2, win:0, draw:1, lose:1, goalsFor:0, goalsAgainst:1, goalDifference:-1, points:-2, form:'LD' });
    }
    for (const patch of [{ season:'2025/26' },{ groups:[{}] },{ league:{id:2} },{ data:[] },{ success:false }])
        assert.throws(() => normalizeTable({ ...table(), ...patch }, 'PL'));
    const broken = table();
    broken.data[1].position = 1;
    assert.throws(() => normalizeTable(broken, 'PL'));
});
test('CET/CEST, spring/fall transitions, Nairobi midnight and consecutive European date keys', async t => {
    for (const [time, expected] of [
        ['2026-03-28T22:30Z','2026-03-28'], ['2026-03-29T22:30Z','2026-03-30'],
        ['2026-10-24T22:30Z','2026-10-25'], ['2026-10-25T22:30Z','2026-10-25']
    ]) assert.equal(europeDate(Date.parse(time)), expected);
    assert.deepEqual(calendar({yesterday:'2026-03-28', tomorrow:'2026-03-30'}),
        ['2026-03-27','2026-03-28','2026-03-29','2026-03-30']);
    assert.equal(fixtureDay(Date.parse('2026-12-31T21:00Z')), '2027-01-01');
    const h = harness(t, ['20:59','21:00','22:59','23:00'].map((time,i) =>
        fixture(i+1,{kickoff_utc:'2026-12-13T'+time+':00Z'})));
    const data = (await h.lab.get('matches')).data.matchesData;
    assert.deepEqual(data.shalay.map(x=>x.displayTime), ['23:59']);
    assert.deepEqual(data.maanta.map(x=>x.displayTime), ['00:00','01:59','02:00']);
    h.state.now = Date.parse('2026-12-14T20:59:59Z');
    h.state.reply = path => { h.state.now += 2000; return dates([],path); };
    assert.equal((await h.lab.get('matches')).status, 503);
    assert.equal((await h.lab.get('matches')).data.dates.maanta,'2026-12-15');
});
test('concurrent reads coalesce per date and table, independent refresh, 304 and persisted cache', async t => {
    const h = harness(t, [fixture(1,{status:'LIVE'})]);
    const all = await Promise.all(Array.from({length:12},()=>h.lab.get('matches')));
    assert(all.every(x=>x.status===200));
    assert.equal(h.calls.length,4);
    await Promise.all([h.lab.get('PL'),h.lab.get('PL')]);
    assert.equal(h.calls.length,5);
    h.state.now += 6*minute;
    h.state.reply = () => new Response(null,{status:304});
    const data = (await new SportApiLab(h.store,h.options).get('matches')).data;
    assert.equal(h.calls.length,6);
    assert.equal(h.calls.at(-1).path,'/fixtures/date/2026-12-14');
    assert.equal(h.calls.at(-1).init.headers['If-None-Match'],'"test"');
    assert.equal(data.matchesData.maanta[0].status,'Live');
    assert.equal(h.store.kv.get(h.lab.quotaPrefix+'daily-attempts').count,6);
    assert.equal((await h.lab.get('CL')).status,502);
});
test('SQLite restart, failures consume rolling, daily and monthly budgets across UTC boundaries', async t => {
    const dir = mkdtempSync(join(tmpdir(),'tv96-synthetic-'));

    const file = join(dir,'quota.sqlite');
    let now = Date.parse('2026-12-01T00:00Z'), calls = 0;
    const options = {now:()=>now,respond:()=>{ calls++; throw Error('synthetic failure'); }};
    let db = storage(t,file);
    let lab = new SportApiLab(db,options);
    const attempt = () => lab.attempt('/test',{signal:new AbortController().signal});
    const denied = async reset => assert.rejects(attempt(),e=>e.status===429 && e.retryAt===reset);
    for (let i=0;i<8;i++) await assert.rejects(attempt(),/synthetic failure/);
    db.db.close();
    db = storage(t,file);
    lab = new SportApiLab(db,options);
    await denied(now+minute);
    now+=minute;
    await assert.rejects(attempt(),/synthetic failure/);
    const prefix=lab.quotaPrefix;
    assert.equal(db.kv.get(prefix+'monthly-attempts').count,9);
    db.kv.put(prefix+'daily-attempts',{day:Math.floor(now/day),count:199});
    db.kv.put(prefix+'monthly-attempts',{month:'2026-12',count:5998});
    await assert.rejects(attempt(),/synthetic failure/);
    await denied(Date.parse('2026-12-02T00:00Z'));
    now=Date.parse('2026-12-02T00:00Z');
    await assert.rejects(attempt(),/synthetic failure/);
    db.db.close();
    lab = new SportApiLab(storage(t,file),options);
    await denied(Date.parse('2027-01-01T00:00Z'));
    assert.equal(calls,11);
    now=Date.parse('2027-01-01T00:00Z');
    await assert.rejects(attempt(),/synthetic failure/);
    assert.equal(calls,12);
    lab.storage.db.close();
    rmSync(dir,{recursive:true,force:true});
});
for (const code of [401,403,429]) test('persistent account cooldown for HTTP '+code, async t=>{
    const h=harness(t);
    h.state.reply=()=>Response.json({scope:'month'},{status:code,headers:{'retry-after':'320'}});
    const r=await h.lab.get('PL');
    assert.equal(r.status,code===429?429:503);
    assert.equal(r.retryAt,code===429?Date.parse('2027-01-01T00:00Z'):start+320000);
    const next = new SportApiLab(h.store,h.options);
    assert.equal((await next.get('matches')).status,r.status);
    assert.equal(h.calls.length,1);
});
test('5xx stale limit, cooldown, timestamps, no cache poisoning', async t=>{
    const h=harness(t,[fixture(1,{status:'LIVE'})]);
    await h.lab.get('matches');
    h.state.now+=6*minute;
    h.state.reply=()=>new Response('',{status:503});
    const r=await h.lab.get('matches');
    assert.equal(r.data.stale,true);
    assert.equal(r.data.updatedAt,start);
    assert.equal(r.staleUntil,start+15*minute);
    await h.lab.get('matches');
    assert.equal(h.calls.length,5);
    h.state.now=start+15*minute;
    assert.equal((await h.lab.get('matches')).status,502);
    assert.equal(h.calls.length,6);
});
test('malformed, too large, truncated and invalid JSON cannot become fresh snapshots', async t=>{
    for(const response of [new Response('{'),new Response('x'.repeat(131073)),new Response('{}',{headers:{'content-length':'7'}}),json({success:false}),json({success:true,data:[]})]){
        const h=harness(t);
        h.state.reply=()=>response;
        assert.equal((await h.lab.get('PL')).status,502);
        assert.equal((await h.lab.get('PL')).status,502);
        assert.equal(h.calls.length,1);
    }
});
test('legacy provider isolation and production maintenance without outbound access', async t=>{
    const h=harness(t);
    h.store.kv.put('daily-attempts',{day:Math.floor(start/day),count:200});
    assert.equal((await h.lab.get('PL')).status,200);
    assert.equal(h.store.kv.get('daily-attempts').count,200);
    assert.equal(providerSettings({FOOTBALL_PROVIDER:'sportapi',FOOTBALL_PROVIDER_MODE:'live'}),null);
    const env={FOOTBALL_PROVIDER_MODE:'live',FOOTBALL_PROVIDER:'sportapi'};
    for(const path of ['matches','standings?league=PL'])
        assert.equal((await production.fetch(new Request('https://local.invalid/api/'+path),env,{})).status,503);
    const obj=new FootballProvider({},env);
    assert.equal((await obj.fetch(new Request('https://provider.internal/matches'))).status,503);
});
test('dormant UI scripts parse and have no external football image fallback or time-derived status',()=>{
    for(const file of ['../index.html','../matches.html','../standings.html','../matches-data.js']){
        const s=read(file);
        const scripts=file.endsWith('.js')?[s]:[...s.matchAll(/<template data-live-football>([\s\S]*?)<\/template>/g)]
            .flatMap(m=>[...m[1].matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]));
        assert(scripts.length);
        for(const code of scripts){
            new vm.Script(code);
            assert.doesNotMatch(code,/api-sports\.io|flagcdn\.com|applyKickoffStatus|totalMinutes >= 135/);
        }
    }
});
test('standings template renders the season label, EAT timestamp, local art and expiry',async t=>{
    const payload=(await harness(t).lab.get('PL')).data;
    const elements=new Map();
    const document={
        addEventListener(){},
        getElementById(id){
            if(!elements.has(id)) elements.set(id,{style:{},setAttribute(){},addEventListener(){}});
            return elements.get(id);
        }
    };
    const timers=[];
    const context=vm.createContext({document,window:{location:{search:''}},URLSearchParams,
        fetch:async()=>Response.json(payload),AbortSignal,console,setTimeout(fn){timers.push(fn);},clearTimeout(){}});
    const code=[...read('../standings.html').matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .find(m=>m[1].includes('function formatSeason'))[1];
    vm.runInContext(code,context);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(elements.get('seasonName').textContent,'2026/27');
    assert.match(elements.get('standings-update-status').textContent,/15:00 EAT.*delayed/);
    assert.match(elements.get('standingsSourceExplanation').textContent,/Synthetic SportAPI/);
    assert.match(elements.get('standingsBody').innerHTML,/football-fallback\.svg/);
    timers[0]();
    assert.match(elements.get('standings-update-status').textContent,/expired/);
});
test('fixture body limits, invalid calendar data and unsupported status never create fabricated scores',async t=>{
    for(const body of [
        {date:'2026-12-12',data:[fixture(1)]},
        {date:'2026-12-12',data:Array(513).fill({league_id:100})},
        {date:'2026-12-12',data:[fixture(1,{kickoff_utc:'not UTC'})]},
        {date:'2026-12-11',data:[]},
        {date:'2026-12-12',data:[],padding:'x'.repeat(524288)}
    ]){
        const h=harness(t);
        h.state.reply=()=>json({success:true,...body});
        assert.equal((await h.lab.get('matches')).status,502);
        assert.equal(h.calls.length,1);
    }
});
test('daily 429 respects the later Retry-After boundary and protects other resources',async t=>{
    const h=harness(t);
    h.state.reply=()=>Response.json({scope:'day'},{status:429,headers:{'Retry-After':'50000'}});
    const result=await h.lab.get('matches');
    assert.equal(result.retryAt,start+50000000);
    assert.equal((await h.lab.get('PL')).retryAt,result.retryAt);
    assert.equal(h.calls.length,1);
});
test('standings expire after 12h, matching 304 refreshes verification time and only that table', async t => {
    const h = harness(t);
    await h.lab.get('PL');
    h.state.now += 360 * minute;
    h.state.reply = () => new Response(null, { status:304, headers:{ETag:'"test"'} });
    const verified = await h.lab.get('PL');
    assert.equal(verified.data.updatedAt, h.state.now);
    assert.equal(verified.data.stale, false);
    h.state.now += 360 * minute;
    h.state.reply = () => new Response(null,{status:304,headers:{ETag:'"other"'}});
    const stale = await h.lab.get('PL');
    assert.equal(stale.data.stale,true);
    assert.equal(stale.data.updatedAt,verified.data.updatedAt);
    h.state.now += 360 * minute;
    assert.equal((await h.lab.get('PL')).status,502);
});
test('old date keys pruned on rollover, spillover live game moved to today and then back after FT',async t => {
    const f=fixture(8,{status:'LIVE',kickoff_utc:'2026-12-14T20:30:00Z'});
    const h=harness(t,[f]);
    h.state.now=Date.parse('2026-12-14T20:59:00Z');
    assert.equal((await h.lab.get('matches')).data.staleUntil,h.state.now+minute);
    h.state.now+=2*minute;
    assert.equal((await h.lab.get('matches')).data.matchesData.maanta[0].matchDate,'2026-12-14');
    f.status='FT';
    h.state.now+=6*minute;
    assert.equal((await h.lab.get('matches')).data.matchesData.shalay[0].status,'Finished');
    assert.equal(h.store.kv.get(h.lab.snapshotVersion+'/fixtures/date/2026-12-12'),undefined);
    assert.equal(h.store.kv.get(h.lab.snapshotVersion+'/dates').length,4);
});
test('monthly reserve and daily cooldown headers stop additional attempts across resources', async t=>{
    for(const [header,amount,reset] of [
        ['X-RateLimit-Month-Remaining','1000','2027-01-01'],
        ['X-RateLimit-Remaining','0','2026-12-15']
    ]){
        const h=harness(t);
        h.state.reply=()=>Response.json(table(),{headers:{[header]:amount}});
        assert.equal((await h.lab.get('PL')).status,200);
        const denied=await h.lab.get('SA');
        assert.equal(denied.status,429);
        assert.equal(denied.retryAt,Date.parse(reset));
        assert.equal(h.calls.length,1);
    }
});
test('different simultaneous keys cannot overspend the rolling minute or send unauthorised routes',async t=>{
    const h=harness(t);
    const outcomes=await Promise.allSettled(Array.from({length:16},()=>h.lab.attempt(
        '/standings/24',{headers:{},signal:new AbortController().signal})));
    assert.equal(h.calls.length,8);
    assert.equal(outcomes.filter(x=>x.reason?.status===429).length,8);
    await assert.rejects(h.lab.attempt('https://example.invalid/',{signal:new AbortController().signal}),/Local routes/);
});
test('synthetic frontend view for both match pages escapes text, preserves unknown scores and suppresses stale live claims',async t=>{
    const h=harness(t,[fixture(1,{home_team:'A & B', updated_at:'2026-12-14T11:55:00Z'}),fixture(2,{status:'LIVE'})]);
    const payload=(await h.lab.get('matches')).data;
    for(const file of ['../index.html','../matches.html']){
        const elements=new Map();
        const document={
            addEventListener(){}, querySelectorAll:()=>[], querySelector:()=>null,
            getElementById(id){
                if(id==='news-container') return null;
                if(!elements.has(id)) elements.set(id,{setAttribute(){},addEventListener(){}});
                return elements.get(id);
            }
        };
        const window={addEventListener(){},dispatchEvent(){}};
        const context=vm.createContext({document,window,fetch:async()=>Response.json(payload),AbortSignal,
            setTimeout(){},clearTimeout(){},setInterval(){},Event,CustomEvent,console});
        vm.runInContext(read('../matches-data.js'),context);
        await window.matchesDataReady;
        const script=[...read(file).matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m=>m[1].includes('function renderMatches'))[1];
        vm.runInContext(script,context);
        const cards=elements.get('matches-container');
        assert.match(cards.innerHTML,/A &amp; B/);
        assert.match(cards.innerHTML,/home-score">\u2014/);
        assert.match(cards.innerHTML,/away-score">0/);
        assert.match(cards.innerHTML,/Upcoming/);
        assert.match(cards.innerHTML,/football-fallback\.svg/);
        assert.match(elements.get('matches-updated').textContent,/15:00 EAT.*delayed.*14:55 EAT/);
        vm.runInContext("matchLoad.stale=true;renderMatches('maanta')",context);
        assert.match(cards.innerHTML,/Last reported live/);
        assert.doesNotMatch(cards.innerHTML,/data-is-live="true"/);
    }
});

test('cup expansion uses only date slices, scopes domestic teams and keeps standings isolated', async t => {
    const entries = [];
    const expected = [];
    const countries = [
        [58, 'FAC', [311,322,312,324,350,313]], [25, 'EFL', [311,322,312,324,350,313]],
        [32, 'CDR', [114,120,5]], [30, 'CI', [26,135,23,130,133]],
        [31, 'DFB', [16,12]], [28, 'CDF', [196]]
    ];
    for (const [league_id, code, teams] of countries) {
        for (const team of teams) {
            for (const side of ['home_id','away_id']) {
                entries.push(fixture(entries.length+1,{league_id,[side]:team}));
                expected.push(code);
            }
        }
        entries.push(fixture(entries.length+1,{league_id,home_team:'Manchester City',home_id:league_id===28?311:196}));
    }
    for (const [league_id, code] of [[22,'UEL'],[23,'UECL']]) {
        for (const away_id of [23,311,361,7100]) {
            entries.push(fixture(entries.length+1,{league_id,away_id}));
            expected.push(code);
        }
    }
    entries.push(fixture(998,{league_id:35,home_id:311}),fixture(999,{league_id:24,home_id:342}));
    expected.push('PL');
    const h=harness(t,entries);
    const result=await h.lab.get('matches');
    const list=result.data.matchesData.maanta;
    assert.deepEqual(list.map(f=>f.competitionCode),expected);
    assert.deepEqual(list.filter(f=>f.cupPriority!=null).map(f=>f.cupPriority),[0,0,1,2,0,0,1,2]);
    assert(list.every(f=>f.leagueLogo==='/football-fallback.svg' && f.homeLogo==='/football-fallback.svg'));
    assert.equal(list.find(f=>f.competitionCode==='EFL').league,'EFL Cup');
    assert.deepEqual(Object.keys(leagues),['PL','PD','SA','BL1','FL1','CL']);
    for (const code of [...new Set(expected)].filter(code=>code!=='PL')) {
        assert.equal((await h.request('standings?league='+code)).status,400);
    }
    await h.lab.get('matches');
    assert.equal(h.calls.length,4);
    assert.equal(new Set(h.calls.map(c=>c.path)).size,4);
    assert(h.calls.every(c=>c.path.startsWith('/fixtures/date/')));
});

test('cup expansion replaces old filtered snapshots on normal expiry before resuming conditional requests',async t=>{
    const h=harness(t);
    await h.lab.get('matches');
    const key=h.lab.snapshotVersion+'/fixtures/date/2026-12-14';
    const prior=h.store.kv.get(key);
    delete prior.snapshot.coverage;
    h.store.kv.put(key,prior);
    const cup=fixture(19129599,{league_id:25,home_id:324,status:'LIVE'});
    h.state.reply=path=>dates([cup],path);
    await h.lab.get('matches');
    assert.equal(h.calls.length,4);
    h.state.now+=60*minute;
    const result=await h.lab.get('matches');
    assert.equal(result.data.matchesData.maanta[0].league,'EFL Cup');
    assert.equal(h.calls.length,5);
    assert.equal(h.calls.at(-1).init.headers['If-None-Match'],undefined);
    h.state.now+=6*minute;
    h.state.reply=()=>new Response(null,{status:304});
    const next=await h.lab.get('matches');
    assert.equal(h.calls.at(-1).init.headers['If-None-Match'],'"test"');
    assert.equal(next.data.matchesData.maanta[0].status,'Live');
    assert.equal(h.calls.length,6);
});
