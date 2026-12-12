const scenario = '__SCENARIO__';
const cutoff = /* mock-cutoff */ 0;
const leagues = new Set(['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL']);

export default function mockProvider(input) {
    const url = new URL(input);
    if (url.origin !== 'https://api.football-data.org') throw new Error('Unexpected provider origin');
    const [, league, resource] = /^\/v4\/competitions\/([^/]+)\/(standings|matches)$/.exec(url.pathname) ?? [];
    if (url.pathname !== '/v4/matches' && !leagues.has(league)) throw new Error('Unexpected provider resource');
    if (scenario === 'mock-rate' || scenario === 'mock-date' || (scenario === 'mock-cycle' && Date.now() >= cutoff)) {
        const retry = scenario === 'mock-date' ? new Date(Date.now() + 90_000).toUTCString() : '90';
        return Promise.resolve(Response.json({}, { status: 429, headers: { 'retry-after': retry } }));
    }
    if (scenario !== 'mock-success' && scenario !== 'mock-cycle') throw new Error('Unknown mock scenario');
    const fixture = {
        id: 900001, utcDate: new Date().toISOString(), status: 'IN_PLAY', competition: { code: 'PL' },
        homeTeam: { id: 1, name: 'Mock Home' }, awayTeam: { id: 2, name: 'Mock Away' },
        score: { fullTime: { home: 1, away: 0 } }
    };
    if (resource !== 'standings') {
        return Promise.resolve(Response.json({ matches: [resource === 'matches' ? { ...fixture, status: 'FINISHED' } : fixture] }));
    }
    return Promise.resolve(Response.json({
        competition: { name: 'Mock ' + league },
        season: { startDate: '2026-08-01', endDate: '2027-05-31' },
        standings: [{ type: 'TOTAL', table: [1, 2].map(id => ({
            position: id, team: { id, name: id === 1 ? 'Mock Home' : 'Mock Away' },
            playedGames: league === 'CL' ? 0 : 1
        })) }]
    }));
}
