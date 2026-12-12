import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { createProvider } from './worker.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(folder);
export const read = file => fs.readFileSync(path.join(root, file), 'utf8');
export const secret = 'local-mock-value';
const production = JSON.parse(read('.cloudflare/wrangler.jsonc'));

export function mockProviderStorage() {
    const values = new Map();
    return {
        kv: {
            get: key => structuredClone(values.get(key)),
            put: (key, value) => values.set(key, structuredClone(value)),
            delete: key => values.delete(key)
        },
        transactionSync: work => work(),
        sync: async () => {}
    };
}

export function mockProviderBinding(platform) {
    const provider = createProvider(mockProviderStorage(), secret, { random: () => 0, ...platform });
    return {
        getByName() {
            return { fetch: async url => Response.json(await provider.get(new URL(url).pathname.slice(1))) };
        }
    };
}

export function makeRuntime(outbound, bindings = { FOOTBALL_DATA_TOKEN: secret }, config = production, durableObjectsPersist) {
    return new Miniflare({
        compatibilityDate: config.compatibility_date,
        modules: [
            { type: 'ESModule', path: path.join(folder, config.main) },
            { type: 'ESModule', path: path.join(folder, 'provider-coordinator.mjs') },
            ...(config.main !== 'worker.mjs' ? [{ type: 'ESModule', path: path.join(folder, 'worker.mjs') }] : []),
            { type: 'ESModule', path: path.join(root, 'api', 'article-redirect.js') },
            ...fs.readdirSync(path.join(folder, 'providers')).map(name => ({ type: 'ESModule', path: path.join(folder, 'providers', name) }))
        ],
        modulesRoot: root,
        bindings,
        durableObjects: {
            PROVIDER_COORDINATOR: { className: 'FootballProvider', useSQLite: true }
        },
        durableObjectsPersist,
        fetchMock: outbound,
        assets: {
            directory: path.join(folder, config.assets.directory),
            binding: config.assets.binding,
            routerConfig: {
                has_user_worker: true,
                ...(config.assets.run_worker_first === true
                    ? { invoke_user_worker_ahead_of_assets: true }
                    : { static_routing: { user_worker: config.assets.run_worker_first } })
            },
            assetConfig: { html_handling: config.assets.html_handling, not_found_handling: config.assets.not_found_handling }
        }
    });
}
