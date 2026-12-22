<#
.SYNOPSIS
    Sync Main Bot shared config vars (MONGODB_URI, CLUSTER_SECRET, etc.) from local untracked .env
    to all saqib-server-1..N Heroku apps so 24h dyno cycles preserve sessions permanently.
.EXAMPLE
    .\scripts\sync-heroku-env.ps1 -Start 1 -End 60
#>
param(
    [string]$EnvFile = "$PSScriptRoot\..\.env",
    [string[]]$Apps = @(),
    [int]$Start = 1,
    [int]$End = 60,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

if (-not (Get-Command heroku -ErrorAction SilentlyContinue)) {
    throw "Heroku CLI ('heroku') PATH mein nahi mila. Pehle Heroku CLI install aur login ('heroku login') karein."
}
if (-not (Test-Path $EnvFile)) {
    throw "Local .env file nahi mili: $EnvFile"
}

if (-not $Apps -or $Apps.Count -eq 0) {
    $Apps = $Start..$End | ForEach-Object { "saqib-server-$_" }
}

$allowedKeys = @(
    'MONGODB_URI',
    'CLUSTER_SECRET',
    'GROQ_API_KEY',
    'CAMERA_API_URL',
    'PRO_APIS_KEY',
    'AI_BASE_URL',
    'AI_MODEL'
)

$pairs = @()
foreach ($line in Get-Content $EnvFile) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
    $idx = $trimmed.IndexOf('=')
    if ($idx -lt 1) { continue }
    $k = $trimmed.Substring(0, $idx).Trim()
    $v = $trimmed.Substring($idx + 1).Trim().Trim('"').Trim("'")
    if ($allowedKeys -contains $k -and $v) {
        $pairs += "$k=$v"
    }
}

if (-not ($pairs | Where-Object { $_.StartsWith('MONGODB_URI=') })) {
    throw "MONGODB_URI local .env file mein missing hai."
}

foreach ($app in $Apps) {
    $nodeNum = if ($app -match 'saqib-server-(\d+)') { "s$($Matches[1])" } else { $app }
    $appPairs = $pairs + @("SERVER_ID=$nodeNum", "APP_URL=https://$app.herokuapp.com")
    if ($DryRun) {
        Write-Host "[DRY-RUN] $app -> SERVER_ID=$nodeNum ($($appPairs.Count) keys)" -ForegroundColor Yellow
        continue
    }
    Write-Host "Syncing config vars -> $app (SERVER_ID=$nodeNum)..." -ForegroundColor Green
    & heroku config:set @appPairs -a $app | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Failed to update $app (exit $LASTEXITCODE)"
    }
}
