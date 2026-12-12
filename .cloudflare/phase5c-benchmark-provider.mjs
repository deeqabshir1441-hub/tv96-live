// The generator sets the fixture count once. Requests cannot select a dataset.
const count = /* fixture-count */ 0;
const leagues = ['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL'];
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' });
const team = id => ({ id, name: 'Benchmark Team ' + id, shortName: 'Synthetic ' + id });

function result(index, home, away, utcDate, code = 'PL', status = 'FINISHED') {
    return {
        id: 910000 + index, utcDate, status,
        competition: { code, name: 'Benchmark Competition ' + code },
        homeTeam: team(home), awayTeam: team(away),
        score: { fullTime: { home: index % 4, away: (index + 1) % 3 } }
    };
}

function fixtures() {
    const midnight = Date.parse(day.format(Date.now()) + 'T00:00:00+03:00');
    return Array.from({ length: count }, (_, i) => result(i, i % 20 + 1, (i + 1) % 20 + 1,
        new Date(midnight + ((i % 3 - 1) * 24 + 9 + (i % 9)) * 3600000).toISOString(),
        leagues[i % leagues.length], ['FINISHED', 'IN_PLAY', 'TIMED'][i % 3]));
}

function completedSeason() {
    const pairs = [];
    for (let home = 1; home <= 20; home++) {
        for (let away = 1; away <= 20; away++) {
            if (home !== away) pairs.push([home, away]);
        }
    }
    // Permute dates without losing a single fixture or producing tied IDs.
    return pairs.map(([home, away], i) => result(i, home, away,
        new Date(Date.UTC(2026, 7, 1) + (i * 17 % 380) * 43200000).toISOString(), 'SA'));
}

export default async function mockProvider(input) {
    const url = new URL(input);
    if (url.origin !== 'https://api.football-data.org' || ![74, 250].includes(count)) {
        throw new Error('Unexpected benchmark target');
    }
    if (url.pathname === '/v4/matches') return Response.json({ matches: fixtures() });
    if (url.pathname === '/v4/competitions/SA/matches' && url.searchParams.get('status') === 'FINISHED' &&
        url.searchParams.get('season') === '2026') return Response.json({ matches: completedSeason() });
    const league = /^\/v4\/competitions\/([A-Z0-9]+)\/standings$/.exec(url.pathname)?.[1];
    if (!leagues.includes(league) || url.search) throw new Error('Unexpected benchmark resource');
    const playedGames = league === 'SA' ? 0 : 19;
    return Response.json({
        competition: { name: 'Benchmark Competition ' + league },
        season: { startDate: '2026-08-01', endDate: '2027-05-31' },
        standings: [{ type: 'TOTAL', table: Array.from({ length: 20 }, (_, i) => ({
            position: i + 1, team: team(i + 1), playedGames, won: playedGames ? 10 : 0,
            draw: playedGames ? 5 : 0, lost: playedGames ? 4 : 0, goalsFor: playedGames ? 30 : 0,
            goalsAgainst: playedGames ? 16 : 0, goalDifference: playedGames ? 14 : 0,
            points: playedGames ? 35 : 0, form: playedGames ? 'WWDLW' : ''
        })) }]
    });
}
