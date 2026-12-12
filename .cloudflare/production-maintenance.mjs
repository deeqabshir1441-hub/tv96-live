import worker, { FootballProvider as BaseFootballProvider } from './worker.mjs';

// Artifact-level guard. A dashboard variable change cannot activate live traffic.
export class FootballProvider extends BaseFootballProvider {
    constructor(ctx) {
        super(ctx, { FOOTBALL_PROVIDER_MODE: 'maintenance' });
    }
}

export default {
    fetch(request, env, ctx) {
        return worker.fetch(request, { ASSETS: env.ASSETS, FOOTBALL_PROVIDER_MODE: 'maintenance' }, ctx);
    }
};
