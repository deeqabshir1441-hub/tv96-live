# Read-only account preflight. Run with a scoped token already in the process environment.
[CmdletBinding()]
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{32}$')][string]$AccountId)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:CLOUDFLARE_API_TOKEN)) {
    throw 'Set the scoped token in this PowerShell process using a masked prompt.'
}
$base = 'https://api.cloudflare.com/client/v4'
$account = "/accounts/$AccountId"
$scriptName = 'tv96-live-staging'
$worker = "$account/workers/scripts/$scriptName"
$authorization = @{ Authorization = 'Bearer ' + $env:CLOUDFLARE_API_TOKEN }

function Get-CloudflareReadOnly([string]$Path) {
    try {
        $response = Invoke-RestMethod -Method Get -Uri ($base + $Path) -Headers $authorization
    } catch {
        $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'unavailable' }
        throw "Cloudflare GET failed ($status) for $Path"
    }
    if (-not $response.success) { throw "Cloudflare GET returned an unsuccessful envelope for $Path" }
    return $response
}

function Get-CloudflarePages([string]$Path) {
    $join = if ($Path.Contains('?')) { '&' } else { '?' }
    $page = 1
    do {
        $response = Get-CloudflareReadOnly ($Path + $join + "page=$page&per_page=50")
        $response.result
        $page++
    } while ($response.result_info.total_pages -ge $page)
}

$hostSettings = (Get-CloudflareReadOnly "$worker/subdomain").result
$deployments = (Get-CloudflareReadOnly "$worker/deployments").result
$settings = (Get-CloudflareReadOnly "$worker/settings").result
$secrets = @((Get-CloudflareReadOnly "$worker/secrets").result | Select-Object name, type)
$scripts = @(Get-CloudflarePages "$account/workers/scripts" | Where-Object { $_.id -eq $scriptName })
$namespaces = @(Get-CloudflarePages "$account/workers/durable_objects/namespaces" |
    Where-Object { $_.script -eq $scriptName } | Select-Object id, script, class, use_sqlite)
$domains = @(Get-CloudflarePages "$account/workers/domains" |
    Where-Object { $_.service -eq $scriptName } | Select-Object hostname, service, environment)
$zones = @(Get-CloudflarePages "/zones?account.id=$AccountId")
$routes = @(foreach ($zone in $zones) {
    (Get-CloudflareReadOnly ("/zones/" + $zone.id + '/workers/routes')).result |
        Where-Object { $_.script -eq $scriptName } | Select-Object pattern, script
})

[pscustomobject]@{
    Worker = $scriptName
    WorkersDev = $hostSettings.enabled
    PreviewUrls = $hostSettings.previews_enabled
    LatestDeployments = @($deployments.deployments | Sort-Object created_on -Descending |
        Select-Object -First 1 id, created_on, versions)
    SecretBindingNames = $secrets
    CoordinatorBinding = @($settings.bindings | Where-Object { $_.name -eq 'PROVIDER_COORDINATOR' } |
        Select-Object name, type, class_name, script_name, namespace_id)
    ReportedMigrationTag = @($scripts | Select-Object -ExpandProperty migration_tag -ErrorAction SilentlyContinue)
    DurableObjectNamespaces = $namespaces
    CustomDomains = $domains
    ZoneCountVisibleToToken = $zones.Count
    MatchingRoutesInVisibleZones = $routes
} | ConvertTo-Json -Depth 7
