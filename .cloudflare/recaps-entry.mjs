import production from './sportapi-production.mjs';
import { route, readRecaps } from './manual-recaps.mjs';
export { FootballProvider, applyHandover } from './sportapi-production.mjs';

export default {
    async fetch(request,env,ctx) {
        if (new URL(request.url).pathname !== route) return production.fetch(request,env,ctx);
        try {
            return await readRecaps(request,env.TV96_HIGHLIGHTS,ctx,caches.default);
        } catch {
            return Response.json([],{headers:{'Cache-Control':'no-store'}});
        }
    }
};
