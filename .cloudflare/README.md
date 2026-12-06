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
The fixture cache is keyed by the Nairobi day and standings by competition,
scoped to the serving Cloudflare location. Provider response errors are never
cached in browsers. Fixture refresh failure can serve explicitly marked stale
data from a recent successful result.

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
