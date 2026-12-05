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

Both hosted URL switches are off and no custom routes are declared. When
authorized, provision the separate staging Worker with its URLs off.
In **Workers & Pages > tv96-live-staging > Access**, require sign-in for
the whole Worker and allow only named testers. Avoid bypass or everyone
policies. Under **Zero Trust > Access controls > Applications**, open the
staging application and copy its Application Audience (AUD) from
**Additional settings**. On the staging Worker in **Settings > Variables
and Secrets**, set:

- `ACCESS_ISSUER` as a text variable with the HTTPS team issuer,
  such as `https://your-team.cloudflareaccess.com`, without a trailing slash.
- `ACCESS_AUD` as a text variable with the staging application's AUD.
- `FOOTBALL_DATA_TOKEN` with type **Secret**. Paste the real value only into
  the Cloudflare secret editor. Save it to the staging Worker with external
  URLs still off. Cloudflare's ordinary secret update can create and deploy
  a new Worker version, so carry out this step only after deployment approval.

For an authorized version-only secret update, use the pinned CLI from the
repository root and paste the value at its interactive prompt:

```powershell
node .cloudflare/node_modules/wrangler/bin/wrangler.js versions secret put FOOTBALL_DATA_TOKEN --config .cloudflare/wrangler.staging.jsonc
```

Confirm the staging Worker name in Wrangler before entering the token.
The version-only command creates a version without activating it. Keep the
token out of CLI arguments, terminal history, `vars`, files, and logs.
Enable only the approved staging hostname after Access and the Worker JWT
gate are ready. Check denial from a signed-out browser for HTML, assets and
APIs before sharing the staging URL. Verify signed-in noindex headers,
absence of ad traffic, and live credentials. Keep the production Worker,
nameservers, and Vercel settings out of this operation.

To profile the shared application code with Node/V8 sampling, run
`node .cloudflare/benchmark.mjs --profile`. The standard benchmark remains
a separate measurement of the local workerd process.
