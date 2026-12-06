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

// Mark a football-data.org match ID as featured to include it outside the usual competition coverage.
const matchOverrides = {
    // "123456": { featured: true }
};

const NAIROBI_TIMEZONE = "Africa/Nairobi";
const CACHE_CONTROL = "public, max-age=0, s-maxage=60, stale-while-revalidate=120";
const FRESH_MS = 60000;
const STALE_MS = 180000;
let upstreamMatchCache = null;
let upstreamRequest = null;

function sendJson(res, status, body) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(status).json(body);
}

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

function statusDetails(apiStatus, kickoff, now) {
    if (["IN_PLAY", "PAUSED"].includes(apiStatus)) {
        return { status: "Live", statusClass: "status-live" };
    }

    if (["FINISHED", "AWARDED"].includes(apiStatus)) {
        return { status: "Finished", statusClass: "status-finished" };
    }

    if (["POSTPONED", "SUSPENDED"].includes(apiStatus)) {
        return { status: "Postponed", statusClass: "status-upcoming" };
    }

    if (["CANCELLED", "CANCELED"].includes(apiStatus)) {
        return { status: "Cancelled", statusClass: "status-upcoming" };
    }

    // The upstream API can be rate-limited and leave a cached SCHEDULED/TIMED
    // status in place after kickoff. Use the kickoff time as a conservative
    // fallback, while still respecting explicit live/final/postponed statuses.
    if (["SCHEDULED", "TIMED"].includes(apiStatus)) {
        const elapsedMinutes = Math.floor((now - kickoff) / 60000);

        if (Number.isFinite(elapsedMinutes) && elapsedMinutes >= 0 && elapsedMinutes < 135) {
            return { status: "Live", statusClass: "status-live" };
        }

        if (Number.isFinite(elapsedMinutes) && elapsedMinutes >= 135) {
            return { status: "Finished", statusClass: "status-finished" };
        }
    }

    return { status: "Upcoming", statusClass: "status-upcoming" };
}

function normalizeMatch(match, competitionCode, id, kickoff, local, now) {
    const homeTeam = match.homeTeam || {};
    const awayTeam = match.awayTeam || {};
    const homeScore = match.score?.fullTime?.home ?? match.score?.halfTime?.home ?? 0;
    const awayScore = match.score?.fullTime?.away ?? match.score?.halfTime?.away ?? 0;
    const apiStatus = statusDetails(match.status, kickoff, now);

    return {
        home: homeTeam.shortName || homeTeam.name || "Home team",
        away: awayTeam.shortName || awayTeam.name || "Away team",
        homeScore,
        awayScore,
        league: competitionNames[competitionCode] || match.competition?.name || competitionCode,
        competitionCode,
        status: apiStatus.status,
        statusClass: apiStatus.statusClass,
        displayTime: local.time,
        matchDate: local.date,
        id,
        homeLogo: homeTeam.crest || null,
        awayLogo: awayTeam.crest || null,
        leagueLogo: match.competition?.emblem || null,
        isApiMatch: true
    };
}

// One all-competitions request uses the account's accessible coverage. Do not
// request leagues individually: an inaccessible league must not block others.
// v4 dateTo is exclusive and dates are UTC; fetch a superset of the EAT window.
async function loadUpstreamMatches(dates, token, workerFetch) {
    const key = dates.today;
    // Workers provide request-scoped fetch. Never share its pending I/O across requests.
    const cached = !workerFetch && upstreamMatchCache?.key === key && upstreamMatchCache.token === token
        ? upstreamMatchCache : null;
    if (cached && Date.now() < cached.retryAt) return cached;
    if (!workerFetch && upstreamRequest?.key === key && upstreamRequest.token === token) return upstreamRequest.promise;

    const request = { key, token };
    request.promise = (async () => {
        const endpoint = new URL("https://api.football-data.org/v4/matches");
        const shiftDate = (date, days) => new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
        endpoint.searchParams.set("dateFrom", shiftDate(dates.yesterday, -1));
        endpoint.searchParams.set("dateTo", shiftDate(dates.tomorrow, 1));
        let failure = { status: 0, reason: "network_error" };
        const signal = AbortSignal.timeout(10000);
        try {
            const response = await (workerFetch || fetch)(endpoint, {
                headers: { "X-Auth-Token": token },
                signal
            });
            const data = response.ok ? await response.json().catch(() => null) : null;
            signal.throwIfAborted();
            if (response.ok && Array.isArray(data?.matches)) {
                const result = { key, token, matches: data.matches, fetchedAt: Date.now(), retryAt: Date.now() + FRESH_MS };
                if (!workerFetch) upstreamMatchCache = result;
                return result;
            }
            failure = { status: response.status, reason: response.status === 429 ? "rate_limit" : "upstream_error" };
        } catch (error) {
            // Do not expose upstream response bodies, request headers or tokens.
            if (signal.aborted || error.name === "TimeoutError") failure = { status: 504, reason: "timeout" };
        }
        const result = {
            key, token, matches: cached?.matches || null,
            fetchedAt: cached?.fetchedAt || 0,
            retryAt: Date.now() + FRESH_MS, failure
        };
        if (!workerFetch) upstreamMatchCache = result;
        return result;
    })();
    if (workerFetch) return request.promise;
    upstreamRequest = request;
    try {
        return await request.promise;
    } finally {
        if (upstreamRequest === request) upstreamRequest = null;
    }
}

export default async function handler(req, res, worker) {
    const token = worker?.fetch ? worker.token : process.env.FOOTBALL_DATA_TOKEN;
    if (req.method !== "GET") {
        res.setHeader("Allow", "GET");
        return sendJson(res, 405, { error: "Method not allowed" });
    }
    if (!token) {
        res.setHeader("Cache-Control", "no-store");
        return sendJson(res, 500, { error: "Match data is not configured" });
    }
    const now = worker?.now?.() ?? Date.now();
    const dates = getNairobiDateRange(now);
    const result = await loadUpstreamMatches(dates, token, worker?.fetch);
    const stale = Boolean(result.failure);
    if (stale && worker?.onFailure) {
        worker.onFailure([...SUPPORTED_COMPETITIONS].map(code => ({ code, ...result.failure, cached: true })));
    }
    if (!result.matches || (stale && Date.now() - result.fetchedAt > STALE_MS)) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Retry-After", "60");
        const timedOut = result.failure?.status === 504;
        return sendJson(res, timedOut ? 504 : 502, {
            error: timedOut ? "Match provider request timed out" : "Unable to load matches right now"
        });
    }
    const matchesData = { shalay: [], maanta: [], berri: [] };
    const dateKeys = { [dates.yesterday]: "shalay", [dates.today]: "maanta", [dates.tomorrow]: "berri" };
    const seen = new Set();
    const available = new Set();
    const kickoffMinutes = new Map();
    for (const raw of result.matches) {
        if (raw?.id == null) continue;
        const id = String(raw.id);
        const code = raw.competition?.code;
        if (seen.has(id) || (!SUPPORTED_COMPETITIONS.has(code) && !matchOverrides[id]?.featured)) continue;
        const kickoff = Date.parse(raw.utcDate);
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
        const match = normalizeMatch(raw, code, id, kickoff, local, now);
        seen.add(id);
        available.add(code);
        const day = match.status === "Live" ? "maanta" : dateKey;
        matchesData[day].push(match);
    }
    // HH:mm is zero-padded ASCII. Binary order matches its chronological order.
    for (const day of Object.values(matchesData)) {
        day.sort((a, b) => a.displayTime < b.displayTime ? -1 : Number(a.displayTime > b.displayTime));
    }
    res.setHeader("Cache-Control", stale ? "no-store" : CACHE_CONTROL);
    return sendJson(res, 200, {
        matchesData,
        // Presence in the feed is not a promise of access to absent competitions.
        availableCompetitions: stale ? [] : [...available],
        unavailableCompetitions: stale ? [...SUPPORTED_COMPETITIONS].map(code => ({ code, ...result.failure, cached: true })) : [],
        stale,
        dates: { shalay: dates.yesterday, maanta: dates.today, berri: dates.tomorrow }
    });
}
