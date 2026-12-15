const competitionNames = Object.freeze({
    WC: "FIFA World Cup",
    CL: "UEFA Champions League",
    BL1: "Bundesliga",
    DED: "Eredivisie",
    BSA: "Campeonato Brasileiro S\u00e9rie A",
    PD: "La Liga",
    FL1: "Ligue 1",
    ELC: "Championship",
    PPL: "Primeira Liga",
    EC: "European Championship",
    SA: "Serie A",
    PL: "Premier League"
});
const SUPPORTED_COMPETITIONS = new Set(Object.keys(competitionNames));

const NAIROBI_TIMEZONE = 'Africa/Nairobi';
const nairobiDateFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: NAIROBI_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
});

function getNairobiParts(date) {
    const parts = {};
    for (const { type, value } of nairobiDateFormatter.formatToParts(date)) {
        if (type !== "literal") parts[type] = value;
    }
    return parts;
}

function getNairobiDateRange(now) {
    const todayParts = getNairobiParts(now);
    const today = new Date(Date.UTC(
        Number(todayParts.year),
        Number(todayParts.month) - 1,
        Number(todayParts.day)
    ));

    const formatUtcDate = (date) => date.toISOString().slice(0, 10);

    return {
        yesterday: formatUtcDate(new Date(today.getTime() - 86400000)),
        today: formatUtcDate(today),
        tomorrow: formatUtcDate(new Date(today.getTime() + 86400000))
    };
}

function publicFixture(fixture, id, local) {
    const state = fixture.state;
    const [status, statusClass] = {
        live: ['Live', 'status-live'], finished: ['Finished', 'status-finished'],
        suspended: ['Suspended', 'status-upcoming'], unknown: ['Unknown', 'status-upcoming'],
        postponed: ['Postponed', 'status-upcoming'], cancelled: ['Cancelled', 'status-upcoming']
    }[state] ?? ['Upcoming', 'status-upcoming'];
    return {
        home: fixture.home.name, away: fixture.away.name,
        homeScore: fixture.homeScore ?? null, awayScore: fixture.awayScore ?? null,
        league: competitionNames[fixture.code] || fixture.leagueName || fixture.code,
        ...(fixture.cupPriority != null ? { cupPriority: fixture.cupPriority } : {}),
        competitionCode: fixture.code, status, statusClass, displayTime: local.time,
        matchDate: local.date, id, homeLogo: fixture.home.logo, awayLogo: fixture.away.logo,
        ...(fixture.modified ? { sourceUpdatedAt: fixture.modified } : {}),
        ...(fixture.checkedAt ? { checkedAt: fixture.checkedAt } : {}),
        leagueLogo: fixture.leagueLogo, isApiMatch: true
    };
}

function calculateStandingsFromResults(table, matches) {
    const teams = new Map(table.map((entry) => [String(entry.teamId), {
        position: 0,
        name: entry.name || "Unknown team",
        logo: entry.logo || null,
        played: 0,
        win: 0,
        draw: 0,
        lose: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        goalDifference: 0,
        points: 0,
        formResults: []
    }]));

    const completedMatches = [];
    let completedMatchCount = 0;
    let previous = -Infinity;
    let needsSort = false;
    for (const match of matches) {
        if (match.state !== "finished") continue;
        const kickoff = match.kickoff;
        if (!Number.isFinite(kickoff) || kickoff < previous) needsSort = true;
        completedMatches.push({ match, kickoff });
        previous = kickoff;
    }
    if (needsSort) completedMatches.sort((a, b) => a.kickoff - b.kickoff);

    for (const { match } of completedMatches) {
        const home = teams.get(String(match.home.id));
        const away = teams.get(String(match.away.id));
        const homeGoals = match.homeScore;
        const awayGoals = match.awayScore;

        if (!home || !away || !Number.isInteger(homeGoals) || !Number.isInteger(awayGoals) ||
            homeGoals < 0 || awayGoals < 0) {
            continue;
        }

        completedMatchCount += 1;
        home.played += 1;
        away.played += 1;
        home.goalsFor += homeGoals;
        home.goalsAgainst += awayGoals;
        away.goalsFor += awayGoals;
        away.goalsAgainst += homeGoals;

        if (homeGoals > awayGoals) {
            home.win += 1;
            home.points += 3;
            away.lose += 1;
            home.formResults.push("W");
            away.formResults.push("L");
        } else if (homeGoals < awayGoals) {
            away.win += 1;
            away.points += 3;
            home.lose += 1;
            home.formResults.push("L");
            away.formResults.push("W");
        } else {
            home.draw += 1;
            away.draw += 1;
            home.points += 1;
            away.points += 1;
            home.formResults.push("D");
            away.formResults.push("D");
        }
    }

    const standings = [...teams.values()];
    for (const team of standings) {
        team.goalDifference = team.goalsFor - team.goalsAgainst;
        team.form = team.formResults.slice(-5).join("");
        delete team.formResults;
    }
    standings.sort((a, b) => (
        b.points - a.points || b.goalDifference - a.goalDifference ||
        b.goalsFor - a.goalsFor || a.name.localeCompare(b.name)
    ));
    standings.forEach((team, index) => {
        team.position = index + 1;
    });

    return {
        standings,
        completedMatchCount
    };
}

// Each adapter supplies fixtureId(id), fixtures(request, dates), and
// standings(request, code, observeSeason). Optional completedResults(request,
// code, seasonId) returns final fixtures for a derived table. The coordinator
// supplies request so all outbound attempts share the same quota and timeout.
export async function loadResource(adapter, key, runtime) {
    const fixturesRequested = key === 'matches';
    const signal = AbortSignal.timeout(fixturesRequested ? 10_000 : 8_000);
    const request = (url, headers, purpose) => runtime.fetch(url, { headers, signal }, purpose);
    try {
        const result = fixturesRequested
            ? await loadFixtures(adapter, request, runtime.now())
            : { json: await loadStandings(adapter, request, key, runtime) };
        signal.throwIfAborted();
        return { status: 200, ...result };
    } catch (error) {
        return { status: signal.aborted || error?.name === 'TimeoutError' ? 504 : 502 };
    }
}

async function loadFixtures(adapter, request, now) {
    const dates = getNairobiDateRange(now);
    const { fixtures, degraded } = await adapter.fixtures(request, dates);
    const matchesData = { shalay: [], maanta: [], berri: [] };
    const dateKeys = { [dates.yesterday]: "shalay", [dates.today]: "maanta", [dates.tomorrow]: "berri" };
    const seen = new Set();
    const available = new Set();
    const kickoffMinutes = new Map();
    for (const raw of fixtures) {
        if (raw?.id == null) continue;
        const id = adapter.fixtureId(raw.id);
        const code = raw.code;
        if (seen.has(id) || (!SUPPORTED_COMPETITIONS.has(code) && !raw.featured)) continue;
        const kickoff = raw.kickoff;
        if (!Number.isFinite(kickoff)) continue;
        // Fixtures often share a kickoff. Date and HH:mm only depend on the minute.
        const minuteKey = Math.floor(kickoff / 60000);
        let local = kickoffMinutes.get(minuteKey);
        if (!local) {
            const { year, month, day, hour, minute } = getNairobiParts(kickoff);
            local = { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
            kickoffMinutes.set(minuteKey, local);
        }
        const dateKey = dateKeys[local.date];
        if (!dateKey) continue;
        const match = publicFixture(raw, id, local);
        seen.add(id);
        available.add(code);
        const day = match.status === "Live" ? "maanta" : dateKey;
        matchesData[day].push(match);
    }
    // HH:mm is zero-padded ASCII. Binary order matches its chronological order.
    for (const day of Object.values(matchesData)) {
        day.sort((a, b) => a.displayTime < b.displayTime ? -1 : Number(a.displayTime > b.displayTime));
    }
    return { degraded, json: {
        matchesData, availableCompetitions: [...available], unavailableCompetitions: [], stale: false,
        dates: { shalay: dates.yesterday, maanta: dates.today, berri: dates.tomorrow }
    } };
}

async function loadStandings(adapter, request, league, runtime) {
    const { competition, season, table } = await adapter.standings(request, league, runtime.observeSeason);
    let standingsSource = 'official';
    let standings;
    if (adapter.completedResults && table.length && table.every(entry => entry.played === 0)) {
        const seasonId = /^\d{4}-\d{2}-\d{2}$/.test(season?.startDate ?? '') ? season.startDate : null;
        const calculate = async () =>
            calculateStandingsFromResults(table, await adapter.completedResults(request, league, seasonId));
        const calculated = seasonId ? await runtime.fallback(seasonId, calculate) : await calculate();
        if (calculated.completedMatchCount > 0) {
            standingsSource = 'calculated-from-finished-matches';
            standings = calculated.standings;
        }
    }
    standings ??= table.map(({ teamId, ...row }) => row);
    return { competition, season, standings, standingsSource };
}
