import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

const folder = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(folder);
export const read = file => fs.readFileSync(path.join(root, file), 'utf8');
export const secret = 'local-mock-value';
const production = JSON.parse(read('.cloudflare/wrangler.jsonc'));

export function makeRuntime(outbound, bindings = { FOOTBALL_DATA_TOKEN: secret }, config = production) {
    return new Miniflare({
        compatibilityDate: config.compatibility_date,
        modules: [
            { type: 'ESModule', path: path.join(folder, config.main) },
            ...(config.main === 'staging.mjs' ? [{ type: 'ESModule', path: path.join(folder, 'worker.mjs') }] : []),
            ...['matches', 'standings', 'article-redirect'].map(name => ({ type: 'ESModule', path: path.join(root, 'api', name + '.js') }))
        ],
        modulesRoot: root,
        bindings,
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
