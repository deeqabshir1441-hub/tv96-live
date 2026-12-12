# Windows PowerShell 5.1. Run only after separate approval and deployment of the generated mock.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Manifest,
    [Parameter(Mandatory = $true)][guid]$Version,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{32}$')][string]$AccountId,
    [Parameter(Mandatory = $true)][string]$NamespaceId,
    [Parameter(Mandatory = $true)][switch]$PriorVersionsWereMockOrRecovery
)

$ErrorActionPreference = 'Stop'
if (-not $PriorVersionsWereMockOrRecovery -or -not $env:CLOUDFLARE_API_TOKEN) {
    throw 'Confirm prior staging provider networking was disabled and set the scoped API token.'
}
$plan = Get-Content -LiteralPath $Manifest -Raw | ConvertFrom-Json
if ($plan.id -notmatch '^[0-9a-fA-F-]{36}$' -or $plan.runId -cnotmatch '^[0-9a-f]{32}$' -or
    $plan.fixtureCount -notin @(74, 250)) {
    throw 'Invalid benchmark manifest.'
}
$origin = 'https://tv96-live-staging.deeqabshir1441.workers.dev'
$records = New-Object 'System.Collections.Generic.List[object]'
$inspect = Join-Path $PSScriptRoot 'phase5c-inspect.ps1'
if (-not ('Tv96BenchmarkResponse' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'phase5c-single-send.cs')
}

function Assert-BenchmarkDeployment {
    $state = (& $inspect -AccountId $AccountId | Out-String) | ConvertFrom-Json
    $active = @($state.LatestDeployments | ForEach-Object { $_.versions })
    $namespace = @($state.DurableObjectNamespaces | Where-Object {
        $_.id -eq $NamespaceId -and $_.class -eq 'FootballProvider' -and $_.use_sqlite -eq $true
    })
    $binding = @($state.CoordinatorBinding | Where-Object {
        $_.name -eq 'PROVIDER_COORDINATOR' -and $_.class_name -eq 'FootballProvider' -and
        (-not $_.script_name -or $_.script_name -eq 'tv96-live-staging') -and
        (-not $_.namespace_id -or $_.namespace_id -eq $NamespaceId)
    })
    $secrets = @($state.SecretBindingNames | Where-Object { $_.type -eq 'secret_text' } |
        ForEach-Object { $_.name })
    if ($active.Count -ne 1 -or $active[0].version_id -ne $Version.ToString() -or
        [double]$active[0].percentage -ne 100 -or $namespace.Count -ne 1 -or $binding.Count -ne 1 -or
        $secrets -notcontains 'STAGING_BASIC_VERIFIER' -or $secrets -notcontains 'FOOTBALL_DATA_TOKEN' -or
        $state.WorkersDev -ne $true -or $state.PreviewUrls -ne $false -or
        @($state.CustomDomains).Count -ne 0 -or @($state.MatchingRoutesInVisibleZones).Count -ne 0) {
        throw 'Staging state differs from the approved benchmark.'
    }
    $uri = "https://api.cloudflare.com/client/v4/accounts/$AccountId/workers/scripts/tv96-live-staging/script-settings"
    try {
        $settings = Invoke-RestMethod -Method Get -Uri $uri -Headers @{
            Authorization = 'Bearer ' + $env:CLOUDFLARE_API_TOKEN
        }
    } catch {
        throw 'Unable to verify staging observability settings.'
    }
    $obs = $settings.result.observability
    if (-not $settings.success -or $obs.enabled -eq $true -or $obs.logs.enabled -eq $true -or
        $obs.traces.enabled -eq $true -or $obs.issues.enabled -eq $true -or
        $settings.result.logpush -eq $true -or @($settings.result.tail_consumers | Where-Object { $_ }).Count -or
        @($settings.result.streaming_tail_consumers | Where-Object { $_ }).Count) {
        throw 'Staging observability or log forwarding is enabled or unverified.'
    }
}

function Invoke-BenchmarkProbe([string]$Cohort, [string]$Route, [string]$ExpectedPath) {
    if ($records.Count -ge 46) { throw 'Per-build benchmark request cap reached.' }
    $probe = [guid]::NewGuid().ToString('N')
    $started = [DateTimeOffset]::UtcNow
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $response = $null
    $buffer = New-Object byte[] 16384
    $static = $ExpectedPath -eq 'static'
    $expectedBytes = if ($static) { 1540419 }
    $limit = if ($static) { $expectedBytes } else { 1048576 }
    $body = if (-not $static) { New-Object IO.MemoryStream }
    $record = [pscustomobject]@{
        Cohort = $Cohort; RouteLabel = $Cohort; ExpectedPath = $ExpectedPath; ObservedPath = $null
        StartUtc = $started.ToString('o'); EndUtc = $null
        HttpStatus = $null; ExpectedBytes = $expectedBytes; MaxBytes = $limit; ResponseBytes = 0L
        ContentLength = $null; ContentEncoding = $null; TransferEncoding = $null
        Eof = $false; PartialRead = $false
        HeadersMs = $null; FirstBodyReadMs = $null; TotalMs = $null
        Date = $null; CFRay = $null; RetryAfter = $null
        ProbeId = $probe; EchoedProbeId = $null; SeedProbeId = $null; SnapshotUpdatedAt = $null
        WorkerLocation = $null; StorageVerification = $null; CacheWriteMs = $null; Classification = $null
    }
    try {
        try { $response = [Tv96BenchmarkResponse]::new([uri]($origin + $Route), $basic, $plan.runId, $probe) }
        catch { throw 'Benchmark transport failed. No retry was attempted.' }
        $record.HeadersMs = [Math]::Round($clock.Elapsed.TotalMilliseconds, 2)
        $record.HttpStatus = [int]$response.StatusCode
        $record.ContentLength = $response.Headers['Content-Length']
        $record.ContentEncoding = $response.Headers['Content-Encoding']
        $record.TransferEncoding = $response.Headers['Transfer-Encoding']
        $record.ObservedPath = $response.Headers['x-tv96-benchmark-path']
        $record.Date = $response.Headers['Date']
        $record.CFRay = $response.Headers['CF-Ray']
        $record.RetryAfter = $response.Headers['Retry-After']
        $record.EchoedProbeId = $response.Headers['x-tv96-benchmark-probe']
        $record.SeedProbeId = $response.Headers['x-tv96-benchmark-seed']
        $record.SnapshotUpdatedAt = $response.Headers['x-tv96-benchmark-updated-at']
        $record.WorkerLocation = $response.Headers['x-tv96-benchmark-colo']
        $record.StorageVerification = $response.Headers['x-tv96-benchmark-storage']
        $record.CacheWriteMs = $response.Headers['x-tv96-benchmark-write-ms']
        if ($record.HttpStatus -eq 429 -or $record.RetryAfter) { throw 'Quota or cooldown reached. Stop without retrying.' }
        if ($response.Headers['x-tv96-benchmark-id'] -ne $plan.id -or $record.HttpStatus -ne 200 -or
            $record.WorkerLocation -cnotmatch '^[A-Z]{3}$' -or
            ($ExpectedPath -eq 'cold' -and $record.ObservedPath -ne 'cold') -or
            ($ExpectedPath -eq 'warm' -and $record.ObservedPath -notin @('coordinator', 'edge'))) {
            throw 'Unexpected build, outcome, or observed cache path.'
        }
        if ($record.ObservedPath -eq 'coordinator' -and $record.StorageVerification -notin @('stored','miss','error')) {
            throw 'Missing or invalid benchmark cache readback result.'
        }
        if ($record.EchoedProbeId -ne $probe -or
            (-not $static -and ($record.SeedProbeId -notmatch '^[0-9a-f]{32}$' -or
                $record.SnapshotUpdatedAt -notmatch '^\d+$' -or
                ($ExpectedPath -eq 'cold' -and $record.SeedProbeId -ne $probe)))) {
            throw 'Unexpected benchmark probe or snapshot provenance.'
        }
        if ($record.ContentEncoding -and $record.ContentEncoding.Trim() -ne 'identity') {
            throw 'Unexpected benchmark content encoding.'
        }
        while ($true) {
            $readLimit = [int][Math]::Min($buffer.Length, $limit - $record.ResponseBytes + 1)
            try { $length = $response.Read($buffer, $readLimit) }
            catch { throw 'Benchmark transport failed. No retry was attempted.' }
            if ($length -eq 0) {
                $record.Eof = $true
                break
            }
            if ($null -eq $record.FirstBodyReadMs) {
                $record.FirstBodyReadMs = [Math]::Round($clock.Elapsed.TotalMilliseconds, 2)
            }
            $record.ResponseBytes += $length
            if ($record.ResponseBytes -gt $limit) { throw 'Unexpected benchmark response size.' }
            if ($body) { $body.Write($buffer, 0, $length) }
        }
        $record.TotalMs = [Math]::Round($clock.Elapsed.TotalMilliseconds, 2)
        $record.EndUtc = [DateTimeOffset]::UtcNow.ToString('o')
        if (($static -and $record.ResponseBytes -ne $expectedBytes) -or
            ($response.ContentLength -ge 0 -and $record.ResponseBytes -ne $response.ContentLength)) {
            throw 'Unexpected benchmark response size.'
        }
        if (-not $static) {
            $data = [Text.Encoding]::UTF8.GetString($body.ToArray()) | ConvertFrom-Json
            if ($data.stale -eq $true -or $null -eq $data.updatedAt) { throw 'Expected a fresh benchmark snapshot.' }
            if ([string]$data.updatedAt -ne $record.SnapshotUpdatedAt) {
                throw 'Unexpected benchmark probe or snapshot provenance.'
            }
            if ($Cohort -eq 'Fixtures') {
                $count = @($data.matchesData.shalay).Count + @($data.matchesData.maanta).Count +
                    @($data.matchesData.berri).Count
                if ($count -ne $plan.fixtureCount) { throw 'Fixture count differs from the benchmark manifest.' }
            } elseif (@($data.standings).Count -ne 20 -or
                ($Cohort -eq 'Calculated' -and ($data.standingsSource -ne 'calculated-from-finished-matches' -or
                    @($data.standings | Where-Object { $_.played -ne 38 }).Count -ne 0)) -or
                ($Cohort -eq 'Official' -and $data.standingsSource -ne 'official')) {
                throw 'Unexpected standings size, provenance, or calculated season.'
            }
            return [long]$data.updatedAt
        }
    } finally {
        if (-not $record.EndUtc) {
            $record.EndUtc = [DateTimeOffset]::UtcNow.ToString('o')
            $record.TotalMs = [Math]::Round($clock.Elapsed.TotalMilliseconds, 2)
        }
        $record.PartialRead = ($null -ne $response -and -not $record.Eof)
        $records.Add($record)
        if ($response) { $response.Dispose() }
        if ($body) { $body.Dispose() }
    }
}

function Invoke-BenchmarkSequence([int]$CohortPauseSeconds = 12) {
    for ($i = 0; $i -lt 10; $i++) {
        Invoke-BenchmarkProbe 'Static' '/icon-192.png' 'static'
        $records[$records.Count - 1].Classification = 'static'
    }
    foreach ($cohort in @(
        @{ Name = 'Fixtures'; Route = '/api/matches' },
        @{ Name = 'Official'; Route = '/api/standings?league=PL' },
        @{ Name = 'Calculated'; Route = '/api/standings?league=SA' }
    )) {
        $seed = Invoke-BenchmarkProbe $cohort.Name $cohort.Route 'cold'
        $cold = $records[$records.Count - 1]
        $cold.Classification = 'cold'
        $seedId = $cold.SeedProbeId
        $deadlineSeconds = if ($cohort.Name -eq 'Fixtures') { 45 } else { 240 }
        $deadline = [DateTimeOffset]::FromUnixTimeMilliseconds($seed).AddSeconds($deadlineSeconds)
        $locations = @{}
        $edgeHits = 0
        for ($i = 0; $i -lt 11; $i++) {
            if ($edgeHits + (11 - $i) -lt 3) { throw 'Insufficient probe budget for three verified edge hits.' }
            if ([DateTimeOffset]::UtcNow -ge $deadline) {
                if ($edgeHits -ge 3) { break }
                throw 'Benchmark freshness deadline reached before three verified edge hits.'
            }
            $observedSeed = Invoke-BenchmarkProbe $cohort.Name $cohort.Route 'warm'
            $record = $records[$records.Count - 1]
            if ($observedSeed -ne $seed -or $record.SeedProbeId -ne $seedId) {
                throw 'Benchmark snapshot provenance changed.'
            }
            if ([DateTimeOffset]::Parse($record.EndUtc) -ge $deadline) {
                $record.Classification = 'outside-freshness-deadline'
                if ($edgeHits -ge 3) { break }
                throw 'Benchmark freshness deadline reached before three verified edge hits.'
            }
            $confirmed = $locations[$record.WorkerLocation] -eq $true
            if ($record.ObservedPath -eq 'edge') {
                if (-not $confirmed) { throw 'Edge hit came from an unconfirmed Worker location.' }
                $record.Classification = 'verified-edge'
                $edgeHits++
            } else {
                $record.Classification = if ($confirmed) { 'same-location-miss' }
                    elseif ($record.WorkerLocation -ne $cold.WorkerLocation) { 'cross-location-fill' }
                    else { 'location-fill' }
                $locations[$record.WorkerLocation] = $record.StorageVerification -eq 'stored'
            }
        }
        if ($edgeHits -lt 3) { throw 'Insufficient probe budget for three verified edge hits.' }
        Start-Sleep -Seconds $CohortPauseSeconds
    }
}

$credential = $null
$passwordBytes = $null
$basic = $null
$verdict = 'INCONCLUSIVE'
$message = $null
try {
    Assert-BenchmarkDeployment
    $credential = Get-Credential -UserName 'tv96-staging' -Message 'Protected TV96 benchmark'
    if (-not $credential -or $credential.UserName -cne 'tv96-staging') { throw 'Credential prompt cancelled or username differed.' }
    $passwordBytes = [Text.Encoding]::UTF8.GetBytes(
        $credential.UserName + ':' + $credential.GetNetworkCredential().Password)
    $basic = [Convert]::ToBase64String($passwordBytes)
    [Array]::Clear($passwordBytes, 0, $passwordBytes.Length)
    Invoke-BenchmarkSequence
    Assert-BenchmarkDeployment
    $verdict = 'PASS'
} catch {
    # Only the fixed diagnostic messages above may be printed.
    $allowed = @('Staging state differs from the approved benchmark.',
        'Unable to verify staging observability settings.',
        'Staging observability or log forwarding is enabled or unverified.',
        'Credential prompt cancelled or username differed.', 'Benchmark transport failed. No retry was attempted.',
        'Quota or cooldown reached. Stop without retrying.',
        'Unexpected build, outcome, or observed cache path.', 'Per-build benchmark request cap reached.',
        'Unexpected benchmark response size.', 'Unexpected benchmark content encoding.',
        'Unexpected benchmark probe or snapshot provenance.',
        'Expected a fresh benchmark snapshot.',
        'Fixture count differs from the benchmark manifest.',
        'Unexpected standings size, provenance, or calculated season.',
        'Benchmark snapshot provenance changed.', 'Missing or invalid benchmark cache readback result.',
        'Edge hit came from an unconfirmed Worker location.',
        'Insufficient probe budget for three verified edge hits.',
        'Benchmark freshness deadline reached before three verified edge hits.')
    $message = $_.Exception.Message
    if ($message -notin $allowed) { $message = 'Benchmark or account verification did not complete.' }
} finally {
    if ($passwordBytes) { [Array]::Clear($passwordBytes, 0, $passwordBytes.Length) }
    if ($credential) { $credential.Password.Dispose() }
    $credential = $null
    $basic = $null
}
$summary = @($records | Where-Object { $_.Classification } |
    Group-Object -Property Cohort, WorkerLocation, Classification | ForEach-Object {
        [pscustomobject]@{ Cohort = $_.Group[0].Cohort; WorkerLocation = $_.Group[0].WorkerLocation
            Classification = $_.Group[0].Classification; Count = $_.Count
            MeanTotalMs = [Math]::Round(($_.Group | Measure-Object TotalMs -Average).Average, 2) }
    })
[pscustomobject]@{ Verdict = $verdict; Reason = $message; BenchmarkId = $plan.id
    FixtureCount = $plan.fixtureCount; Summary = $summary; Requests = $records.ToArray()
} | ConvertTo-Json -Depth 5
if ($verdict -ne 'PASS') { exit 1 }
