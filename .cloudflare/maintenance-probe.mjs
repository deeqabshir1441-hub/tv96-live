const headers = {
    'cache-control': 'private, no-store',
    'x-robots-tag': 'noindex, nofollow, noarchive',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff'
};
const targets = new Map([
    ['/api/matches', 'https://www.tv96live.org/api/matches'],
    ['/api/standings?league=PL', 'https://www.tv96live.org/api/standings?league=PL']
]);

function probeResponse(status, extra, state, requestId, requestTarget) {
    return new Response(null, {
        status,
        headers: {
            ...headers, ...extra, 'x-tv96-probe-state': state,
            ...(requestId ? { 'x-tv96-probe-request': requestId, 'x-tv96-probe-target': requestTarget } : {})
        }
    });
}

async function authenticated(header, verifier) {
    const encoded = /^Basic ([A-Za-z0-9+/]{100})$/i.exec(header ?? '')?.[1];
    if (!encoded) return false;
    const credential = atob(encoded);
    if (!/^tv96-probe:[0-9a-f]{64}$/.test(credential) || btoa(credential) !== encoded) return false;
    const expected = Uint8Array.from(verifier.match(/../g), pair => parseInt(pair, 16));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential));
    return crypto.subtle.timingSafeEqual(digest, expected);
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const suppliedId = request.headers.get('x-tv96-probe-request');
        const requestId = /^[0-9a-f]{32}$/.test(suppliedId ?? '') ? suppliedId : null;
        const route = url.pathname + url.search;
        // Report only known test targets, never reflect arbitrary query data.
        const requestTarget = targets.has(route) || route === '/watch-live' ||
            route === '/api/standings?league=CL' ? route : 'unrecognized';
        const reply = (status, extra = {}, state = 'reply') =>
            probeResponse(status, extra, state, requestId, requestTarget);
        if (url.protocol !== 'https:') return reply(403);
        const verifier = env.PROBE_BASIC_VERIFIER;
        if (typeof verifier !== 'string' || !/^[0-9a-f]{64}$/.test(verifier)) {
            return reply(503, {}, 'verifier-unavailable');
        }
        try {
            if (!await authenticated(request.headers.get('authorization'), verifier)) {
                return reply(401, { 'www-authenticate': 'Basic realm="TV96 maintenance probe"' });
            }
        } catch {
            return reply(502, {}, 'authentication-error');
        }
        if (!['GET', 'HEAD'].includes(request.method)) return reply(405, { allow: 'GET, HEAD' });
        if (request.method === 'HEAD' && url.pathname === '/_phase5c-ready' && !url.search) {
            // Authenticate the deployed verifier without calling the production binding.
            return reply(204, {}, 'ready');
        }
        const target = targets.get(route);
        if (!target) return reply(404);

        try {
            const result = await env.PRODUCTION.fetch(new Request(target, {
                // HEAD cannot initiate a live football refresh in the target Worker.
                method: 'HEAD', redirect: 'manual'
            }));
            await result.body?.cancel();
            const retry = result.headers.get('retry-after');
            if (result.status !== 503 || retry !== '300' ||
                result.headers.get('cache-control') !== 'no-store') {
                return reply(502, { 'x-tv96-upstream-status': String(result.status) }, 'maintenance-response-mismatch');
            }
            return reply(503, { 'retry-after': retry, 'x-tv96-maintenance-probe': 'verified' });
        } catch {
            return reply(502, {}, 'service-binding-error');
        }
    }
};
