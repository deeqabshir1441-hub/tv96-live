// Match data is loaded automatically from /api/matches.
// These arrays stay empty until the API responds.

const matchesData = {
    shalay: [],
    maanta: [],
    berri: []
};

// Featured matches from competitions not provided by football-data.org.
const featuredMatches = [
        {
            id: 'supercup-2026-dortmund-bayern',
            home: 'Borussia Dortmund',
            away: 'Bayern Munich',
            homeScore: 0,
            awayScore: 0,
            league: 'Super Cup Final',
            status: 'Upcoming',
            statusClass: 'status-upcoming',
            displayTime: '21:30',
            matchDate: '2026-08-22',
            homeLogo: 'https://media.api-sports.io/football/teams/165.png',
            awayLogo: 'https://media.api-sports.io/football/teams/157.png',
            leagueLogo: 'https://media.api-sports.io/football/leagues/531.png',
            isApiMatch: false
        }
];

function applyKickoffStatus(match) {
    if (match.status !== 'Upcoming') {
        return match;
    }

    const kickoff = new Date(`${match.matchDate}T${match.displayTime}:00+03:00`);
    const elapsedMinutes = Math.floor((Date.now() - kickoff.getTime()) / 60000);

    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0) {
        return match;
    }

    if (elapsedMinutes < 135) {
        return { ...match, status: 'Live', statusClass: 'status-live' };
    }

    return { ...match, status: 'Finished', statusClass: 'status-finished' };
}

let matchesRequestInFlight = null;
const matchLoad = { pending: true, updatedAt: null, receivedOn: '', stale: false, error: '' };
const fixtureDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', dateStyle: 'short' });

function renderMatchLoadState(container, matches) {
    const stale = matchLoad.stale && matches.length > 0;
    const status = document.getElementById('matches-updated');
    const retry = document.getElementById('retry-matches');
    const timedOut = matchLoad.error === 'timeout';
    const failure = timedOut ? 'Match data request timed out.' : 'Match data could not be loaded.';
    const updated = matchLoad.updatedAt?.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

    status.textContent = stale
        ? (matchLoad.error ? `Showing stale scores. ${failure}` : 'Showing stale scores. The provider has not returned a fresh update.')
        : matchLoad.pending ? 'Loading matches…'
        : matchLoad.error ? failure
        : matchLoad.stale ? 'The provider has not returned a fresh update.'
        : `Updated ${updated}`;
    retry.hidden = !(matchLoad.error || matchLoad.stale);
    retry.disabled = matchLoad.pending;
    container.setAttribute('aria-busy', String(matchLoad.pending));

    if (matches.length || (!matchLoad.pending && !matchLoad.error && !matchLoad.stale)) return false;
    container.textContent = matchLoad.pending ? 'Loading matches…'
        : matchLoad.error ? `${failure} Check official fixtures below or retry.`
        : 'Fresh match data is unavailable. Check official fixtures below or retry.';
    document.getElementById('live-count').hidden = true;
    return true;
}

function loadMatches() {
    if (matchesRequestInFlight) {
        return matchesRequestInFlight;
    }

    matchLoad.pending = true;
    const signal = AbortSignal.timeout(12000);
    matchesRequestInFlight = fetch('/api/matches', { signal })
    .then(async response => {
        const payload = await response.json().catch(() => null);
        signal.throwIfAborted();
        if (response.status === 504) throw new DOMException('Match provider request timed out', 'TimeoutError');

        if (!response.ok || !Object.keys(matchesData).every(day => Array.isArray(payload?.matchesData?.[day]))) {
            throw new Error(
                payload?.error || 'Unable to load matches right now.'
            );
        }

        const nextMatchesData = { shalay: [], maanta: [], berri: [] };
        const dateToDay = Object.fromEntries(
            Object.entries(payload.dates || {}).map(([day, date]) => [date, day])
        );
        const automaticMatches = ['shalay', 'maanta', 'berri']
            .flatMap(day => Array.isArray(payload.matchesData[day]) ? payload.matchesData[day] : [])
            .map(match => applyKickoffStatus(match));
        const automaticIds = new Set(automaticMatches.map(match => String(match.id)));
        const manualMatches = featuredMatches
            .filter(match => dateToDay[match.matchDate])
            .filter(match => !automaticIds.has(String(match.id)))
            .map(match => applyKickoffStatus(match));

        const seen = new Set();
        [...automaticMatches, ...manualMatches].forEach(match => {
            if (seen.has(String(match.id))) return;
            seen.add(String(match.id));
            // A match that crosses midnight remains in Today while live. Once
            // it finishes, it is grouped by its kickoff date (Yesterday).
            const day = match.status === 'Live' ? 'maanta' : dateToDay[match.matchDate];
            if (day) nextMatchesData[day].push(match);
        });

        ['shalay', 'maanta', 'berri'].forEach(day => {
            nextMatchesData[day].sort((a, b) => a.displayTime.localeCompare(b.displayTime));
            matchesData[day].splice(0, matchesData[day].length, ...nextMatchesData[day]);
        });

        matchLoad.pending = false;
        matchLoad.receivedOn = fixtureDate.format();
        matchLoad.stale = payload.stale === true;
        matchLoad.error = '';
        if (!matchLoad.stale) matchLoad.updatedAt = new Date();
        window.dispatchEvent(
            new CustomEvent('matchesDataUpdated', {
                detail: payload
            })
        );

        return payload;
    })
    .catch(error => {
        console.error(
            '[matches] Automatic match loading failed.',
            error
        );

        matchLoad.pending = false;
        if (matchLoad.receivedOn && matchLoad.receivedOn !== fixtureDate.format()) {
            Object.values(matchesData).forEach(matches => matches.splice(0));
            matchLoad.updatedAt = null;
            matchLoad.stale = false;
        }
        matchLoad.stale = !!matchLoad.updatedAt || matchLoad.stale;
        matchLoad.error = signal.aborted || error.name === 'TimeoutError' ? 'timeout' : 'failed';
        window.dispatchEvent(
            new CustomEvent('matchesDataFailed', {
                detail: {
                    message: error.message,
                    timedOut: matchLoad.error === 'timeout'
                }
            })
        );

        return {
            matchesData,
            error: error.message
        };
    })
    .finally(() => {
        matchesRequestInFlight = null;
    });
    window.dispatchEvent(new Event('matchesDataLoading'));

    return matchesRequestInFlight;
}

window.matchesDataReady = loadMatches();

// Fetch fresh scores and statuses instead of only repainting old data.
setInterval(loadMatches, 60000);
