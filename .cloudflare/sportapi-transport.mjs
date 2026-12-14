import { leagues } from './providers/sportapi.mjs';
const tables = new Set(Object.values(leagues).map(id => '/standings/' + id));

export function transport(secret, send) {
    return async (path, { signal, headers }) => {
        if (!tables.has(path) && !/^\/fixtures\/date\/\d{4}-\d{2}-\d{2}$/.test(path))
            throw new Error('Unsupported SportAPI route');
        const outgoing = new Headers({ Accept: 'application/json', 'X-Api-Key': secret });
        const etag = headers?.['If-None-Match'];
        if (etag) outgoing.set('If-None-Match', etag);
        try {
            return await send('https://sportapi.ai/api' + path, {
                method: 'GET', headers: outgoing, signal, redirect: 'manual', cache: 'no-store'
            });
        } catch {
            // Do not propagate request objects, headers or upstream diagnostics.
            throw new Error('SportAPI transport unavailable');
        }
    };
}
