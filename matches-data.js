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
            homeScore: null,
            awayScore: null,
            league: 'Super Cup Final',
            status: 'Upcoming',
            statusClass: 'status-upcoming',
            displayTime: '21:30',
            matchDate: '2026-08-22',
            isApiMatch: false
        }
];

let matchExpiryTimer;
let matchesRequestInFlight = null;
let matchPollTimer;
let matchDue = 0;
let matchRetryAt = 0;
const matchLoad = { pending: true, dates: null, incomplete: false, updatedAt: null, receivedOn: '', stale: false, error: '' };
const fixtureDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', dateStyle: 'short' });

function matchPollingDelay() {
    if (!matchLoad.updatedAt || matchLoad.stale) return 60000;
    const now = Date.now();
    const upcoming = Object.values(matchesData).flat().filter(match => match.status === 'Upcoming');
    const kickoffs = upcoming.map(match => Date.parse(`${match.matchDate}T${match.displayTime}:00+03:00`));
    if (Object.values(matchesData).some(group => group.some(match => match.status === 'Live')) ||
        kickoffs.some(time => !Number.isFinite(time) || time - now <= 15 * 60000)) return 60000;
    // Do not sleep through the start of the near-kickoff window or a date rollover.
    const midnight = Date.parse(`${fixtureDate.format()}T00:00:00+03:00`) + 86400000;
    return Math.min(180000, midnight - now, ...kickoffs.map(time => time - now - 15 * 60000));
}

function scheduleMatches() {
    clearTimeout(matchPollTimer);
    if (document.hidden || matchesRequestInFlight) return;
    matchPollTimer = setTimeout(loadMatches, Math.min(2147483647, Math.max(0, matchDue - Date.now())));
}

function displayMatches(day) {
    const matches = matchesData[day] || [];
    if (!matchLoad.stale) return matches;
    return matches.map(match => match.status === 'Live'
        ? { ...match, status: 'Last reported live', statusClass: 'status-upcoming' }
        : match);
}

function showFixtureNotice(container, heading, description) {
    const notice = document.createElement('div');
    notice.className = 'fixture-notice';
    notice.setAttribute('role', 'status');
    const title = document.createElement('strong');
    title.textContent = heading;
    notice.append(title, description);
    container.replaceChildren(notice);
    document.getElementById('live-count').hidden = true;
}

function renderMatchLoadState(container, matches, day) {
    const stale = matchLoad.stale && matches.length > 0;
    const status = document.getElementById('matches-updated');
    const retry = document.getElementById('retry-matches');
    const timedOut = matchLoad.error === 'timeout';
    const failure = timedOut ? 'Match data request timed out.'
        : matchLoad.error === 'quota' ? 'Football data refresh is temporarily rate limited.'
        : 'Match data could not be loaded.';
    const oldest = matches.length && matches.every(m => Number.isFinite(m.checkedAt))
        ? new Date(Math.min(...matches.map(m => m.checkedAt))) : matchLoad.updatedAt;
    const updated = oldest?.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' });

    const changed = matches.map(m => m.sourceUpdatedAt).filter(Number.isFinite);
    status.textContent = stale
        ? `Showing stale scores${updated ? ` last checked ${updated} EAT` : ''}. ${matchLoad.error ? failure : 'The provider has not returned a fresh update.'}`
        : matchLoad.pending ? 'Loading matches…'
        : matchLoad.error ? failure
        : matchLoad.stale ? 'The provider has not returned a fresh update.'
        : updated ? `Last checked ${updated} EAT. Scores may be delayed.` : 'Update time unavailable. Scores may be delayed.';
    if (changed.length && !matchLoad.pending) {
        const latest = new Date(Math.max(...changed)).toLocaleString('en-GB', {
            dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi'
        });
        status.textContent += ` Latest provider update ${latest} EAT.`;
    }
    if (matchLoad.incomplete && !matchLoad.pending && !matchLoad.error) {
        status.textContent += ' Some competitions are unavailable.';
    }
    retry.hidden = !(matchLoad.error || matchLoad.stale || matchLoad.incomplete);
    retry.disabled = matchLoad.pending;
    container.setAttribute('aria-busy', String(matchLoad.pending));

    if (matches.length) return false;
    if (matchLoad.pending) {
        showFixtureNotice(container, 'Loading fixtures...', '');
    } else if (matchLoad.error || matchLoad.stale || matchLoad.incomplete) {
        showFixtureNotice(container, matchLoad.error ? failure : 'Fixture data is unavailable.',
            'We cannot confirm the schedule for this day. Check the official competition sites or try again later.');
    } else {
        const date = new Date(matchLoad.dates[day] + 'T00:00:00+03:00');
        const label = date.toLocaleDateString('en-GB', {
            timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short'
        });
        showFixtureNotice(container, 'No featured fixtures scheduled for ' + label + ' (EAT)',
            'We show selected league and domestic cup matches, plus Champions League, Europa League and Conference League fixtures.');
    }
    return true;
}

function loadMatches() {
    if (matchesRequestInFlight) {
        return matchesRequestInFlight;
    }
    if (document.hidden || Date.now() < matchRetryAt) {
        scheduleMatches();
        return;
    }
    clearTimeout(matchPollTimer);

    matchLoad.pending = true;
    const signal = AbortSignal.timeout(12000);
    matchesRequestInFlight = fetch('/api/matches', { signal })
    .then(async response => {
        const payload = await response.json().catch(() => null);
        signal.throwIfAborted();
        const retry = Number(response.headers.get('retry-after'));
        matchRetryAt = Math.max(Number(payload?.retryAt) || 0, Date.now() + (retry || 0) * 1000);
        if (response.status === 504) throw new DOMException('Match provider request timed out', 'TimeoutError');
        if (response.status === 429) throw Object.assign(new Error('Football data refresh is rate limited.'), { status: 429 });

        if (!response.ok || !Object.keys(matchesData).every(day => Array.isArray(payload?.matchesData?.[day]))) {
            throw new Error(
                payload?.error || 'Unable to load matches right now.'
            );
        }

        // Missing or malformed date metadata must not turn a failed feed into an empty schedule.
        const dates = payload.dates;
        const days = ['shalay', 'maanta', 'berri'];
        if (!days.every((day, index) => {
            const date = dates?.[day];
            return /^\d{4}-\d{2}-\d{2}$/.test(date) &&
                Date.parse(date) === Date.parse(dates.maanta) + (index - 1) * 86400000;
        })) throw new Error('Invalid fixture calendar');

        const nextMatchesData = { shalay: [], maanta: [], berri: [] };
        const dateToDay = new Map(days.map(day => [dates[day], day]));
        const automaticMatches = days.flatMap(day => payload.matchesData[day]);
        const automaticIds = new Set(automaticMatches.map(match => String(match.id)));
        const manualMatches = payload.provider === 'sportapi' ? [] : featuredMatches
            .filter(match => dateToDay.has(match.matchDate))
            .filter(match => !automaticIds.has(String(match.id)));

        const seen = new Set();
        [...automaticMatches, ...manualMatches].forEach(match => {
            if (seen.has(String(match.id))) return;
            seen.add(String(match.id));
            // A match that crosses midnight remains in Today while live. Once
            // it finishes, it is grouped by its kickoff date (Yesterday).
            const day = match.status === 'Live' ? 'maanta' : dateToDay.get(match.matchDate);
            if (!day || !match.id) throw new Error('Invalid fixture date or ID');
            nextMatchesData[day].push(match);
        });

        days.forEach(day => {
            nextMatchesData[day].sort((a, b) => a.displayTime.localeCompare(b.displayTime));
            matchesData[day].splice(0, matchesData[day].length, ...nextMatchesData[day]);
        });

        matchLoad.pending = false;
        matchLoad.dates = dates;
        matchLoad.receivedOn = dates.maanta;
        matchLoad.incomplete = Boolean(payload.unavailableCompetitions?.length);
        matchLoad.stale = payload.stale === true;
        matchLoad.error = '';
        matchLoad.updatedAt = Number.isFinite(payload.updatedAt) ? new Date(payload.updatedAt) : null;
        clearTimeout(matchExpiryTimer);
        if (Number.isFinite(payload.staleUntil)) {
            matchExpiryTimer = setTimeout(() => {
                Object.values(matchesData).forEach(matches => matches.splice(0));
                matchLoad.stale = true;
                window.dispatchEvent(new Event('matchesDataFailed'));
            }, Math.max(0, payload.staleUntil - Date.now()));
        }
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
        matchLoad.error = signal.aborted || error.name === 'TimeoutError' ? 'timeout'
            : error.status === 429 ? 'quota' : 'failed';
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
        const now = Date.now();
        matchDue = matchRetryAt > now ? matchRetryAt : now + matchPollingDelay();
        scheduleMatches();
    });
    window.dispatchEvent(new Event('matchesDataLoading'));

    return matchesRequestInFlight;
}

window.matchesDataReady = loadMatches();
document.addEventListener('visibilitychange', scheduleMatches);
