import { createWorker } from './worker.mjs';
import { supportedLeague } from './provider-coordinator.mjs';
import { SportApiCoordinator } from './sportapi-coordinator.mjs';
import { transport } from './sportapi-transport.mjs';

const owner = 'tv96-live-production';
const objectName = 'sportapi:default';

function enabled(env) {
    return env.FOOTBALL_PROVIDER_MODE === 'live' && env.FOOTBALL_PROVIDER === 'sportapi' &&
        env.SPORTAPI_QUOTA_OWNER === owner && /^[0-6]$/.test(env.SPORTAPI_DEC14_CHECKS) &&
        typeof env.SPORTAPI_KEY === 'string' &&
        /^[\x21-\x7e]{12,512}$/.test(env.SPORTAPI_KEY);
}

// Last verified exclusive handover floor. Each period expires independently.
// Reconcile only raises counters, even after an eviction or a redeployment.
export function applyHandover(coordinator, additional = 0) {
    coordinator.reconcile(new Headers({
        'x-ratelimit-remaining': String(981 - additional),
        'x-ratelimit-reset': String(Date.UTC(2026, 11, 15) / 1000),
        'x-ratelimit-month-remaining': String(6981 - additional),
        'x-ratelimit-month-reset': String(Date.UTC(2027, 0, 1) / 1000)
    }));
}

export class FootballProvider {
    constructor(ctx, env) {
        if (!enabled(env) || ctx.id.name !== objectName) return;
        this.coordinator = new SportApiCoordinator(ctx.storage, {
            objectName, respond: transport(env.SPORTAPI_KEY, fetch)
        });
        applyHandover(this.coordinator, Number(env.SPORTAPI_DEC14_CHECKS));
    }

    async fetch(request) {
        if (!this.coordinator) return new Response(null, { status: 503 });
        const key = new URL(request.url).pathname.slice(1);
        if (request.method !== 'GET' || (key !== 'matches' && !supportedLeague(key)))
            return new Response(null, { status: 404 });
        return Response.json(await this.coordinator.get(key));
    }
}

const production = createWorker({
    now: Date.now,
    resolveSettings: () => ({ objectName, snapshotVersion: 'sportapi:production:v1' }),
    get cache() { return caches.default; }
});

export default {
    fetch(request, env, ctx) {
        return production.fetch(request, {
            ASSETS: env.ASSETS, PROVIDER_COORDINATOR: env.PROVIDER_COORDINATOR,
            FOOTBALL_PROVIDER_MODE: enabled(env) ? 'live' : 'maintenance'
        }, ctx);
    }
};
