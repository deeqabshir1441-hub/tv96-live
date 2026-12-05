import { createRemoteJWKSet, jwtVerify } from 'jose';
import worker from './worker.mjs';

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

let keyCache;
function remoteKeys(issuer) {
    if (keyCache?.issuer !== issuer) {
        keyCache = { issuer, resolve: createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), {
            timeoutDuration: 3000
        }) };
    }
    return keyCache.resolve;
}

export function createStagingWorker({ keySet = remoteKeys, application = worker } = {}) {
    return {
        async fetch(request, env, ctx) {
            const issuer = env.ACCESS_ISSUER;
            const audience = env.ACCESS_AUD;
            const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
            // Static Assets routes do not reliably forward ctx.access. Verify the
            // signed assertion instead of accepting a header as proof of identity.
            if (!assertion || !audience || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer ?? '')) {
                return new Response('Access required', { status: 403, headers: securityHeaders });
            }
            try {
                await jwtVerify(assertion, keySet(issuer), {
                    issuer, audience, algorithms: ['RS256'], requiredClaims: ['iss', 'aud', 'exp', 'sub']
                });
            } catch {
                return new Response('Access required', { status: 403, headers: securityHeaders });
            }
            try {
                const response = await application.fetch(request, env, ctx);
                const headers = new Headers(response.headers);
                for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
                return new Response(response.body, { status: response.status, headers });
            } catch {
                return new Response('Staging request failed', { status: 502, headers: securityHeaders });
            }
        }
    };
}

export default createStagingWorker();
