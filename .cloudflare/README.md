# TV96 Live on Cloudflare Workers

The migration runs locally and retains the Vercel production configuration.
Use Node.js 24 and run these commands from the repository root.

```powershell
npm ci --prefix .cloudflare
npm run test --prefix .cloudflare
npm run benchmark --prefix .cloudflare
npm run dev --prefix .cloudflare
```

The build uses an explicit allowlist and writes to the ignored
`.cloudflare/public/` directory. Tests mock football-data.org and do not
require or read the real football API token. The benchmark measures the local
workerd process, including runtime overhead. It does not measure Cloudflare
edge billing CPU or per-invocation tail latency.

`FOOTBALL_DATA_TOKEN` is declared as a required Worker secret. An approved
future Cloudflare deployment needs the real value entered as an encrypted
secret through Cloudflare. Keep the value outside configuration and public
assets. Wrangler development is local. The configuration disables workers.dev
and public Preview URLs and declares no production routes or custom domains.

Static articles and legal pages stay on the assets path. The Worker handles
football APIs, legacy article lookups and the exact Google verification URL.
Football responses use an edge cache in front of the SQLite-backed
`FootballProvider` Durable Object. The Worker uses one fixed object name
within each environment's namespace. The staging and production Wrangler
configurations each declare a local binding and a `new_sqlite_classes`
migration. Neither binding points to a different script. Keep the staging
authentication gate and production asset bypass when updating these files.

The coordinator stores one fixture snapshot for the Nairobi date window,
one standings snapshot per supported league, and one calculated results
snapshot per league when the season is known. It shares refreshes for the
same key and records each outbound attempt in SQLite before fetching, with
a maximum of eight attempts in a rolling minute. The budget includes
failed requests and the secondary standings results call. One slot is
held for fixtures when a secondary call would otherwise fill the budget.
The provider's published Free plan allows ten calls per minute. The cap
only covers callers using this object. Confirm the account's quota scope
and domain authorization before running Cloudflare alongside Vercel,
staging, or other clients. Use mocks for local runs and avoid sharing a
real production quota with staging.

Fixture snapshots are fresh for 60 seconds and usable as same-day stale
data for up to three minutes. Standings snapshots are fresh for five
minutes and usable as stale for up to 30 minutes, subject to season
checks. A result for a known season can back the calculated table for 15
minutes. A missing table or a failed fallback cannot create a fresh
calculated table. Provider 429 responses establish a shared cooldown
using both forms of `Retry-After` and exponential backoff. Stale and error
responses use `no-store` in browsers and include retry timing when
applicable. Keep production asset bypass enabled. Cache hits on API
routes still count as Worker requests. Monitor Durable Object requests,
storage operations, provider 429s, and both execution paths separately.

The browser polls visible fixture views once a minute during live or
near-kickoff periods and every three minutes in quiet periods. Standings
polls once every five minutes and makes no fixtures requests. Hidden
tabs pause their timers and resume with at most one due request. The
provider attribution is visible on Home, Fixtures, Standings, and the
News fixtures widget.

### Rollback

Keep the original Vercel configuration and the previous known-good
Cloudflare version available until rollout is verified. If coordination
fails after an approved launch, use the prepared hosting rollback or a
coordinator-compatible Cloudflare version that serves bounded snapshots
or returns maintenance responses. Avoid simultaneously restoring direct
Cloudflare polling and Vercel polling on one quota. Preserve the applied
SQLite migration and storage. A configuration that predates the migration
should not be redeployed to remove or rename the class. Check routing,
staging isolation, cache response labels, and provider call volume after
any rollback.

Before release, verify real provider authorization for all six standings
competitions, Worker CPU and request usage at the intended traffic level,
packaged assets, protected staging access, canonical redirects, ad-free
states, and a browser upgrade from the current production service worker.

## Protected staging

Build with `npm run build:staging --prefix .cloudflare` and use
`wrangler.staging.jsonc` for the separate `tv96-live-staging` Worker.
Production and staging have separate output directories. Staging removes
advertising loaders, Umami, and service-worker registration from generated
HTML. It also applies a CSP that blocks advertising scripts, frames and
connections, serves a crawl-denying robots.txt, and adds noindex and private
no-store headers on every response returned by the Worker.

The staging Worker checks HTTP Basic credentials on every HTTPS request,
including static assets, before it calls the site handler. An insecure
request is denied without an authentication challenge. An absent or invalid
verifier leaves staging unavailable. The auth header is removed before
dispatch to the site. Use the username `tv96-staging` and a unique password
of 64 lowercase hexadecimal characters generated with a password manager's
random generator. Use a password manager to store and share it with the
authorized testers. Basic authentication prompts in the browser and does
not provide a reliable app-level logout. Rotate the password and verifier
to revoke it.

Both hosted URL switches are off and no custom routes are declared.
Do not run the provisioning steps until separately authorized. For a new
account with no Workers, provision the separate `tv96-live-staging` Worker
with a placeholder containing no site data or secrets. Disable its
workers.dev and Version URLs before uploading TV96 Live. Use the Workers
Free plan.

For an authorized secret update on the existing staging Worker, run the
following in PowerShell from the repository root. It uses masked prompts
and pipes both bindings to Wrangler without printing them, putting them
in command arguments, or writing them to files. Run it without shell
tracing or CLI debug logging. The password itself stays in the password
manager. Only the SHA-256 verifier of the exact username/password
pair is uploaded for authentication.

```powershell
& {
    $tv96Password = Read-Host 'Staging password (64 lowercase hex characters)' -AsSecureString
    $tv96Token = Read-Host 'Football data token for staging' -AsSecureString
    $tv96Sha = [Security.Cryptography.SHA256]::Create()
    try {
        $tv96PasswordText = [Net.NetworkCredential]::new('', $tv96Password).Password
        if ($tv96PasswordText -cnotmatch '^[a-f0-9]{64}$') {
            throw 'Expected 64 lowercase hexadecimal characters'
        }
        $tv96TokenText = [Net.NetworkCredential]::new('', $tv96Token).Password
        if ([string]::IsNullOrWhiteSpace($tv96TokenText)) { throw 'Football data token is required' }
        $tv96Bytes = [Text.Encoding]::UTF8.GetBytes('tv96-staging:' + $tv96PasswordText)
        $tv96Digest = $tv96Sha.ComputeHash($tv96Bytes)
        @{
            STAGING_BASIC_VERIFIER = [BitConverter]::ToString($tv96Digest).Replace('-', '').ToLowerInvariant()
            FOOTBALL_DATA_TOKEN = $tv96TokenText
        } | ConvertTo-Json -Compress |
            node .cloudflare/node_modules/wrangler/bin/wrangler.js versions secret bulk --config .cloudflare/wrangler.staging.jsonc
        if ($LASTEXITCODE) { throw 'Staging secret upload failed' }
    } finally {
        if ($tv96Bytes) { [Array]::Clear($tv96Bytes, 0, $tv96Bytes.Length) }
        $tv96Sha.Dispose()
        $tv96Password.Dispose()
        $tv96Token.Dispose()
    }
}
```

The version-only command creates a Worker version without activating it.
Confirm the target is `tv96-live-staging`. Keep both hosted URLs off while
uploading and verifying the final staging version has both required
bindings, the staged assets, and the Basic gate. After separate hostname
authorization, enable only the staging workers.dev URL with Version URLs
still off. Test from a fresh browser session before sharing the address.
Local HTTP loopback stays locked. Use the mock HTTPS workerd suite to test
authorized application behavior locally.

To profile the shared application code with Node/V8 sampling, run
`node .cloudflare/benchmark.mjs --profile`. The standard benchmark remains
a separate measurement of the local workerd process.
