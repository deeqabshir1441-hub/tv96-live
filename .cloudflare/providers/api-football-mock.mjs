import { count, kickoff, id, readJson, responseLimits, rows, signed, team } from './validation.mjs';

// Illustrative mappings and a deliberately non-resolving origin. No live API mode.
const origin = 'https://api-football.mock.invalid';
const leagueIds = Object.freeze({
    PL: 39, PD: 140, SA: 135, BL1: 78, FL1: 61, CL: 2,
    WC: 1, EC: 4, ELC: 40, DED: 88, PPL: 94, BSA: 71
});
const codes = new Map(Object.entries(leagueIds).map(([code, id]) => [id, code]));
const statuses = new Map(Object.entries({
    '1H': 'live', '2H': 'live', HT: 'live', ET: 'live', BT: 'live', P: 'live', LIVE: 'live',
    FT: 'finished', AET: 'finished', PEN: 'finished', AWD: 'finished', WO: 'finished',
    PST: 'postponed', SUSP: 'postponed', INT: 'postponed', CANC: 'cancelled', NS: 'scheduled', TBD: 'upcoming'
}));
const MAX_PAGES = 4;
const normalizeTeam = value => team(value, value?.name, value?.logo);

function fixture(entry) {
    return {
        id: id(entry?.fixture?.id), kickoff: kickoff(entry.fixture.date),
        state: statuses.get(entry.fixture.status?.short), code: codes.get(entry.league?.id),
        leagueName: entry.league?.name, leagueLogo: entry.league?.logo ?? null,
        home: normalizeTeam(entry.teams?.home), away: normalizeTeam(entry.teams?.away),
        homeScore: count(entry.goals?.home, null), awayScore: count(entry.goals?.away, null)
    };
}

function standing(row) {
    const club = normalizeTeam(row?.team);
    return {
        teamId: club.id, name: club.name || 'Unknown team', logo: club.logo,
        position: count(row.rank), played: count(row.all?.played),
        win: count(row.all?.win), draw: count(row.all?.draw), lose: count(row.all?.lose),
        goalsFor: count(row.all?.goals?.for), goalsAgainst: count(row.all?.goals?.against),
        goalDifference: signed(row.goalsDiff), points: signed(row.points),
        form: typeof row.form === 'string' ? row.form : ''
    };
}

async function pages(request, path, parameters, limits) {
    const entries = [];
    let total;
    for (let page = 1; page <= (total ?? 1); page += 1) {
        const url = new URL(path, origin);
        url.search = new URLSearchParams({ ...parameters, page });
        const payload = await readJson(request, url, {}, 'primary', limits.bytes);
        const { paging, response, errors } = payload;
        if (!Array.isArray(response) || !errors || typeof errors !== 'object' || Object.keys(errors).length ||
            paging?.current !== page || !Number.isInteger(paging.total) ||
            paging.total < page || paging.total > MAX_PAGES || (total !== undefined && paging.total !== total)) {
            throw new Error('Invalid mock provider page');
        }
        if ((payload.results !== undefined && payload.results !== response.length) ||
            entries.length + response.length > limits.rows || (paging.total > 1 && !response.length)) {
            throw new Error('Incomplete or oversized mock provider page');
        }
        total = paging.total;
        entries.push(...response);
    }
    return entries;
}

export function apiFootballMockAdapter(season) {
    return {
        fixtureId: value => 'api-football:' + value,
        async fixtures(request, dates) {
            const entries = await pages(request, '/fixtures', {
                from: dates.yesterday, to: dates.tomorrow, timezone: 'Africa/Nairobi'
            }, responseLimits.fixtures);
            return { fixtures: entries.map(fixture), degraded: false };
        },
        async standings(request, league) {
            const providerLeague = Object.hasOwn(leagueIds, league) ? leagueIds[league] : undefined;
            if (!providerLeague) throw new Error('Unsupported competition');
            const entries = await pages(request, '/standings', { league: providerLeague, season }, responseLimits.standings);
            const data = entries[0]?.league;
            // Grouped tables need a product decision before this mock can represent them.
            if (entries.length !== 1 || data?.id !== providerLeague || String(data.season) !== season ||
                data.standings?.length !== 1 || !Array.isArray(data.standings[0])) {
                throw new Error('Invalid mock provider standings');
            }
            return {
                competition: { name: data.name || league, emblem: data.logo ?? null },
                season: null, table: rows(data.standings[0], responseLimits.standings.rows).map(standing)
            };
        }
    };
}
