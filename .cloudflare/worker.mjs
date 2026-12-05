import matches from '../api/matches.js';
import standings from '../api/standings.js';
import articleRedirect from '../api/article-redirect.js';

const leagues = new Set(['PL', 'PD', 'SA', 'BL1', 'FL1', 'CL']);
const nairobiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' });
const verificationFile = '/googleae8e7d185b7c98c3.html';
const FRESH_MS = 60_000;
const MATCH_STALE_MS = 180_000;
const encoder = new TextEncoder();

function queryValue(url, key) {
    const values = url.searchParams.getAll(key);
    return values.length === 1 ? values[0] : values.length ? values : undefined;
}

// Keep the shared Vercel handler contract at this boundary.
async function invoke(handler, method, query, runtime) {
    const headers = new Headers();
    let status = 200;
    let body = null;
    let json;
    const response = {
        setHeader: (key, value) => headers.set(key, value),
        status(code) { status = code; return this; },
        json(value) { json = value; return this; },
        end(value) { body = value ?? null; return this; }
    };
    await handler({ method, query }, response, runtime);
    if (!headers.has('cache-control') && status >= 400) headers.set('cache-control', 'no-store');
    if (method !== 'HEAD' && json !== undefined) body = encoder.encode(JSON.stringify(json));
    return { body: method === 'HEAD' ? null : body, headers, status, json };
}

const asResponse = ({ body, headers, status }) => new Response(body, { headers, status });

async function serveData(request, url, env, ctx, platform) {
    const isMatches = url.pathname === '/api/matches';
    const league = queryValue(url, 'league');
    const handler = isMatches ? matches : standings;
    let unavailable = [];
    const run = () => invoke(handler, request.method, { league }, {
        token: env.FOOTBALL_DATA_TOKEN,
        fetch: platform.fetch,
        onFailure: failures => { unavailable = failures; }
    });
    const normalizedLeague = typeof league === 'string' ? league.toUpperCase() : 'PL';
    if (request.method !== 'GET' || !env.FOOTBALL_DATA_TOKEN ||
        (!isMatches && (!leagues.has(normalizedLeague) || Array.isArray(league)))) return asResponse(await run());

    const key = new URL(url.pathname, url.origin);
    key.searchParams.set('tv96-cache-v1', isMatches ? nairobiDate.format(new Date(platform.now())) : normalizedLeague);
    const cache = platform.cache;
    const cacheKey = key.href;
    const stored = await cache.match(cacheKey).catch(() => undefined);
    const age = stored ? platform.now() - Number(stored.headers.get('x-tv96-cached-at')) : Infinity;
    if (age >= 0 && age < FRESH_MS) {
        const headers = new Headers(stored.headers);
        headers.delete('x-tv96-cached-at');
        headers.set('cache-control', 'public, max-age=0');
        return new Response(stored.body, { status: 200, headers });
    }

    // Throttle repeated upstream failures at this edge without caching an error
    // response in browsers or replacing a last-known-good fixture result.
    const retryKey = new URL(key);
    retryKey.searchParams.set('backoff', '1');
    const deferred = isMatches ? await cache.match(retryKey.href).catch(() => undefined) : undefined;
    const recentFailure = deferred ? await deferred.json() : null;
    if (recentFailure) unavailable = recentFailure.unavailable;
    const result = recentFailure ? null : await run();
    const status = recentFailure?.status ?? result.status;
    if (result && status === 200) {
        const headers = new Headers(result.headers);
        headers.set('cache-control', `public, max-age=${(isMatches ? MATCH_STALE_MS : FRESH_MS) / 1000}`);
        headers.set('x-tv96-cached-at', String(platform.now()));
        // Encode the normalized JSON once for both outputs, avoiding stream teeing.
        ctx.waitUntil(cache.put(cacheKey, new Response(result.body, { status, headers })).catch(() => {}));
        return asResponse(result);
    }
    if (isMatches && result && status >= 500) {
        const record = { status, body: result.json, unavailable };
        ctx.waitUntil(cache.put(retryKey.href, Response.json(record, {
            headers: { 'cache-control': 'public, max-age=60' }
        })).catch(() => {}));
    }
    if (isMatches && stored && age >= 0 && age <= MATCH_STALE_MS && status >= 500) {
        const data = await stored.json();
        return Response.json({
            ...data,
            stale: true,
            availableCompetitions: [],
            unavailableCompetitions: unavailable
        }, { headers: { 'cache-control': 'no-store' } });
    }
    return recentFailure
        ? Response.json(recentFailure.body, { status, headers: { 'cache-control': 'no-store', 'retry-after': '60' } })
        : asResponse(result);
}

export function createWorker(platform) {
    return {
        async fetch(request, env, ctx) {
            const url = new URL(request.url);
            const path = url.pathname.replace(/\/$/, '') || '/';
            if (path === '/api/matches' || path === '/api/standings') {
                url.pathname = path;
                return serveData(request, url, env, ctx, platform);
            }
            const retired = path.match(/^\/articles\/(8|20|25)(?:\.html)?$/);
            if (retired || ['/article-template', '/article-template.html', '/api/article-redirect'].includes(path)) {
                return asResponse(await invoke(articleRedirect, request.method, { id: retired?.[1] ?? queryValue(url, 'id') }));
            }
            if (path === verificationFile) {
                if (!['GET', 'HEAD'].includes(request.method)) {
                    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
                }
                return new Response(request.method === 'HEAD' ? null : 'google-site-verification: ' + verificationFile.slice(1),
                    { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex' } });
            }
            if (path === verificationFile.slice(0, -5)) {
                return new Response(null, { status: 308, headers: { location: verificationFile } });
            }
            return env.ASSETS.fetch(request);
        }
    };
}

export default createWorker({
    get cache() { return caches.default; },
    fetch: (...args) => fetch(...args),
    now: () => Date.now()
});
