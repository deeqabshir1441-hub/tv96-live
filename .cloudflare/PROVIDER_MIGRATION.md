# Provider migration and maintenance operations

The Cloudflare football service uses a normalized adapter interface under
`providers/`. Vercel handlers and the public frontend are unchanged. Explicit
live mode requires an explicit provider. Configurations that omit both values
retain the legacy local/staging Football-Data.org behavior. The maintenance
entry point ignores live settings and passes only the static-assets binding
and forced maintenance mode to the shared Worker.

## Provider configuration and quota

- `FOOTBALL_PROVIDER` selects either `football-data` or the test-injected
  `api-football-mock`. The latter is disabled in deployed Worker entry points,
  uses a reserved `.invalid` host, accepts no credential, and requires a
  four-digit synthetic season. API-Football endpoints, IDs, pagination, table
  layout, season availability, and market coverage are examples for mock tests.
  No live API-Football transport exists.
- Each deployment namespace supports one fixed account scope per provider.
  `FOOTBALL_PROVIDER_ACCOUNT` may be omitted or set to `default`. Other values
  fail validation. Credential rotation does not rename the object or reset
  its attempt journal.
- The rolling ceiling is 8 attempts per 60 seconds for each adapter. A lower
  positive `FOOTBALL_ROLLING_LIMIT` is allowed. The optional
  `FOOTBALL_DAILY_LIMIT` resets at 00:00 UTC. The mock defaults to 100 and
  rejects larger daily values. Football-Data.org has no daily default here.
  Its configurable daily limit cannot exceed 11,520, the mathematical upper
  bound implied by the rolling ceiling. This does not establish a provider
  entitlement. Set tighter approved budgets before live use. Daily accounting
  begins with the first reservation by this coordinator.
- Each page, calculated-results fetch, or later refresh attempt reserves quota
  transactionally and syncs SQLite before sending. No request-layer automatic
  retries or redirects. Cooldowns use numeric or HTTP-date Retry-After plus
  backoff. An interrupted or partial page sequence leaves the last good
  snapshot intact within its stale window.
- All edge and SQLite snapshots carry provider, account scope, and schema
  version. The mock also keys by season. The persisted quota scope is stable
  across schema changes. An adapter cutover cold-starts the feed cache. Legacy
  Football-Data.org fixture IDs stay unchanged and mock IDs have a distinct
  prefix. Grouped standings and any provider-specific reset window require
  explicit design before a live integration.
- Limits inside this Durable Object namespace cannot meter Vercel, other
  Worker namespaces, or other applications. Confirm the real scope and other
  callers before choosing a live allowance. An illustrative 100 requests/day
  can be used quickly if all six official tables refresh on five-minute
  intervals. Treat it as a budget, with no availability guarantee.

## Upstream limits and degraded feeds

| Resource | Maximum bytes read per response | Maximum rows |
| --- | ---: | ---: |
| Fixtures | 512 KiB | 512 across all pages |
| Standings | 128 KiB | 64 table rows |
| Completed results | 1 MiB | 768 |

The bounded reader checks streamed bytes even without Content-Length, cancels
on overflow, and checks the final length for identity responses. For encoded
responses it still caps delivered bytes, since the header can describe the
compressed length. The growable buffer bounds retained response bytes before
UTF-8 decoding and JSON parsing. JSON objects, normalized records and cached
results still require additional memory. Recheck CPU on representative
payloads before activating a live provider.

A malformed Football-Data.org row outside supported coverage is ignored.
Within coverage, invalid rows are dropped. A mixed response may show validated
fixtures as stale with a retry time, but cannot seed a fresh snapshot. A
previous usable snapshot takes priority. An all-malformed feed, inconsistent
result count, or incomplete pagination fails the refresh.

## Initial cache warming after separate approval

1. Keep the maintenance artifact active until the provider approves publication,
   the quota scope is confirmed, and all quota-sharing callers are accounted
   for. Verify the production SQLite namespace and preserve the existing
   attempt journal. Do not copy staging snapshots into production.
2. After approval for a future live rollout, keep public traffic detached and
   use a narrowly scoped, authenticated internal path to the normal API and
   coordinator. The HEAD-only maintenance probe is not a warming client.
   Use one sequential request lane, starting with fixtures. Then warm at most
   two standings competitions per rolling minute across the six competitions,
   leaving headroom for known fallback and retry attempts. Reduce that rate if
   the approved plan is more restrictive. Verify response age against the
   Nairobi fixture window and the standing's season and provenance.
3. Stop on 429, authentication errors, stale or incomplete data, a change in
   quota-sharing traffic, or failed freshness checks. Honor Retry-After.
   Recheck snapshots and request counts before opening traffic. Fixture
   snapshots stay fresh for only 60 seconds, so check fixtures again near
   cutover if the budget permits. The coordinator still enforces its quotas
   regardless of the operator schedule.

## Build and verify maintenance locally

From the repository root in Windows PowerShell:

```powershell
npm.cmd --prefix .cloudflare test
$cfg = node .cloudflare/prepare-production-maintenance.cjs
if ($LASTEXITCODE) { throw 'Maintenance artifact generation failed' }
$env:CLOUDFLARE_SEND_METRICS = 'false'
$dry = Join-Path $env:TEMP ('tv96-maintenance-dry-' + [guid]::NewGuid())
node .cloudflare/node_modules/wrangler/bin/wrangler.js deploy --config $cfg --dry-run --outdir $dry
if ($LASTEXITCODE) { throw 'Maintenance dry run failed' }
```

The generated package has a SHA-256 manifest, targets only
`tv96-live-production`, and contains no required provider secret declaration.
The local package declares only the existing www.tv96live.org/* route in the
tv96live.org zone. Preparation does not contact Cloudflare or change routes.
Keep workers.dev, preview URLs, custom domains and observability off. The production SQLite binding retains
`PROVIDER_COORDINATOR`, class `FootballProvider`, and migration tag
`provider-v1`. Confirm the live namespace ID and current migration history
before any separately approved activation. Use a forward maintenance
deployment for recovery and preserve the deployed namespace and approved host
attachments. A maintenance package cannot authorize data access.

## Separate protected maintenance probe

`wrangler.maintenance-probe.jsonc` is an isolated Worker config. Its two
hosted URL switches are disabled and it declares no routes, assets, or
production changes. Its sole Service Binding targets `tv96-live-production`.
The probe checks the two fixed maintenance paths, makes only downstream HEAD
requests, sends no client headers, and never returns a response body. It
accepts success only when the target returns 503, Retry-After 300, and
Cache-Control no-store. An approved test must verify that the active target
version handles HEAD without upstream access.

```powershell
$env:CLOUDFLARE_SEND_METRICS = 'false'
$dry = Join-Path $env:TEMP ('tv96-probe-dry-' + [guid]::NewGuid())
node .cloudflare/node_modules/wrangler/bin/wrangler.js deploy --config .cloudflare/wrangler.maintenance-probe.jsonc --dry-run --outdir $dry
if ($LASTEXITCODE) { throw 'Probe dry run failed' }
```

A hosted test requires separate approval for a temporary helper hostname and
a probe-only verifier. Configure the verifier through a masked prompt after
approval and leave provider secrets untouched. Test HTTPS enforcement, an
unauthenticated 401, wrong-password 401, 404 for other authenticated paths,
and verified 503 for both approved paths. Stop if the target differs from
the confirmed maintenance Worker or the response differs. Close the helper
host after testing. Keep production unaddressable throughout.

## Vercel suspension recovery, December 12, 2026

The owner reported a Vercel suspension after Fast Data Transfer reached 101%
of the 100 GB allowance, with January 7, 2027 as the stated unpause date.
Restore the canonical `www.tv96live.org` host on Workers Free using the
existing `tv96-live-production` deployment
`a9f90e2a-eba7-4087-989b-1d3cc494ad93` at 100% traffic. Daniel's authorization
for real football data is pending. Keep the maintenance artifact, its
maintenance binding, and its lack of provider secrets in place.

### 1. Protected closeout complete

The owner reported PASS for all seven hosted tests, matching request
correlation and helper provenance, verified helper deletion, and a passing
production integrity check. The independent public homepage returned HTTP
402 with confirmed Vercel provenance. Use this result as cutover evidence.

### Public cutover completed December 12, 2026

- The owner confirmed that `www.tv96live.org/*` is attached to
  `tv96-live-production`; the production deployment remained unchanged.
  Both web records are proxied and retain their original targets.
- All 24 sitemap URLs returned HTTP 200. The canonical homepage returned
  HTTP 200 from Cloudflare with `CF-Cache-Status: HIT`. The owner verified
  the contents of `ads.txt` and `robots.txt`.
- The apex returned HTTP 302 over HTTP and HTTPS, preserving the path
  and query string. Both football endpoints returned HTTP 503 with
  `Retry-After: 300` and `Cache-Control: no-store`.
- Keep the existing maintenance deployment and provider requests disabled
  while Daniel's authorization is pending.
- Independent public checks confirmed the Google verification file returned
  HTTP 200 from Cloudflare with the exact verification body, `text/plain`,
  and `X-Robots-Tag: noindex`. Its extensionless form redirected with 308
  to the verification file. `/news.html` and `/articles/32.html` each
  returned 308 to the clean URL.
- The retired URLs `/watch-live`, `/watch-live.html?streaming=true`,
  `/watch-live1`, `/streams.js`, `/match-ids`, and `/match-ids.html`
  each returned HTTP 404.
- Chrome verified desktop navigation from Home to News to article 32
  and back to News. At 390 pixels, the mobile menu opened, closed on
  Escape, and reached Fixtures, Standings, and About. The sampled pages
  declared the expected HTTPS www canonical URLs. Shared CSS, navigation
  and editorial JavaScript, and the logo loaded with HTTP 200 and matching
  content types. The article's WebP decoded at 1200 pixels wide in Chrome,
  and the editorial fallback PNG returned HTTP 200 with `image/png`.
  The browser checks blocked site API and off-origin requests and bypassed
  the service worker.

The remaining sections document the recovery procedure and rollback.

### 2. Verify capacity and routing in the owner dashboard

Public DNS on December 12 returned Cloudflare nameservers, the `www` CNAME
`3a01652f2fdbcb9e.vercel-dns-017.com`, and the apex A record
`216.198.79.1`. Confirm authoritative DNS, proxy state, record IDs and TTLs
in the dashboard immediately before changing anything. Record the current
routes, redirect rules, and DNS settings for rollback. Check for more
specific routes, Access policies, WAF or redirect rules, and API caching
overrides. Verify edge TLS is active for both hostnames and any CAA policy
permits the certificate. Public MX lookup returned the five
`eforward[1-5].registrar-servers.com` targets with priorities 10, 10, 10,
15 and 20 respectively. Preserve the MX priorities
and all MX, SPF, DKIM, DMARC, TXT verification, CAA and mail-host records.
Before proxying the apex, check whether any mail client or alias uses it
as a mail server. Change only the proxy flags on the two reviewed web records.

In the owner dashboard, confirm the following immediately before cutover:

1. **Workers & Pages → tv96-live-production → Deployments.** The version
   above is still serving 100%. Check its maintenance variable, disabled
   workers.dev and previews, and absence of provider secrets.
2. **Account Workers usage.** Verify Workers Free and record aggregate
   script requests since 00:00 UTC (03:00 Nairobi). Subtract that total
   from 100,000 and compare with forecast script traffic through the
   next reset. Include API refreshes and bot traffic.
3. **Zone → SSL/TLS → Edge Certificates.** Confirm Active coverage of
   both hostnames. The Vercel response was reached over origin-side HTTPS.
   Cloudflare edge TLS needs a separate dashboard confirmation.
4. **Zone → DNS, Workers Routes, and Rules.** Confirm proxy status and
   absence of conflicting attachments, more specific routes, reverse
   redirects, crawler challenges, and API cache overrides. Check whether
   Cloudflare's managed robots.txt would alter the published crawl policy.
   Check apex
   redirect order and available Single Redirect quota.
5. **Existing access.** Use the owner dashboard for DNS, Workers Routes,
   and Single Redirects. The optional www API commands need existing
   Zone Read, DNS read access, DNS Write, and Workers Routes Write on
   this zone. An API-managed apex rule needs Single Redirect Edit.
   Use the owner dashboard if the scoped maintenance token lacks access.
   [Route permissions](https://developers.cloudflare.com/api/workers/routes/methods/create/)
   [DNS permissions](https://developers.cloudflare.com/api/dns/records/methods/edit/)
   [Redirect permissions](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/create-api/)

The workspace can verify public DNS lookups. Account usage, Cloudflare
certificate status, route conflicts, and exact grants still need dashboard
confirmation because the scoped token is absent from this process.

Workers Free allows 100,000 script requests per day across the account
(reset at midnight UTC), 10 ms CPU per invocation, 20,000 asset files per
version and 25 MiB per file. Direct static asset requests are free and
unlimited. The local recovery build has 62 packaged files with a largest
file of 2,330,655 bytes. The API and a few special paths run Worker code,
including Google verification, so check current shared daily usage and
spikes. At 100,000 invocations/day the average budget is about 1.16/second
across the account. Use previous request counts and path mix to estimate
headroom. The Vercel transfer total alone cannot establish request volume.
Watch API 429s, 5xxs, Cloudflare 1027 and Worker CPU errors during and after
cutover. Select **Fail closed** if the route form exposes the setting.
Fail-open behavior can send traffic back to suspended Vercel.
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
[Static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

### 3. Owner-approved cutover without a Worker deployment

Use an exact-host Worker route over the retained Vercel CNAME. This makes
rollback a route removal and proxy-state restoration. A Worker route
requires proxied DNS. A Worker Custom Domain would conflict with the
existing CNAME, so avoid deleting that record during urgent recovery.
[Worker routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)
[Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

After explicit owner approval for the route and proxy change, use an owner
dashboard session if the existing token lacks route or DNS access. In the
dashboard, choose the active `tv96live.org` zone, then **Workers Routes →
Add route**, pattern `www.tv96live.org/*`, Worker `tv96-live-production`.
Set only the existing `www` CNAME to **Proxied**. Try to add the route first.
If Cloudflare requires the proxied record before accepting the route,
toggle the proxy and add the route immediately. If route creation fails,
restore the previous proxy setting. Keep workers.dev and preview URLs off.

The equivalent PowerShell API operations follow. Execute only with the
existing permissions and the zone ID and CNAME record ID verified in the
dashboard. Run in the same session, one change at a time, and retain
`$createdRoute.result.id` for rollback. If a call times out, inspect the
dashboard before retrying. The DNS operation changes only the proxy flag.

```powershell
$zoneId = Read-Host 'Verified tv96live.org zone ID'
$wwwRecordId = Read-Host 'Verified www CNAME record ID'
if ($zoneId -notmatch '^[0-9a-f]{32}$' -or $wwwRecordId -notmatch '^[0-9a-f]{32}$' -or
    -not $env:CLOUDFLARE_API_TOKEN) { throw 'Verified IDs and scoped token are required.' }
$zoneApi = "https://api.cloudflare.com/client/v4/zones/$zoneId"
$cfHeaders = @{ Authorization = 'Bearer ' + $env:CLOUDFLARE_API_TOKEN }
$zone = Invoke-RestMethod -Method GET -Uri $zoneApi -Headers $cfHeaders
$before = Invoke-RestMethod -Method GET -Uri "$zoneApi/dns_records/$wwwRecordId" -Headers $cfHeaders
if (-not $zone.success -or $zone.result.name -cne 'tv96live.org' -or $zone.result.status -cne 'active' -or
    -not $before.success -or $before.result.type -cne 'CNAME' -or $before.result.name -cne 'www.tv96live.org' -or
    $before.result.content -cne '3a01652f2fdbcb9e.vercel-dns-017.com') { throw 'Zone or reviewed CNAME differs. Recheck the dashboard.' }
$createdRoute = Invoke-RestMethod -Method POST -Uri "$zoneApi/workers/routes" -Headers $cfHeaders -ContentType application/json -Body '{"pattern":"www.tv96live.org/*","script":"tv96-live-production"}'
if (-not $createdRoute.success -or -not $createdRoute.result.id) { throw 'Route creation not confirmed.' }
$proxied = Invoke-RestMethod -Method PATCH -Uri "$zoneApi/dns_records/$wwwRecordId" -Headers $cfHeaders -ContentType application/json -Body '{"proxied":true}'
if (-not $proxied.success -or -not $proxied.result.proxied) { throw 'Proxy activation not confirmed.' }
```

[Route API](https://developers.cloudflare.com/api/workers/routes/methods/create/)
[DNS edit API](https://developers.cloudflare.com/api/dns/records/methods/edit/)

After www passes the smoke check, restore the apex as a separately approved
part of the host cutover. In **Rules → Overview → Create rule → Redirect
Rule**, apply the apex-only **Single Redirect**, then proxy the existing
apex web record. If the rule editor requires proxied DNS first, proxy that
record and save the prepared rule immediately.
Match `http.host eq "tv96live.org"`, use dynamic target
`concat("https://www.tv96live.org", http.request.uri.path)`, preserve the
query string, and start with 302 to make rollback reversible. Verify HTTPS
and HTTP, then use a permanent redirect after owner confirmation.
[Single Redirect settings](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/settings/)

### 4. Prove public recovery and keep football disabled

In a fresh browser session and from a second network, open the canonical
homepage, exercise the mobile and desktop navigation, and visit an
editorial article. The following checks include all 24 sitemap URLs.
Confirm the sitemap's canonical host, robots crawl policy, ads.txt publisher
line and text/plain type, and the exact Google verification body. Check the
two football endpoints with HEAD only after verifying the deployment and
attachment. Both must return `503`, `Retry-After: 300`, and
`Cache-Control: no-store`. Confirm the production version is still at 100%.
Sample the apex redirect with a query after the apex step.

```powershell
$origin = 'https://www.tv96live.org'
$paths = @('/') + @([regex]::Matches((Get-Content sitemap.xml -Raw), '<loc>https://www\.tv96live\.org([^<]*)</loc>') | ForEach-Object { $_.Groups[1].Value })
$paths += '/site-header.js', '/site-chrome.css', '/sitemap.xml', '/robots.txt', '/ads.txt', '/googleae8e7d185b7c98c3.html'
$paths | Select-Object -Unique | ForEach-Object {
    $status = curl.exe -sS --max-time 15 -o NUL -w '%{http_code}' ($origin + $_)
    if ($LASTEXITCODE -ne 0 -or $status -ne '200') { throw "Public smoke failed for $_ (HTTP $status)." }
}
$publicSitemap = Invoke-WebRequest -UseBasicParsing -Uri "$origin/sitemap.xml" -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction Stop
$publicPaths = @([regex]::Matches($publicSitemap.Content, '<loc>([^<]+)</loc>') | ForEach-Object { $_.Groups[1].Value })
# The repository sitemap is the source for the exact canonical URL list.
$expectedUrls = @([regex]::Matches((Get-Content sitemap.xml -Raw), '<loc>([^<]+)</loc>') | ForEach-Object { $_.Groups[1].Value })
if (($publicPaths -join "`n") -cne ($expectedUrls -join "`n")) { throw 'Public sitemap URLs differ.' }
foreach ($file in @('robots.txt','ads.txt','googleae8e7d185b7c98c3.html')) {
    $reply = Invoke-WebRequest -UseBasicParsing -Uri "$origin/$file" -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction Stop
    $expected = if ($file.StartsWith('google')) { "google-site-verification: $file" } else { Get-Content -LiteralPath $file -Raw }
    if (($reply.Content.Trim() -replace "`r`n","`n") -cne ($expected.Trim() -replace "`r`n","`n")) { throw "Unexpected public body for $file." }
    if ($file -eq 'ads.txt' -and $reply.Headers['Content-Type'] -notmatch '^text/plain(?:;|$)') { throw 'Unexpected ads.txt content type.' }
}
foreach ($apiPath in @('/api/matches','/api/standings?league=PL')) {
    $headers = (curl.exe -sSI --max-time 15 ($origin + $apiPath)) -join "`n"
    if ($LASTEXITCODE -ne 0 -or $headers -notmatch '(?m)^HTTP/\S+ 503(?:\s|$)' -or
        $headers -notmatch '(?im)^Retry-After:\s*300\s*$' -or
        $headers -notmatch '(?im)^Cache-Control:\s*no-store\s*$') { throw "Maintenance response failed for $apiPath." }
}
```

After applying the apex redirect, verify both apex entry points resolve
to the canonical HTTPS URL with the path and query intact. Compare the
public MX targets and priorities with the pre-change snapshot.

```powershell
foreach ($scheme in @('http','https')) {
    $result = curl.exe -sSL --max-redirs 3 --max-time 15 -o NUL -w '%{http_code} %{url_effective}' ("${scheme}://tv96live.org/news?cutover=check")
    if ($LASTEXITCODE -ne 0 -or $result -cne '200 https://www.tv96live.org/news?cutover=check') { throw "Apex redirect failed for $scheme." }
}
Resolve-DnsName tv96live.org -Type MX -DnsOnly | Select-Object NameExchange,Preference
```

The existing maintenance API already says “Football data is temporarily
unavailable.” Use this public notice in a status update, or in the site UI
if the owner later approves a new deployment:

> Live fixtures, scores, and standings are temporarily unavailable.
> News and football guides are still available. For the latest scores and
> tables, check the official competition websites.

If TLS, routing, or the content smoke fails and a prompt correction is
unavailable, undo only the changes made during cutover. Disable the new
apex redirect and restore the old apex proxy state if changed. Remove the
new www route by its captured ID and restore the original www proxy state
in DNS. Rollback to suspended Vercel will **not restore public
availability**. If only the apex fails, roll back only the apex changes
and keep a healthy www route serving traffic.

```powershell
# Run only if this cutover changed the www proxy setting.
$restoreProxy = @{ proxied = [bool]$before.result.proxied } | ConvertTo-Json -Compress
Invoke-RestMethod -Method PATCH -Uri "$zoneApi/dns_records/$wwwRecordId" -Headers $cfHeaders -ContentType application/json -Body $restoreProxy
# Remove only the route created by this cutover.
Invoke-RestMethod -Method DELETE -Uri "$zoneApi/workers/routes/$($createdRoute.result.id)" -Headers $cfHeaders
```

### Final reviewed Git inventory

The inventory covers all 25 changed Cloudflare files on
`cloudflare-workers-migration` as reviewed after public cutover on
December 12, 2026. Keep the groups together for review so the runner has
its helper and the maintenance package has its Worker and provider modules.

- **Protected closeout and operations** — `.cloudflare/phase5c-maintenance-closeout.ps1`,
  `.cloudflare/maintenance-probe.mjs`, `.cloudflare/wrangler.maintenance-probe.jsonc`
  and this runbook.
- **Production maintenance and provider implementation** —
  `.cloudflare/build-assets.cjs`, `.cloudflare/worker.mjs`,
  `.cloudflare/provider-coordinator.mjs`,
  `.cloudflare/providers/{api-football-mock,football-data,service,settings,validation}.mjs`,
  `.cloudflare/prepare-production-maintenance.cjs` and
  `.cloudflare/production-maintenance.mjs`.
- **Local tools and tests** — `.cloudflare/package.json`,
  `.cloudflare/local-runtime.mjs`, `.cloudflare/provider-adapters.test.mjs`,
  `.cloudflare/phase5c-{benchmark-provider.mjs,benchmark.ps1,client.test.cjs,inspect.ps1,mock-provider.mjs,preparation.test.cjs,prepare.cjs,single-send.cs}`.
- The editorial image-rights inventory is independent and belongs in
  editorial review. Keep generated bundles, Wrangler state, credentials,
  and probe logs out of Git. Review with `git status --short --untracked-files=all`
  and `git diff --check`. The DNS cutover uses the existing deployment
  and has no Git prerequisite.
