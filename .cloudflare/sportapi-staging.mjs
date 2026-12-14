// Dedicated staging entry. The production maintenance package does not include this module.
import { createWorker } from './worker.mjs';
import { withStagingAuth } from './staging.mjs';
import { supportedLeague } from './provider-coordinator.mjs';
import { VerificationCoordinator } from './sportapi-phase77.mjs';
import { transport } from './sportapi-transport.mjs';
export { transport };

const owner = 'tv96-live-staging';
const objectName = 'sportapi:default';

function enabled(env) {
    return env.FOOTBALL_PROVIDER_MODE === 'live' && env.FOOTBALL_PROVIDER === 'sportapi' &&
        env.SPORTAPI_QUOTA_OWNER === owner && typeof env.SPORTAPI_KEY === 'string' &&
        /^[\x21-\x7e]{12,512}$/.test(env.SPORTAPI_KEY);
}

// Apply the owner's nine verification attempts only in the matching UTC periods.
// Any later activity must also be included in the handoff before enabling staging.
export function seedVerification(coordinator) {
    coordinator.reconcile(new Headers({
        'x-ratelimit-remaining': '991', 'x-ratelimit-reset': '1797292800',
        'x-ratelimit-month-remaining': '6991', 'x-ratelimit-month-reset': '1798761600'
    }));
}

export class FootballProvider {
    constructor(ctx, env) {
        if (!enabled(env) || ctx.id.name !== objectName) return;
        this.coordinator = new VerificationCoordinator(ctx.storage, {
            objectName, respond: transport(env.SPORTAPI_KEY, fetch)
        });
        seedVerification(this.coordinator);
    }

    async fetch(request) {
        if (!this.coordinator) return new Response(null, { status: 503 });
        const key = new URL(request.url).pathname.slice(1);
        if (request.method === 'GET' && key === 'verification') return Response.json(this.coordinator.report());
        if (request.method !== 'GET' || (key !== 'matches' && !supportedLeague(key)))
            return new Response(null, { status: 404 });
        return Response.json(await this.coordinator.get(key));
    }
}

// Keep authenticated staging reads out of the shared edge cache. The DO owns snapshots.
const staging = createWorker({
    now: Date.now,
    resolveSettings: () => ({ objectName, snapshotVersion: 'sportapi:staging:v2' }),
    cache: { async match() {}, async put() {} }
});

export default withStagingAuth({
    fetch(request, env, ctx) {
        if (new URL(request.url).pathname === '/api/phase77' && request.method === 'GET') {
            if (!enabled(env)) return Response.json({ enabled: false });
            return env.PROVIDER_COORDINATOR.getByName(objectName).fetch('https://provider.internal/verification');
        }
        // Explicitly remove all other provider choices and secrets from the public handler.
        return staging.fetch(request, {
            ASSETS: env.ASSETS, PROVIDER_COORDINATOR: env.PROVIDER_COORDINATOR,
            FOOTBALL_PROVIDER_MODE: enabled(env) ? 'live' : 'maintenance'
        }, ctx);
    }
});
