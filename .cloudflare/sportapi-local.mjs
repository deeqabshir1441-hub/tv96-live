// Local dependency injection only. Never imported by the deployed Worker or its settings.
import { createWorker } from './worker.mjs';
import { SportApiCoordinator } from './sportapi-coordinator.mjs';

const objectName = 'sportapi:synthetic';
export class SportApiLab extends SportApiCoordinator {
    constructor(storage, { respond, now, syntheticIds }) {
        super(storage, { objectName, respond, now, mapping: syntheticIds });
    }

    attempt(path, init) {
        if (!path.startsWith('/')) return Promise.reject(new Error('Local routes only'));
        return super.attempt(path, init);
    }
}

// Exercise the existing Worker contract with a local binding. No Wrangler registration.
export function createSportApiLab(storage, options) {
    const lab = new SportApiLab(storage, options);
    const worker = createWorker({
        now: lab.now, resolveSettings: () => ({ objectName, snapshotVersion: lab.snapshotVersion }),
        cache: { async match() {}, async put() {} }
    });
    const env = { PROVIDER_COORDINATOR: {
        getByName(name) {
            if (name !== objectName) throw new Error('Wrong provider scope');
            return { fetch: async url => Response.json(await lab.get(new URL(url).pathname.slice(1))) };
        }
    } };
    return { lab, fetch: request => worker.fetch(request, env, { waitUntil() {} }) };
}
