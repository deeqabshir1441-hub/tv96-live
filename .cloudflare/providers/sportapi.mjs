// SportAPI OpenAPI 1.1.0. Pure mapping only. No network or credential access.
import { count, signed, rows, responseLimits } from './validation.mjs';

export const leagues = Object.freeze({ PL: 24, PD: 1, SA: 3, BL1: 2, FL1: 9, CL: 18 });
// Fixture-only catalog. The standings transport and dropdown use leagues above.
export const cups = Object.freeze({
    FAC: { id: 58, name: 'FA Cup', domestic: 'PL' },
    EFL: { id: 25, name: 'EFL Cup', domestic: 'PL' },
    CDR: { id: 32, name: 'Copa del Rey', domestic: 'PD' },
    CI: { id: 30, name: 'Coppa Italia', domestic: 'SA' },
    DFB: { id: 31, name: 'DFB-Pokal', domestic: 'BL1' },
    CDF: { id: 28, name: 'Coupe de France', domestic: 'FL1' },
    UEL: { id: 22, name: 'UEFA Europa League' },
    UECL: { id: 23, name: 'UEFA Conference League' }
});
const codes = new Map(Object.entries(leagues).map(([code, value]) => [value, code]));
for (const [code, cup] of Object.entries(cups)) codes.set(cup.id, code);

// SportAPI 2026/27 team IDs. See SPORTAPI_TEAM_IDS.md for the dated scope.
const englishCupTeams = new Set([311, 322, 312, 324, 350, 313]);
const otherEuropeanTeams = new Set([361, 370, 363, 342, 284, 119, 116, 127, 9, 121, 13, 59, 195, 63, 298]);
const sizes = { PL: 20, PD: 20, SA: 20, BL1: 18, FL1: 18, CL: 36 };
const icon = '/football-fallback.svg';
const season = '2026/27';
const european = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });
export const europeDate = ms => european.format(ms);

// Owner-approved scope. Filtering compares numeric SportAPI IDs only.
export const featuredTeams = Object.freeze({
    PD: Object.freeze(['Real Madrid', 'Barcelona', 'Atlético Madrid']),
    SA: Object.freeze(['AC Milan', 'Inter', 'Juventus', 'Napoli', 'Roma']),
    BL1: Object.freeze(['Bayern Munich', 'Borussia Dortmund']),
    FL1: Object.freeze(['PSG'])
});

// Public 2026/27 table evidence: ../SPORTAPI_TEAM_IDS.md
export const verifiedTeamIds = Object.freeze({
    'PD:Real Madrid': 114, 'PD:Barcelona': 120, 'PD:Atlético Madrid': 5,
    'SA:AC Milan': 26, 'SA:Inter': 135, 'SA:Juventus': 23, 'SA:Napoli': 130, 'SA:Roma': 133,
    'BL1:Bayern Munich': 16, 'BL1:Borussia Dortmund': 12,
    'FL1:PSG': 196
});

function requireValid(ok) {
    if (!ok) throw new Error('Invalid SportAPI response or mapping');
}
function positive(value) {
    requireValid(Number.isSafeInteger(value) && value > 0);
    return value;
}
function name(value) {
    requireValid(typeof value === 'string' && value.trim() && value.length <= 150);
    return value.trim();
}

// Explicit synthetic fixtures can replace the whole map. Missing slots stay closed.
export function teamFilter(mapping = verifiedTeamIds) {
    const seen = new Set();
    const teams = new Map([['PL', englishCupTeams]]);
    const pending = [];
    const keys = new Set(Object.keys(mapping));
    for (const [code, clubs] of Object.entries(featuredTeams)) {
        const ids = new Set();
        for (const club of clubs) {
            const key = code + ':' + club;
            if (!keys.delete(key)) { pending.push(key); continue; }
            const id = positive(mapping[key]);
            requireValid(!seen.has(id));
            seen.add(id);
            ids.add(id);
        }
        teams.set(code, ids);
    }
    requireValid(!keys.size);
    return {
        pending,
        allows(code, home, away) {
            if (code === 'PL' || code === 'CL' || code === 'UEL' || code === 'UECL') return true;
            const eligible = teams.get(cups[code]?.domestic ?? code);
            return Boolean(eligible?.has(home) || eligible?.has(away));
        },
        europeanPriority(home, away) {
            if (englishCupTeams.has(home) || englishCupTeams.has(away) || seen.has(home) || seen.has(away)) return 0;
            return otherEuropeanTeams.has(home) || otherEuropeanTeams.has(away) ? 1 : 2;
        }
    };
}

// Include every CET/CEST day intersecting the three Nairobi calendar days.
export function calendar(dates) {
    const first = europeDate(Date.parse(dates.yesterday + 'T00:00:00+03:00'));
    const last = europeDate(Date.parse(dates.tomorrow + 'T23:59:59+03:00'));
    const result = [];
    for (let day = first; day <= last; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
        result.push(day);
    }
    return result;
}

const states = new Map(Object.entries({
    Scheduled: 'scheduled', LIVE: 'live', FT: 'finished', AET: 'finished', PENS: 'finished',
    Suspended: 'suspended', Postponed: 'postponed', Cancelled: 'cancelled'
}));
function utc(value) {
    requireValid(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value));
    const ms = Date.parse(value);
    requireValid(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19));
    return ms;
}

export function normalizeDate(body, date, filter) {
    requireValid(body.success === true && body.date === date);
    const fixtures = [];
    for (const f of rows(body.data, responseLimits.fixtures.rows)) {
        const code = codes.get(positive(f.league_id));
        if (!code || !filter.allows(code, f.home_id, f.away_id)) continue;
        const kickoff = utc(f.kickoff_utc);
        requireValid(europeDate(kickoff) === date && f.home_id !== f.away_id);
        const cup = cups[code];
        fixtures.push({
            ...(cup ? { featured: true, leagueName: cup.name } : {}),
            ...(cup && !cup.domestic ? { cupPriority: filter.europeanPriority(f.home_id, f.away_id) } : {}),
            id: positive(f.id), code, kickoff, leagueLogo: icon,
            modified: f.updated_at == null ? 0 : utc(f.updated_at),
            state: states.get(f.status) ?? 'unknown',
            home: { id: positive(f.home_id), name: name(f.home_team), logo: icon },
            away: { id: positive(f.away_id), name: name(f.away_team), logo: icon },
            homeScore: count(f.home_score, null), awayScore: count(f.away_score, null)
        });
    }
    return fixtures;
}

export function normalizeTable(body, code) {
    requireValid(body.success === true && body.league?.id === leagues[code] && body.season === season &&
        body.format === (code === 'CL' ? 'cup' : 'league') && !body.stage &&
        (body.groups == null || (Array.isArray(body.groups) && !body.groups.length)));
    const ids = new Set();
    const table = rows(body.data, responseLimits.standings.rows).map(r => {
        const teamId = positive(r.team.id);
        requireValid(!ids.has(teamId));
        ids.add(teamId);
        const form = rows(r.form ?? [], 6).map(item => {
            requireValid(['W', 'D', 'L'].includes(item.result));
            return item.result;
        }).join('');
        return {
            teamId, name: name(r.team.name), logo: icon, position: positive(r.position),
            played: count(r.played), win: count(r.won), draw: count(r.draw), lose: count(r.lost),
            goalsFor: count(r.goals_for), goalsAgainst: count(r.goals_against),
            goalDifference: signed(r.goal_difference), points: signed(r.points), form
        };
    }).sort((a, b) => a.position - b.position);
    requireValid(table.length === sizes[code] && table.every((row, i) => row.position === i + 1));
    return { competition: { name: name(body.league.name), emblem: icon }, season: { label: season }, table };
}

// Factory scoped to one aggregate read. The coordinator owns each independent slice.
export function sportApiAdapter(slice, filter) {
    return {
        fixtureId: id => 'sportapi-' + id,
        async fixtures(request, dates) {
            const latest = new Map();
            for (const date of calendar(dates)) {
                const data = await slice(request, '/fixtures/date/' + date, body => normalizeDate(body, date, filter), date);
                for (const f of data) {
                    if (!latest.has(f.id) || latest.get(f.id).modified < f.modified) latest.set(f.id, f);
                }
            }
            return { fixtures: [...latest.values()], degraded: false };
        },
        standings(request, code) {
            requireValid(Object.hasOwn(leagues, code));
            return slice(request, '/standings/' + leagues[code], body => normalizeTable(body, code));
        }
    };
}
