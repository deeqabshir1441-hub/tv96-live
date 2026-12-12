[CmdletBinding()]
param(
    [string]$AccountId = $env:CLOUDFLARE_ACCOUNT_ID,
    [switch]$PreflightOnly,
    [switch]$AllowDashboardVerification,
    [switch]$VercelSuspended
)

$ErrorActionPreference = 'Stop'
$production = 'tv96-live-production'
$staging = 'tv96-live-staging'
$helper = 'tv96-live-maintenance-probe'
$helperPath = "/workers/scripts/$helper"
$version = 'a9f90e2a-eba7-4087-989b-1d3cc494ad93'
$prodNamespace = 'd776b89db4d145c097c4e79160d2be4c'
$stageNamespace = '6ae155beb0414cd19d9136a492cdcc6b'
$markerName = 'TV96_CLOSEOUT_ID'
$marker = [guid]::NewGuid().ToString('N')
$temp = $null
$attempted = $false
$productionChecked = $false
$verdict = 'INCONCLUSIVE'
$phase = 'authentication and account preflight'
$problems = @()
$failedTests = @()
$dashboardVerified = @{}
$deniedChecks = @{}

function Require([bool]$condition, [string]$message) {
    if (-not $condition) { Stop-Closeout $message }
}

function Stop-Closeout([string]$message, [bool]$accessDenied = $false, [bool]$permissionDenied = $false) {
    $failure = [InvalidOperationException]::new($message)
    $failure.Data['CloseoutDiagnostic'] = $message
    $failure.Data['CloudflareAccessDenied'] = $accessDenied
    $failure.Data['CloudflarePermissionDenied'] = $permissionDenied
    throw $failure
}

function Stop-CfFailure([string]$request, [int]$status, $errors) {
    $codes = @($errors | ForEach-Object { [string]$_.code } |
        Where-Object { $_ -match '\A[0-9]{1,9}\z' })
    $accessDenied = $status -in @(401, 403) -or '10000' -in $codes
    $invalidToken = '6003' -in $codes -or '6111' -in $codes -or '9109' -in $codes
    $category = if ($status -ge 500 -or $status -eq 429) {
        'Cloudflare API error'
    } elseif ($invalidToken) {
        'Invalid token or authorization header'
    } elseif ($accessDenied -and $verifyingToken) {
        if ($accountTokenVerification) { 'Token verification denied (invalid token or account scope mismatch)' }
        else { 'Invalid token or token verification denied' }
    } elseif ($accessDenied) {
        'Insufficient permissions or token scope for this resource'
    } else {
        'Cloudflare API error'
    }
    $details = foreach ($item in @($errors | Select-Object -First 5)) {
        $code = [string]$item.code
        if ($code -notmatch '\A[0-9]{1,9}\z') { continue }
        # Only use the envelope's error messages. Strip credentials before truncating.
        $message = ([string]$item.message).Replace($token, '[redacted]')
        $message = $message -replace '(?i)\b(?:Bearer|Basic)\s+\S+', '[redacted]'
        $message = $message -replace '[A-Za-z0-9_+/=\-]{24,}', '[redacted]'
        $message = ($message -replace '[^\x20-\x7E]', ' ').Trim()
        if ($message.Length -gt 240) { $message = $message.Substring(0, 240) + '...' }
        "$code $message".Trim()
    }
    $diagnostic = "$category. Cloudflare $request"
    if ($status) { $diagnostic += " (HTTP $status)" }
    if ($details) { $diagnostic += '. ' + ($details -join ' / ') }
    Stop-Closeout $diagnostic $accessDenied ($status -eq 403 -and -not $invalidToken)
}

function Invoke-Cf([string]$method, [string]$path, $body = $null, [switch]$AllowMissing) {
    $safePath = ($path -split '\?', 2)[0] -replace '^/accounts/[^/]+', '/accounts/{account_id}' -replace '^/zones/[^/]+', '/zones/{zone_id}'
    $request = "$method $safePath"
    $arguments = @{
        Method = $method; Uri = $api + $path; Headers = $auth
        TimeoutSec = 20; MaximumRedirection = 0
    }
    if ($null -ne $body) {
        $arguments.ContentType = 'application/json'
        $arguments.Body = $body | ConvertTo-Json -Compress
    }
    try { $reply = Invoke-RestMethod @arguments } catch {
        $requestError = $_
        $response = $requestError.Exception.Response
        $status = if ($response) { [int]$response.StatusCode } else { 0 }
        if ($AllowMissing -and $status -eq 404) { return $null }
        if ($requestError.Exception -is [System.Management.Automation.ParameterBindingException] -or
            $requestError.Exception -is [PlatformNotSupportedException] -or
            $requestError.Exception.Status -eq [Net.WebExceptionStatus]::SecureChannelFailure) {
            Stop-Closeout "PowerShell compatibility error. The web cmdlet or TLS configuration could not issue Cloudflare $request."
        }
        $envelope = $null
        try {
            if ($requestError.ErrorDetails.Message) {
                $envelope = ConvertFrom-Json -InputObject $requestError.ErrorDetails.Message
            }
        } catch {
            # A proxy or transport failure may provide a body other than Cloudflare JSON.
        }
        Stop-CfFailure $request $status $envelope.errors
    }
    if ($reply.success -ne $true) { Stop-CfFailure $request 0 $reply.errors }
    return $reply
}

function Get-Cf([string]$path) {
    (Invoke-Cf GET "/accounts/$AccountId$path").result
}

function Get-CfPages([string]$path) {
    $join = if ($path.Contains('?')) { '&' } else { '?' }
    for ($page = 1; $page -le 100; $page++) {
        $reply = Invoke-Cf GET ($path + $join + "page=$page&per_page=50")
        $reply.result
        if ($reply.result_info.total_pages) {
            if ($page -ge $reply.result_info.total_pages) { return }
        } elseif (@($reply.result).Count -lt 50) { return }
    }
    throw 'Cloudflare pagination limit reached.'
}

function Confirm-CfCondition([string]$condition, [scriptblock]$check, [string]$key = $condition) {
    if ($dashboardVerified.ContainsKey($key)) { return }
    if (-not $deniedChecks.ContainsKey($key)) {
        try { & $check; return } catch {
            if (-not $AllowDashboardVerification -or -not $_.Exception.Data['CloudflarePermissionDenied']) { throw }
            $deniedChecks[$key] = $_.Exception.Data['CloseoutDiagnostic']
        }
    }
    Write-Host $deniedChecks[$key]
    Confirm-DashboardCondition $condition $key
}

function Confirm-DashboardCondition([string]$condition, [string]$key) {
    Write-Host "In the confirmed Cloudflare account, verify in the owner dashboard that $condition"
    Require ((Read-Host 'Type VERIFIED only if you confirmed this exact condition') -ceq 'VERIFIED') 'Owner dashboard verification was not confirmed.'
    $dashboardVerified[$key] = $true
    Write-Host "Owner dashboard verified that $condition"
}

function Test-NoAttachments([string]$name) {
    Confirm-CfCondition "$name has no custom domains." {
        $domains = @(Get-CfPages "/accounts/$AccountId/workers/domains" |
            Where-Object { $_.service -eq $name })
        Require ($domains.Count -eq 0) 'Unexpected custom domain.'
    }
    $zones = @(Confirm-CfCondition "tv96live.org is active and $name has no Worker routes in any zone of this account." {
        $visibleZones = @(Get-CfPages "/zones?account.id=$AccountId")
        Require (@($visibleZones | Where-Object { $_.name -eq 'tv96live.org' -and $_.status -eq 'active' -and $_.account.id -eq $AccountId }).Count -eq 1) 'Expected active zone is not visible.'
        $visibleZones
    })
    foreach ($zone in $zones) {
        Require ([string]$zone.id -match '\A[a-fA-F0-9]{32}\z') 'Invalid zone ID in the Cloudflare response.'
        Require ([string]$zone.name -match '\A[a-zA-Z0-9.-]{1,253}\z') 'Invalid zone name in the Cloudflare response.'
        Confirm-CfCondition "$name has no Worker routes in the $($zone.name) zone." {
            $routes = @((Invoke-Cf GET "/zones/$($zone.id)/workers/routes").result |
                Where-Object { $_.script -eq $name })
            Require ($routes.Count -eq 0) 'Unexpected Worker route.'
        } "$name/routes/$($zone.id)"
    }
}

function Test-ObservabilityOff([string]$name) {
    $condition = "$name has Observability, Workers Logs, Traces, real-time Issues, Agents observability and Logpush disabled and no Tail Workers configured."
    Confirm-CfCondition $condition {
        $telemetry = Get-Cf "/workers/scripts/$name/script-settings"
        $fields = @(
            'observability.enabled', 'observability.logs.enabled', 'observability.traces.enabled',
            'observability.issues.enabled', 'observability.agents.enabled', 'logpush', 'tail_consumers'
        )
        $unknown = @()
        $enabled = @()
        $invalid = @()
        $summary = foreach ($field in $fields) {
            $state = Get-TelemetryFieldState $telemetry $field
            "$field=$state"
            if ($state -eq 'true' -or $state -like 'configured (*)') {
                $enabled += "$field=$state"
            } elseif ($state -eq 'invalid type') {
                $invalid += $field
            } elseif ($state -ne 'false' -and $state -ne 'empty array') {
                $unknown += "$field=$state"
            }
        }
        Write-Host ("Telemetry for $name - " + ($summary -join ', '))
        Require ($enabled.Count -eq 0) ("Enabled telemetry on $name - " + ($enabled -join ', '))
        Require ($invalid.Count -eq 0) ("Invalid telemetry field type on $name - " + ($invalid -join ', '))
        if ($unknown.Count -gt 0) {
            $missing = $unknown -join ', '
            Require ([bool]$AllowDashboardVerification) "Incomplete telemetry settings on $name - $missing. Owner dashboard verification is required."
            $key = "$name/telemetry/$missing"
            if (-not $dashboardVerified.ContainsKey($key)) {
                Confirm-DashboardCondition $condition $key
            }
        }
    }
}

function Get-TelemetryFieldState($value, [string]$field) {
    foreach ($part in ($field -split '\.')) {
        if ($null -eq $value) { return 'null' }
        if ($value -isnot [pscustomobject]) { return 'invalid type' }
        $property = $value.PSObject.Properties[$part]
        if ($null -eq $property) { return 'absent' }
        $value = $property.Value
    }
    if ($null -eq $value) { return 'null' }
    if ($field -eq 'tail_consumers') {
        if ($value -isnot [array]) { return 'invalid type' }
        if ($value.Count -eq 0) { return 'empty array' }
        return "configured ($($value.Count))"
    }
    if ($value -isnot [bool]) { return 'invalid type' }
    if ($value) { return 'true' }
    return 'false'
}

function Test-LocalHelperConfig([string]$directory) {
    Require ($null -ne (Get-Command node -CommandType Application -ErrorAction SilentlyContinue)) 'Node.js is required for helper provisioning.'
    Require (Test-Path -LiteralPath $cli -PathType Leaf) 'The pinned Wrangler executable is missing.'
    try {
        $package = Get-Content -LiteralPath (Join-Path $directory 'node_modules/wrangler/package.json') -Raw | ConvertFrom-Json
        $config = Get-Content -LiteralPath (Join-Path $directory 'wrangler.maintenance-probe.jsonc') -Raw | ConvertFrom-Json
    } catch {
        Stop-Closeout 'Could not read the local Wrangler package metadata or maintenance probe configuration as JSON.'
    }
    Require ($package.version -eq '4.171.0') 'Pinned Wrangler 4.171.0 is required.'
    Require ($config.name -eq $helper -and $config.main -eq 'maintenance-probe.mjs' -and $config.workers_dev -eq $false -and
        $config.preview_urls -eq $false -and $config.observability.enabled -eq $false -and
        -not $config.routes -and -not $config.route -and -not $config.env -and -not $config.assets -and
        -not $config.durable_objects -and -not $config.migrations -and -not $config.triggers -and
        @($config.services).Count -eq 1 -and $config.services[0].binding -eq 'PRODUCTION' -and
        $config.services[0].service -eq $production -and -not $config.services[0].environment -and
        -not $config.services[0].entrypoint) 'Unexpected helper configuration.'
    Require (Test-Path -LiteralPath $probeSource -PathType Leaf) 'The reviewed helper source file is missing.'
    Require ((Get-FileHash -LiteralPath $probeSource -Algorithm SHA256).Hash -eq
        '5BD84F15C563BB8826D76202252D618B90ABBD2C8B487DB55F5CA98B347B73D1') 'Reviewed helper source checksum mismatch.'
    return $config
}

function Test-Production {
    $path = "/workers/scripts/$production"
    Confirm-CfCondition "$production serves exactly one version, $version, at 100% traffic." {
        $current = (Get-Cf "$path/deployments").deployments |
            Sort-Object created_on -Descending | Select-Object -First 1
        $versions = @($current.versions | Where-Object { $_ })
        Require ($versions.Count -eq 1 -and $versions[0].version_id -eq $version -and
            $versions[0].percentage -eq 100) 'Production version or traffic mismatch.'
    }
    Confirm-CfCondition "$production has both workers.dev and preview URLs disabled." {
        $hosts = Get-Cf "$path/subdomain"
        Require ($hosts.enabled -eq $false -and $hosts.previews_enabled -eq $false) 'Production hosted URLs are not confirmed off.'
    }
    Confirm-CfCondition "$production has exactly one plain-text FOOTBALL_PROVIDER_MODE binding set to maintenance and exactly one PROVIDER_COORDINATOR Durable Object binding to its own FootballProvider namespace ($prodNamespace)." {
        $settings = Get-Cf "$path/settings"
        $mode = @($settings.bindings | Where-Object { $_.name -eq 'FOOTBALL_PROVIDER_MODE' })
        $binding = @($settings.bindings | Where-Object { $_.name -eq 'PROVIDER_COORDINATOR' })
        Require ($mode.Count -eq 1 -and $mode[0].type -eq 'plain_text' -and $mode[0].text -eq 'maintenance') 'Production mode mismatch.'
        Require ($binding.Count -eq 1 -and $binding[0].type -eq 'durable_object_namespace' -and
            $binding[0].class_name -eq 'FootballProvider' -and
            (-not $binding[0].script_name -or $binding[0].script_name -eq $production) -and
            (-not $binding[0].namespace_id -or $binding[0].namespace_id -eq $prodNamespace)) 'Production coordinator binding mismatch.'
    }
    Confirm-CfCondition "$production has no secret bindings." {
        Require (@(Get-Cf "$path/secrets" | Where-Object { $_ }).Count -eq 0) 'Unexpected production secret binding.'
    }
    Confirm-CfCondition "$production has migration tag provider-v1." {
        $script = @(Get-CfPages "/accounts/$AccountId/workers/scripts" | Where-Object { $_.id -eq $production })
        Require ($script.Count -eq 1 -and $script[0].migration_tag -eq 'provider-v1') 'Production migration tag mismatch.'
    }
    Confirm-CfCondition "$production and $staging each have one SQLite FootballProvider namespace, with IDs $prodNamespace and $stageNamespace respectively." {
        $spaces = @(Get-CfPages "/accounts/$AccountId/workers/durable_objects/namespaces" |
            Where-Object { $_.class -eq 'FootballProvider' })
        foreach ($target in @(@{ name = $production; id = $prodNamespace }, @{ name = $staging; id = $stageNamespace })) {
            $space = @($spaces | Where-Object { $_.script -eq $target.name })
            Require ($space.Count -eq 1 -and $space[0].id -eq $target.id -and $space[0].use_sqlite -eq $true) 'SQLite namespace mismatch.'
        }
    }
    Test-NoAttachments $production
    Test-ObservabilityOff $production
}

function Get-Helper {
    $reply = Invoke-Cf GET "/accounts/$AccountId$helperPath/settings" -AllowMissing
    if ($null -eq $reply) { return $null }
    Require ($reply.result -is [pscustomobject]) 'Helper lookup succeeded without returning a settings object.'
    return $reply.result
}

function Assert-OwnedHelper($settings) {
    $ownership = @($settings.bindings | Where-Object { $_.name -eq $markerName })
    Require ($ownership.Count -eq 1 -and $ownership[0].type -eq 'plain_text' -and
        $ownership[0].text -eq $marker) 'Helper ownership cannot be confirmed. No deletion attempted.'
}

function Set-HelperHost([bool]$enabled) {
    Assert-OwnedHelper (Get-Helper)
    $null = Invoke-Cf POST "/accounts/$AccountId$helperPath/subdomain" @{
        enabled = $enabled; previews_enabled = $false
    }
    $state = Get-Cf "$helperPath/subdomain"
    Require ($state.enabled -eq $enabled -and $state.previews_enabled -eq $false) 'Helper hostname state mismatch.'
}

function Invoke-Wrangler([string[]]$arguments, [string]$inputValue) {
    # Capture CLI diagnostics without emitting possible headers, binding values or raw API errors.
    $prior = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        if ($inputValue) { $output = @($inputValue | & node $cli @arguments 2>&1) }
        else { $output = @(& node $cli @arguments 2>&1) }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $prior }
    Require ($code -eq 0 -and -not ($output -match 'payment method|billing information|paid subscription|upgrade (?:your|to)')) 'Wrangler failed or requested billing. No retry.'
}

function Get-Http([uri]$uri, [string]$method, [string]$basic, [int]$timeoutMs = 10000, [string]$requestId) {
    $req = [Net.HttpWebRequest]::Create($uri)
    $req.Method = $method
    $req.AllowAutoRedirect = $false
    $req.Timeout = $timeoutMs
    $req.ReadWriteTimeout = $timeoutMs
    if ($method -eq 'POST') { $req.ContentLength = 0 }
    if ($basic) { $req.Headers['Authorization'] = $basic }
    if ($requestId) {
        $req.CachePolicy = [Net.Cache.RequestCachePolicy]::new([Net.Cache.RequestCacheLevel]::BypassCache)
        $req.Headers['Cache-Control'] = 'no-cache, no-store'
        $req.Headers['X-TV96-Probe-Request'] = $requestId
    }
    try { return $req.GetResponse() } catch [Net.WebException] {
        if ($_.Exception.Response) { return $_.Exception.Response }
        throw
    }
}

function Test-PublicHomepage {
    try {
        $response = Get-Http 'https://www.tv96live.org/' HEAD ''
        try {
            $status = [int]$response.StatusCode
            $fromVercel = $response.Headers['Server'] -eq 'Vercel' -and
                -not [string]::IsNullOrWhiteSpace($response.Headers['X-Vercel-Id'])
            Write-Host "Public homepage HEAD HTTP $status (Vercel origin confirmed: $fromVercel)"
            return ($status -eq 200 -and $fromVercel)
        } finally { $response.Dispose() }
    } catch [Net.WebException] {
        Write-Host "Public homepage HEAD received no HTTP response ($($_.Exception.Status))"
        return $false
    }
}

function Format-HelperResponse($response) {
    $safeHeaders = [ordered]@{
        'X-TV96-Probe-State' = @('reply', 'ready', 'verifier-unavailable', 'authentication-error', 'service-binding-error', 'maintenance-response-mismatch')
        'X-TV96-Probe-Target' = @('/api/matches', '/watch-live', '/api/standings?league=CL', '/api/standings?league=PL', 'unrecognized')
        'X-TV96-Maintenance-Probe' = @('verified')
        'X-TV96-Upstream-Status' = @()
        'WWW-Authenticate' = @('Basic realm="TV96 maintenance probe"')
        'Allow' = @('GET, HEAD')
        'Retry-After' = @('300')
        'Cache-Control' = @('private, no-store', 'no-store', 'no-cache', 'public, max-age=0')
        'CF-Cache-Status' = @('HIT', 'MISS', 'DYNAMIC', 'BYPASS', 'EXPIRED', 'STALE', 'REVALIDATED', 'UPDATING')
        'X-Robots-Tag' = @('noindex, nofollow, noarchive')
    }
    $details = foreach ($header in $safeHeaders.Keys) {
        $value = $response.Headers[$header]
        $summary = if ($null -eq $value) { 'absent' }
            elseif ($value -cin $safeHeaders[$header]) { $value }
            elseif ($header -eq 'X-TV96-Upstream-Status' -and $value -match '\A[1-5][0-9]{2}\z') { $value }
            elseif ($header -eq 'Retry-After' -and $value -match '\A[0-9]{1,6}\z') { $value }
            else { 'unexpected value' }
        "$header=$summary"
    }
    "actual HTTP $([int]$response.StatusCode) - " + ($details -join ' | ')
}

function New-HelperUri([string]$route) {
    # Pass the complete path and query to System.Uri before creating the web request.
    $uri = [uri]::new(($origin + $route), [UriKind]::Absolute)
    Require ($uri.Scheme -ceq 'https' -and $uri.GetLeftPart([UriPartial]::Authority) -ceq $origin -and
        $uri.PathAndQuery -ceq $route -and -not $uri.Fragment) 'Unsafe or altered helper request URI.'
    return $uri
}

function Wait-HelperReady([string]$credential) {
    $uri = New-HelperUri '/_phase5c-ready'
    $limit = 6
    for ($poll = 1; $poll -le $limit; $poll++) {
        try {
            $response = Get-Http $uri HEAD $credential 4000
            try {
                $status = [int]$response.StatusCode
                $state = $response.Headers['X-TV96-Probe-State']
                if ($status -eq 204 -and $state -ceq 'ready' -and
                    $response.Headers['Cache-Control'] -ceq 'private, no-store') {
                    Write-Host "PASS helper readiness HEAD HTTP 204 (attempt $poll)"
                    return
                }
                $detail = Format-HelperResponse $response
                $transient = (-not $state -and $status -in @(404, 502, 503, 504)) -or
                    ($status -eq 503 -and $state -ceq 'verifier-unavailable')
            } finally { $response.Dispose() }
        } catch [Net.WebException] {
            $transport = $_.Exception.Status
            $detail = "no HTTP response ($transport)"
            $transient = $transport -in @('NameResolutionFailure', 'ConnectFailure', 'Timeout')
        }
        Require ($transient -and $poll -lt $limit) "Helper readiness HEAD /_phase5c-ready expected HTTP 204, $detail (attempt $poll of $limit)."
        Write-Host "Waiting for helper readiness (attempt $poll of $limit) - $detail"
        Start-Sleep -Seconds 3
    }
}

function Test-Helper([string]$name, [string]$method, [string]$route, [int]$expected, [string]$basic) {
    $uri = New-HelperUri $route
    $test = "$name ($method $($uri.AbsoluteUri)) expected HTTP $expected"
    $requestId = [guid]::NewGuid().ToString('N')
    try { $response = Get-Http $uri $method $basic -requestId $requestId } catch [Net.WebException] {
        $transport = $_.Exception.Status
        $failure = "$test, no HTTP response ($transport)."
        Require ($expected -ne 401 -and $transport -in @('NameResolutionFailure', 'ConnectFailure', 'Timeout',
            'ReceiveFailure', 'SendFailure', 'ConnectionClosed', 'KeepAliveFailure')) $failure
        Write-Host "FAIL $failure"
        return $name
    }
    try {
        $status = [int]$response.StatusCode
        $state = $response.Headers['X-TV96-Probe-State']
        $echo = $response.Headers['X-TV96-Probe-Request']
        $correlated = $echo -ceq $requestId
        $correlation = if ($correlated) { 'matched' } elseif ($null -eq $echo) { 'absent' } else { 'mismatch' }
        $detail = Format-HelperResponse $response
        $diagnostic = "$test, $detail | request correlation=$correlation."
        $matched = $status -eq $expected -and $state -ceq 'reply' -and $correlated -and
            $response.Headers['X-TV96-Probe-Target'] -ceq $route

        Require ($status -ge 400 -and $state -cnotin @('verifier-unavailable', 'authentication-error')) $diagnostic
        if ($expected -ne 503) {
            Require ($state -cnotin @('service-binding-error', 'maintenance-response-mismatch') -and
                $null -eq $response.Headers['X-TV96-Maintenance-Probe'] -and
                $null -eq $response.Headers['X-TV96-Upstream-Status']) "$diagnostic A denied request showed production binding evidence."
        }
        if ($correlated) {
            Require ($response.Headers['Cache-Control'] -ceq 'private, no-store' -and
                $response.Headers['X-Robots-Tag'] -ceq 'noindex, nofollow, noarchive') "$diagnostic Helper privacy headers did not match."
            $stream = $response.GetResponseStream()
            if ($stream) {
                try { Require ($stream.ReadByte() -eq -1) "$diagnostic Unexpected helper response body." }
                finally { $stream.Dispose() }
            }
        }
        if ($expected -eq 401) {
            Require ($matched -and
                $response.Headers['WWW-Authenticate'] -ceq 'Basic realm="TV96 maintenance probe"') "$diagnostic Basic authentication denial was not verified."
        } elseif ($expected -eq 405) {
            $matched = $matched -and $response.Headers['Allow'] -ceq 'GET, HEAD'
        } elseif ($expected -eq 503) {
            $matched = $matched -and $response.Headers['Retry-After'] -ceq '300' -and
                $response.Headers['X-TV96-Maintenance-Probe'] -ceq 'verified'
        }
        if (-not $matched) {
            Write-Host "FAIL $diagnostic"
            return $name
        }
        Write-Host "PASS $diagnostic"
    } finally { $response.Dispose() }
}

$priorAccount = $env:CLOUDFLARE_ACCOUNT_ID
$priorToken = [Environment]::GetEnvironmentVariable('CLOUDFLARE_API_TOKEN', 'Process')
$priorCi = $env:CI
$priorMetrics = $env:CLOUDFLARE_SEND_METRICS
$priorLog = $env:WRANGLER_LOG_PATH
$priorSanitize = $env:WRANGLER_LOG_SANITIZE
try {
    Require ($PSVersionTable.PSVersion -ge [version]'5.1') 'PowerShell compatibility error. Windows PowerShell 5.1 or later is required.'
    $token = ([string]$priorToken).Trim()
    Require ($token.Length -gt 0) 'Missing token. Set CLOUDFLARE_API_TOKEN in the process environment of the PowerShell session that launches this script.'
    Require ($token -match '\A[A-Za-z0-9_\-]+\z') 'Invalid token. CLOUDFLARE_API_TOKEN must contain the bare API token.'
    $AccountId = ([string]$AccountId).Trim()
    if (-not $AccountId) { $AccountId = ([string](Read-Host 'Cloudflare account ID from the confirmed dashboard account')).Trim() }
    Require ($AccountId -match '\A[a-fA-F0-9]{32}\z') 'Invalid account ID. Enter the 32 hexadecimal characters shown in the dashboard.'
    $api = 'https://api.cloudflare.com/client/v4'
    $auth = @{ Authorization = 'Bearer ' + $token }
    $phase = 'Cloudflare token verification'
    $verifyingToken = $true
    $accountTokenVerification = $token.StartsWith('cfat_', [StringComparison]::Ordinal)
    if ($accountTokenVerification) {
        $verification = Get-Cf '/tokens/verify'
    } else {
        try {
            $verification = (Invoke-Cf GET '/user/tokens/verify').result
        } catch {
            # Legacy account-owned tokens have no prefix that distinguishes them from user tokens.
            if ($token.StartsWith('cfut_', [StringComparison]::Ordinal) -or
                -not $_.Exception.Data['CloudflareAccessDenied']) { throw }
            $accountTokenVerification = $true
            $verification = Get-Cf '/tokens/verify'
        }
    }
    Require ($verification.status -ceq 'active') 'Invalid token. Cloudflare did not report an active token.'
    $verifyingToken = $false

    $phase = 'Workers account preflight (GET workers/subdomain)'
    $subdomain = (Get-Cf '/workers/subdomain').subdomain
    Require ($subdomain -ceq 'deeqabshir1441') 'Account mismatch. The account did not return the expected workers.dev subdomain (deeqabshir1441).'
    $origin = "https://$helper.$subdomain.workers.dev"
    $phase = 'local helper configuration'
    $cli = Join-Path $PSScriptRoot 'node_modules/wrangler/bin/wrangler.js'
    $probeSource = Join-Path $PSScriptRoot 'maintenance-probe.mjs'
    $cfg = Test-LocalHelperConfig $PSScriptRoot
    $phase = 'production preflight'
    Test-Production
    $productionChecked = -not $PreflightOnly
    $phase = 'helper name preflight'
    Require ($null -eq (Get-Helper)) 'The helper name is already in use.'
    if ($PreflightOnly) {
        Write-Host 'PASS - read-only Cloudflare preflight complete'
        exit 0
    }
    $phase = 'Workers Free confirmation'
    Require ((Read-Host 'Confirm Workers Free in the same dashboard account, then type WORKERS FREE') -ceq 'WORKERS FREE') 'Workers Free was not confirmed.'

    $phase = 'local helper preparation'
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('tv96-maintenance-closeout-' + $marker)
    $null = New-Item -ItemType Directory -Path $temp
    Copy-Item -LiteralPath $probeSource -Destination $temp
    $config = Join-Path $temp 'wrangler.json'
    $cfg.PSObject.Properties.Remove('secrets')
    $cfg | Add-Member NoteProperty account_id $AccountId
    $cfg | Add-Member NoteProperty vars @{ TV96_CLOSEOUT_ID = $marker }
    $cfg | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $config -Encoding ASCII
    $env:CLOUDFLARE_ACCOUNT_ID = $AccountId
    $env:CLOUDFLARE_API_TOKEN = $token
    $env:CI = 'true'
    $env:CLOUDFLARE_SEND_METRICS = 'false'
    $env:WRANGLER_LOG_SANITIZE = 'true'
    $env:WRANGLER_LOG_PATH = Join-Path $temp 'wrangler.log'

    $phase = 'helper provisioning'
    Require ($null -eq (Get-Helper)) 'The helper name became occupied.'
    $attempted = $true
    Invoke-Wrangler @('deploy', '--config', $config)
    Assert-OwnedHelper (Get-Helper)
    $state = Get-Cf "$helperPath/subdomain"
    Require ($state.enabled -eq $false -and $state.previews_enabled -eq $false) 'Helper unexpectedly exposed.'
    Test-NoAttachments $helper
    Test-ObservabilityOff $helper

    $phase = 'probe verifier provisioning'
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $random = New-Object byte[] 32
        $rng.GetBytes($random)
        $password = ([BitConverter]::ToString($random)).Replace('-', '').ToLowerInvariant()
        $bytes = [Text.Encoding]::ASCII.GetBytes('tv96-probe:' + $password)
        $basic = 'Basic ' + [Convert]::ToBase64String($bytes)
        $verifier = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
        $bytes[11] = if ($bytes[11] -eq 97) { 98 } else { 97 }
        $wrong = 'Basic ' + [Convert]::ToBase64String($bytes)
        Invoke-Wrangler @('secret', 'put', 'PROBE_BASIC_VERIFIER', '--config', $config) $verifier
    } finally {
        $rng.Dispose()
        $sha.Dispose()
        if ($random) { [Array]::Clear($random, 0, $random.Length) }
        if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
        Remove-Variable password, verifier -ErrorAction SilentlyContinue
    }
    $helperSecrets = @(Get-Cf "$helperPath/secrets" | Where-Object { $_ })
    Require ($helperSecrets.Count -eq 1 -and $helperSecrets[0].name -ceq 'PROBE_BASIC_VERIFIER' -and
        $helperSecrets[0].type -ceq 'secret_text') 'Expected exactly one helper secret-text verifier binding.'
    $helperSettings = Get-Helper
    Assert-OwnedHelper $helperSettings
    $service = @($helperSettings.bindings | Where-Object { $_.type -eq 'service' -or $_.name -eq 'PRODUCTION' })
    Require ($service.Count -eq 1 -and $service[0].type -ceq 'service' -and $service[0].name -ceq 'PRODUCTION' -and
        $service[0].service -ceq $production -and -not $service[0].entrypoint -and
        (-not $service[0].environment -or $service[0].environment -ceq 'production')) 'Deployed helper service binding does not match the production target.'
    $state = Get-Cf "$helperPath/subdomain"
    Require ($state.enabled -eq $false -and $state.previews_enabled -eq $false) 'Helper exposed before testing.'
    Test-Production

    $phase = 'helper hostname readiness'
    Set-HelperHost $true
    Wait-HelperReady $basic
    $phase = 'protected hosted testing'
    $failedTests += @(Test-Helper 'Missing credentials'     GET  '/api/matches'             401 '')
    $failedTests += @(Test-Helper 'Incorrect credentials'   GET  '/api/matches'             401 $wrong)
    $failedTests += @(Test-Helper 'Disallowed page'         GET  '/watch-live'              404 $basic)
    $failedTests += @(Test-Helper 'Disallowed league'       GET  '/api/standings?league=CL' 404 $basic)
    $failedTests += @(Test-Helper 'Disallowed method'       POST '/api/matches'             405 $basic)
    $failedTests += @(Test-Helper 'Authenticated matches'   GET  '/api/matches'             503 $basic)
    $failedTests += @(Test-Helper 'Authenticated standings' HEAD '/api/standings?league=PL' 503 $basic)
    $verdict = if ($failedTests.Count) { 'FAIL' } else { 'PASS' }
} catch {
    if ($attempted) { $verdict = 'FAIL' }
    $diagnostic = $_.Exception.Data['CloseoutDiagnostic']
    $problems += if ($diagnostic) { "$phase - $diagnostic" } else { $phase }
} finally {
    Remove-Variable basic, wrong -ErrorAction SilentlyContinue
    if ($attempted) {
        try {
            $created = Get-Helper
            if ($null -ne $created) {
                Assert-OwnedHelper $created
                Set-HelperHost $false
                Assert-OwnedHelper (Get-Helper)
                $null = Invoke-Cf DELETE "/accounts/$AccountId$helperPath"
                Require ($null -eq (Get-Helper)) 'Helper deletion was not verified.'
            }
            Write-Host 'PASS temporary helper absent'
        } catch {
            $verdict = 'FAIL'
            $problems += 'helper cleanup could not be verified. Check only the helper in the dashboard now'
            if ($_.Exception.Data['CloseoutDiagnostic']) { $problems += $_.Exception.Data['CloseoutDiagnostic'] }
        }
    }
    if ($productionChecked) {
        if ($attempted) { $dashboardVerified.Clear() }
        try { Test-Production; Write-Host 'PASS production unchanged' } catch {
            $verdict = 'FAIL'
            $problems += 'production postcheck'
            if ($_.Exception.Data['CloseoutDiagnostic']) { $problems += $_.Exception.Data['CloseoutDiagnostic'] }
        }
        $publicHealthy = $false
        try {
            $publicHealthy = Test-PublicHomepage
        } catch {
            Write-Host 'Public homepage HEAD diagnostic could not complete.'
        }
        if ($VercelSuspended) {
            Write-Host 'Public homepage result is informational during the confirmed Vercel suspension.'
        } elseif (-not $publicHealthy) {
            if ($verdict -eq 'PASS') { $verdict = 'INCONCLUSIVE' }
            $problems += 'Vercel homepage HEAD did not confirm HTTP 200 from Vercel'
        }
    }
    $env:CLOUDFLARE_ACCOUNT_ID = $priorAccount
    $env:CLOUDFLARE_API_TOKEN = $priorToken
    $env:CI = $priorCi
    $env:CLOUDFLARE_SEND_METRICS = $priorMetrics
    $env:WRANGLER_LOG_PATH = $priorLog
    $env:WRANGLER_LOG_SANITIZE = $priorSanitize
    if ($temp -and (Test-Path -LiteralPath $temp -PathType Container)) {
        # Only the files created in this invocation's fixed, unique directory.
        foreach ($file in @('maintenance-probe.mjs', 'wrangler.json', 'wrangler.log')) {
            $item = Join-Path $temp $file
            if (Test-Path -LiteralPath $item -PathType Leaf) { Remove-Item -LiteralPath $item -Force -ErrorAction SilentlyContinue }
        }
        if (-not (Get-ChildItem -LiteralPath $temp -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
            Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
        }
    }
}

if ($failedTests.Count) { $problems += 'Hosted response mismatches - ' + ($failedTests -join ', ') }
if ($problems.Count) { Write-Host ($verdict + ' - ' + ($problems -join ', ')) }
else { Write-Host 'PASS - protected maintenance testing and cleanup complete' }
if ($verdict -eq 'FAIL') { exit 1 }
if ($verdict -eq 'INCONCLUSIVE') { exit 2 }
exit 0
