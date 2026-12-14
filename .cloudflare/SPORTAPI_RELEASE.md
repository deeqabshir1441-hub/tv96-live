# SportAPI production release

Preparation only. Run commands from the repository root. Default builds retain maintenance. The explicit --sportapi package is live-capable. Never deploy it for a preview.

## Build and preflight

    $cfg = node .cloudflare/prepare-production-maintenance.cjs --sportapi
    $wr = '.cloudflare/node_modules/wrangler/bin/wrangler.js'
    node $wr deploy --config "$cfg" --keep-vars --dry-run

Use the reviewed package unchanged. Compare the SHA256SUMS.txt digest with the separately recorded value, then verify each file and reject extras in assets or worker. Rebuild and review if files change. Verify the production script tv96-live-production still serves www.tv96live.org/* exclusively with workers.dev and previews off. Require maintenance version 4afd85ea-f102-4019-9775-ea4c0f40a55d before handover, PROVIDER_COORDINATOR / FootballProvider, SQLite tag provider-v1 and namespace d776b89db4d145c097c4e79160d2be4c. Stop on drift. Retain rollback access and the original maintenance artifact.

## Optional genuine live verification, separate approval required

Before key transfer, use one dedicated owner-side session with all other consumers dormant. Keep the closed Phase 7.7 ledger untouched. Select one already known approved fixture during play. Prepare a separate masked-input helper with an exclusive persistent six-attempt journal and no automatic retries, redirects, browser polling or other endpoints. Do not run unless separately approved and the cap is implemented. Check remaining operational budgets first. Reserve and flush each attempt before sending, including failures and conditional reads.

Read only /fixtures/date/YYYY-MM-DD for the fixture's Europe/Berlin kickoff date. Stop immediately if no eligible provider-confirmed live fixture appears. Otherwise capture sanitized ID, state, nullable score, EAT timestamp, quota headers and ETag. Recheck the same date after at least six minutes, conditionally when possible. Stop once a genuine transition is observed or at six total attempts. A 304 validates reuse only. Stop on any authentication, entitlement, quota, schema or transport problem. Replay snapshots offline through the adapter and UI. Never infer a transition. Transfer all consumption, including failed attempts, into the handover floor and repeat release preparation if the floor changed.

## Exclusive handover after approval only

1. Verify the closed staging journal and no in-flight work. Stop local consumers and disable all other use. The two namespaces cannot coordinate independently. Enforce exclusivity by removing staging access first. Never use the client, Git, environment files, command arguments or reports for the key.
2. Run the following only after approval, then verify the active staging secret list excludes SPORTAPI_KEY and retains STAGING_BASIC_VERIFIER. Keep old versions inactive. Wait at least 65 seconds after propagation and the last in-flight completion. Stop on any uncertainty.

       node $wr secret delete SPORTAPI_KEY --config .cloudflare/wrangler.sportapi-staging.jsonc

3. Check provider dashboard usage and any cooldown without making an API call. The default package assumes 19 prior attempts on 14 December 2026 UTC. For the approved additional check on that UTC date, append --live-checks=N to the build command using the actual number of attempts from 0 through 6, including failures. Verify the generated SPORTAPI_DEC14_CHECKS value before handover. Rebuild and recheck hashes if it changes. Carry the higher of provider usage and all attempted sends per UTC period. If usage differs from the adjusted floor, stop, update applyHandover and tests, rebuild and reapprove. Wait out any cooldown. Never enable another consumer while production owns the secret.
4. With the maintenance wrapper still active, use Wrangler interactive masked input in a private console. Verify only the encrypted binding name and maintenance status on the resulting version. Recheck route and namespace before deploying.

       node $wr secret put SPORTAPI_KEY --name tv96-live-production
       node $wr deploy --config "$cfg" --keep-vars

5. Check active traffic, route, binding, quota owner and migration metadata. Public data requests now consume operational quota. Never send unbudgeted probes. The fixed Durable Object name owns all competition and date slices. Operational limits are eight rolling, 200 daily UTC, 6000 monthly UTC, protecting 1000 of 7000. No automatic provider fallback.

## Rollback

On route or namespace mismatch, unexpected consumption, data errors, licensing or security regression, halt activation or restore the maintenance version immediately. Do not edit routes or delete storage.

    node $wr rollback 4afd85ea-f102-4019-9775-ea4c0f40a55d --config "$cfg"

Verify maintenance at 100 percent, unchanged www route, namespace and tag, and maintenance responses on both APIs. Check the secret binding separately. Keep staging disabled and preserve all counters. If version rollback is unavailable use the retained verified route-aware maintenance package after checking its config, hashes and maintenance guard. Do not use the generic wrangler.jsonc or a live package for this fallback.
