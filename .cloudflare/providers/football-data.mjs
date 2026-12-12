import { count, id, kickoff, readJson, record, responseLimits, rows, signed, team } from './validation.mjs';

const origin = 'https://api.football-data.org';
export const fixtureCompetitionCodes = new Set(['WC', 'CL', 'BL1', 'DED', 'BSA', 'PD', 'FL1', 'ELC', 'PPL', 'EC', 'SA', 'PL']);
const competitions = new Set(['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL']);
const statuses = new Map(Object.entries({
    IN_PLAY: 'live', PAUSED: 'live', FINISHED: 'finished', AWARDED: 'finished',
    POSTPONED: 'postponed', SUSPENDED: 'postponed', CANCELLED: 'cancelled',
    CANCELED: 'cancelled', SCHEDULED: 'scheduled', TIMED: 'scheduled'
}));
const featuredMatches = new Set();
const shiftDate = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
function normalizeTeam(value, fallbackName) {
    // Scheduled cup ties can have an unassigned participant. Results and tables still need IDs.
    if (fallbackName && value?.id == null) {
        return { id: null, name: value?.shortName || value?.name || fallbackName, logo: value?.crest ?? null };
    }
    return team(value, value?.shortName || value?.name || fallbackName, value?.crest);
}

function normalizeMatch(match, completed) {
    const fixtureId = completed ? undefined : id(match?.id);
    const score = match.score;
    return {
        id: fixtureId, featured: featuredMatches.has(fixtureId),
        kickoff: kickoff(match.utcDate), state: statuses.get(match.status),
        code: match.competition?.code, leagueName: match.competition?.name,
        leagueLogo: match.competition?.emblem ?? null,
        home: normalizeTeam(match.homeTeam, completed ? null : 'Home team'),
        away: normalizeTeam(match.awayTeam, completed ? null : 'Away team'),
        homeScore: count(score?.fullTime?.home ?? (!completed ? score?.halfTime?.home : null), null),
        awayScore: count(score?.fullTime?.away ?? (!completed ? score?.halfTime?.away : null), null)
    };
}

function normalizeRow(entry) {
    const club = normalizeTeam(entry?.team);
    return {
        teamId: club.id, name: club.name || 'Unknown team', logo: club.logo,
        position: count(entry.position), played: count(entry.playedGames),
        win: count(entry.won, 0), draw: count(entry.draw, 0), lose: count(entry.lost, 0),
        goalsFor: count(entry.goalsFor, 0), goalsAgainst: count(entry.goalsAgainst, 0),
        goalDifference: signed(entry.goalDifference, 0), points: signed(entry.points, 0),
        form: typeof entry.form === 'string' ? entry.form : ''
    };
}

export function footballDataAdapter(token) {
    const headers = { 'X-Auth-Token': token };
    const get = (request, path, purpose, limits) =>
        readJson(request, new URL(path, origin), headers, purpose, limits.bytes);
    const matches = async (request, path, completed = false) => {
        const limits = completed ? responseLimits.results : responseLimits.fixtures;
        const data = await get(request, path, completed ? 'fallback' : 'primary', limits);
        const entries = rows(data.matches, limits.rows);
        if (data.resultSet !== undefined && (!record(data.resultSet) ||
            (data.resultSet.count !== undefined && data.resultSet.count !== entries.length))) {
            throw new Error('Incomplete provider fixtures');
        }
        if (completed) return entries.map(match => normalizeMatch(match, true));

        const fixtures = [];
        let discarded = 0;
        for (const match of entries) {
            const code = match?.competition?.code;
            // Unsupported competitions are outside the public feed and can be ignored.
            if (typeof code !== 'string' || !/^[A-Z0-9]{2,12}$/.test(code)) {
                discarded++;
                continue;
            }
            if (!fixtureCompetitionCodes.has(code) && !featuredMatches.has(String(match.id))) continue;
            try {
                fixtures.push(normalizeMatch(match, false));
            } catch {
                discarded++;
            }
        }
        if (discarded && !fixtures.length) throw new Error('No usable provider fixtures');
        return { fixtures, degraded: discarded > 0 };
    };
    const competitionPath = league => {
        if (!competitions.has(league)) throw new Error('Unsupported competition');
        return '/v4/competitions/' + league;
    };
    return {
        // Keep existing public IDs for the original provider. Other adapters use a prefix.
        fixtureId: value => value,
        fixtures(request, dates) {
            const query = new URLSearchParams({ dateFrom: shiftDate(dates.yesterday, -1), dateTo: shiftDate(dates.tomorrow, 1) });
            return matches(request, '/v4/matches?' + query);
        },
        async standings(request, league, observeSeason) {
            const data = await get(request, competitionPath(league) + '/standings', 'primary', responseLimits.standings);
            const startDate = data.season?.startDate;
            if (typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) observeSeason(startDate);
            const total = Array.isArray(data.standings) && data.standings.find(row => row?.type === 'TOTAL');
            const table = rows(total?.table, responseLimits.standings.rows);
            return {
                competition: { name: data.competition?.name || league, emblem: data.competition?.emblem ?? null },
                season: record(data.season) ? { startDate: data.season.startDate, endDate: data.season.endDate } : null,
                table: table.map(normalizeRow)
            };
        },
        completedResults(request, league, seasonId) {
            const query = seasonId ? '&season=' + seasonId.slice(0, 4) : '';
            return matches(request, competitionPath(league) + '/matches?status=FINISHED' + query, true);
        }
    };
}
