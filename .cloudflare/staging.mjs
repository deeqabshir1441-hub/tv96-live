import worker from './worker.mjs';
export { FootballProvider } from './worker.mjs';

const securityHeaders = {
    'x-robots-tag': 'noindex, nofollow, noarchive',
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': [
        "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'none'",
        "frame-src 'none'", "worker-src 'none'", "connect-src 'self'",
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdn.tailwindcss.com",
        "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com",
        "font-src 'self' https://cdnjs.cloudflare.com",
        "img-src 'self' data: https://www.tv96live.org https://crests.football-data.org https://media.api-sports.io https://flagcdn.com https://editorial.uefa.com https://cdn.prod.website-files.com"
    ].join('; ')
};

const challenge = 'Basic realm="TV96 Live staging"';
const encoder = new TextEncoder();

function reject(request, status, message, extra = {}) {
    return new Response(request.method === 'HEAD' ? null : message, {
        status, headers: { ...securityHeaders, ...extra }
    });
}

function readCredential(header) {
    // The accepted payload is exactly tv96-staging: followed by 64 hex digits.
    // Bound decoding work and reject duplicate and non-canonical header values.
    const encoded = /^Basic ([A-Za-z0-9+/]{103}=)$/i.exec(header ?? '')?.[1];
    if (!encoded) return null;
    try {
        const credential = atob(encoded);
        return /^tv96-staging:[a-f0-9]{64}$/.test(credential) && btoa(credential) === encoded
            ? credential : null;
    } catch {
        return null;
    }
}

export function withStagingAuth(handler) {
    return { fetch: async (request, env, ctx) => {
        if (new URL(request.url).protocol !== 'https:') {
            return reject(request, 403, 'HTTPS required');
        }

        const verifier = env.STAGING_BASIC_VERIFIER;
        if (typeof verifier !== 'string' || !/^[a-f0-9]{64}$/.test(verifier)) {
            return reject(request, 503, 'Staging unavailable');
        }

        const credential = readCredential(request.headers.get('Authorization'));
        if (!credential) return reject(request, 401, 'Authentication required', { 'www-authenticate': challenge });

        try {
            const expected = Uint8Array.from(verifier.match(/../g), pair => parseInt(pair, 16));
            const actual = await crypto.subtle.digest('SHA-256', encoder.encode(credential));
            if (!crypto.subtle.timingSafeEqual(actual, expected)) {
                return reject(request, 401, 'Authentication required', { 'www-authenticate': challenge });
            }

            const upstreamHeaders = new Headers(request.headers);
            upstreamHeaders.delete('Authorization');
            const response = await handler.fetch(new Request(request, { headers: upstreamHeaders }), env, ctx);
            const headers = new Headers(response.headers);
            for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
            return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers });
        } catch {
            return reject(request, 502, 'Staging request failed');
        }
    } };
}

export default withStagingAuth(worker);
