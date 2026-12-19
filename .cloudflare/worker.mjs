import { loadResource } from './providers/service.mjs';
import { providerSettings } from './providers/settings.mjs';
import articleRedirect from '../api/article-redirect.js';

import { ProviderCoordinator, fixtureDay, supportedLeague, unavailable, withStale } from './provider-coordinator.mjs';

const verificationFile = '/googleae8e7d185b7c98c3.html';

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
    return { body, headers, status, json, method };
}

function asResponse({ body, headers, status, json, method }) {
    const payload = method === 'HEAD' ? null : json === undefined ? body : JSON.stringify(json);
    return new Response(payload, { headers, status });
}

function publicData(result, now) {
    const headers = { 'cache-control': result.freshUntil > now ? 'public, max-age=0' : 'no-store' };
    if (result.retryAt > now) headers['retry-after'] = String(Math.ceil((result.retryAt - now) / 1000));
    return Response.json(result.data, { status: result.status, headers });
}

async function serveData(request, url, env, ctx, platform) {
    const isMatches = url.pathname === '/api/matches';
    const league = queryValue(url, 'league');
    const normalized = typeof league === 'string' ? league.toUpperCase() : 'PL';
    if (request.method !== 'GET') {
        return new Response(request.method === 'HEAD' ? null : JSON.stringify({ error: 'Method not allowed' }),
            { status: 405, headers: { allow: 'GET', 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    if (!isMatches && (!supportedLeague(normalized) || Array.isArray(league))) {
        return Response.json({ error: 'Unsupported league' }, { status: 400, headers: { 'cache-control': 'no-store' } });
    }
    const settings = (platform.resolveSettings ?? providerSettings)(env, platform.allowMock === true);
    if (!settings) {
        return Response.json({ error: 'Football data is not configured' },
            { status: 500, headers: { 'cache-control': 'no-store' } });
    }

    const resource = isMatches ? 'matches' : normalized;
    const started = platform.now();
    const day = isMatches ? fixtureDay(started) : '';
    const cacheKey = new URL(url.pathname, url.origin);
    // Pre-expansion fixture aggregates omit cups even if they are still within TTL.
    cacheKey.searchParams.set(isMatches ? 'tv96-fixtures-v4' : 'tv96-cache-v3', settings.snapshotVersion + ':' + (day || resource));
    const entry = await platform.cache.match(cacheKey.href).catch(() => undefined);
    const now = platform.now();
    if (!day || day === fixtureDay(now)) {
        if (entry && Number(entry.headers.get('x-tv96-fresh-until')) > now) {
            return new Response(entry.body, { headers: {
                'content-type': 'application/json', 'cache-control': 'public, max-age=0'
            } });
        }
        const retryKey = cacheKey.href + '&backoff=1';
        const deferred = await platform.cache.match(retryKey).catch(() => undefined);
        const cooldown = await deferred?.json().catch(() => undefined);
        const checked = platform.now();
        if (cooldown?.retryAt > checked && (!cooldown.staleUntil || cooldown.staleUntil > checked) &&
            (!day || day === fixtureDay(checked))) {
            return publicData(cooldown, checked);
        }
    }

    let record;
    try {
        const coordinator = env.PROVIDER_COORDINATOR.getByName(settings.objectName);
        const response = await coordinator.fetch('https://provider.internal/' + resource);
        if (!response.ok) throw new Error('Provider coordinator unavailable');
        record = await response.json();
    } catch {
        const completed = platform.now();
        const failure = unavailable(503, completed + 30_000);
        const snapshot = entry && (!day || day === fixtureDay(completed)) ? {
            staleUntil: Number(entry.headers.get('x-tv96-stale-until')),
            data: await entry.json().catch(() => undefined)
        } : undefined;
        if (snapshot && !snapshot.data) return publicData(failure, completed);
        return publicData(withStale(snapshot, failure, completed), completed);
    }

    const completed = platform.now();
    if (day && record.data.dates?.maanta && fixtureDay(completed) !== record.data.dates.maanta) {
        return publicData(unavailable(503, completed + 1000), completed);
    }
    if (day && day !== fixtureDay(completed)) {
        // A refresh can start on the next Nairobi day while the edge key still uses the old day.
        return publicData(record, completed);
    }
    const response = publicData(record, completed);
    if (record.freshUntil > completed) {
        const cached = new Response(response.clone().body, { headers: {
            'content-type': 'application/json',
            'x-tv96-fresh-until': String(record.freshUntil),
            'x-tv96-stale-until': String(record.staleUntil),
            'cache-control': 'public, max-age=' + Math.ceil((record.staleUntil - completed) / 1000)
        } });
        ctx.waitUntil(platform.cache.put(cacheKey.href, cached).catch(() => {}));
    } else if (record.retryAt > completed + 1000) {
        const seconds = Math.min(15, Math.floor((record.retryAt - completed) / 1000));
        ctx.waitUntil(platform.cache.put(cacheKey.href + '&backoff=1', Response.json(record, { headers: {
            'cache-control': 'public, max-age=' + seconds
        } })).catch(() => {}));
    }
    return response;
}

export function createProvider(storage, token, platform, settings = providerSettings({ FOOTBALL_DATA_TOKEN: token })) {
    return new ProviderCoordinator(storage, {
        ...platform, ...settings,
        load: (key, runtime) => loadResource(settings.adapter, key, runtime)
    });
}

function isMaintenance(env) {
    return env.FOOTBALL_PROVIDER_MODE !== undefined && env.FOOTBALL_PROVIDER_MODE !== 'live';
}

function maintenance(method) {
    const headers = { 'cache-control': 'no-store', 'retry-after': '300' };
    return method === 'HEAD' ? new Response(null, { status: 503, headers })
        : Response.json({ error: 'Football data is temporarily unavailable' }, { status: 503, headers });
}

export class FootballProvider {
    constructor(ctx, env) {
        if (isMaintenance(env)) return;
        const settings = providerSettings(env);
        if (!settings) return;
        this.coordinator = createProvider(ctx.storage, env.FOOTBALL_DATA_TOKEN, {
            now: Date.now, random: Math.random, fetch: (...args) => fetch(...args)
        }, settings);
    }

    async fetch(request) {
        const key = new URL(request.url).pathname.slice(1);
        if (request.method !== 'GET' || (key !== 'matches' && !supportedLeague(key))) {
            return new Response(null, { status: 404 });
        }
        if (!this.coordinator) return maintenance(request.method);
        return Response.json(await this.coordinator.get(key));
    }
}

export function createWorker(platform) {
    return {
        async fetch(request, env, ctx) {
            const url = new URL(request.url);
            const path = url.pathname.replace(/\/$/, '') || '/';
            // Direct requests for the error document must use the same body as missing pages.
            // Activation requires these paths to reach the Worker before static asset routing.
            if ((path === '/404' || path === '/404.html') && ['GET', 'HEAD'].includes(request.method)) {
                const page = await env.ASSETS.fetch(new Request(new URL('/404', url)));
                const headers = new Headers({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
                return new Response(request.method === 'HEAD' ? null : page.body, { status: 404, headers });
            }
            if (path === '/api/matches' || path === '/api/standings') {
                if (isMaintenance(env)) return maintenance(request.method);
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
    now: () => Date.now()
});
