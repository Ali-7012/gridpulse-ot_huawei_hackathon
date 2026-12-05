<#
.SYNOPSIS
  Sync the built dashboard (dist/) to a Huawei Cloud OBS bucket with obsutil, then check Content-Types.

.DESCRIPTION
  Nothing is hardcoded: bucket and endpoint come from parameters or the environment variables
  OBS_BUCKET and OBS_ENDPOINT. Credentials are NEVER passed or stored by this script - run
  `obsutil config -i=<AK> -k=<SK> -e=<endpoint>` once on your machine; obsutil keeps them (encrypted) in
  your user profile, outside the repo.

.EXAMPLE
  $env:OBS_BUCKET   = "my-gridpulse-bucket"
  $env:OBS_ENDPOINT = "<endpoint shown for your region in the OBS console>"
  npm run build
  ./deploy/obs/upload.ps1 -DryRun     # preview
  ./deploy/obs/upload.ps1             # upload
#>
[CmdletBinding()]
param(
  [string]$Bucket    = $env:OBS_BUCKET,
  [string]$Endpoint  = $env:OBS_ENDPOINT,
  [string]$DistDir,
  [string]$Obsutil   = $(if ($env:OBSUTIL_PATH) { $env:OBSUTIL_PATH } else { 'obsutil' }),
  [switch]$DryRun,
  [switch]$SkipContentTypeCheck
)

$ErrorActionPreference = 'Stop'

# Default: <repo>/dist (computed here because $PSScriptRoot is empty in param() defaults on Windows PowerShell 5.1).
if (-not $DistDir) {
  $here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
  $DistDir = Join-Path $here '..\..\dist'
}

if (-not $Bucket)   { throw "Bucket not set. Pass -Bucket or set `$env:OBS_BUCKET (bucket name only, no obs:// prefix)." }
if (-not $Endpoint) { throw "Endpoint not set. Pass -Endpoint or set `$env:OBS_ENDPOINT (the OBS endpoint of your bucket's region, from the console)." }
$Bucket = $Bucket -replace '^obs://', '' -replace '/+$', ''
if ($Bucket -notmatch '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$') { throw "'$Bucket' does not look like a valid OBS bucket name." }

if (-not (Get-Command $Obsutil -ErrorAction SilentlyContinue)) {
  throw "obsutil not found ('$Obsutil'). Install it from the Huawei Cloud OBS tools page, add it to PATH or set `$env:OBSUTIL_PATH, then run: obsutil config -i=<AK> -k=<SK> -e=$Endpoint"
}

$dist = (Resolve-Path -LiteralPath $DistDir -ErrorAction SilentlyContinue)
if (-not $dist -or -not (Test-Path (Join-Path $dist 'index.html'))) {
  throw "No built app at '$DistDir' (index.html missing). Run 'npm run build' first."
}
$dist = $dist.Path

# Safety: a build must never ship secrets or env files.
$bad = Get-ChildItem -LiteralPath $dist -Recurse -Force | Where-Object { $_.Name -like '.env*' -or $_.Extension -eq '.map' }
if ($bad) { throw "Refusing to upload: dist/ contains files that should not be published: $($bad.Name -join ', ')" }

Write-Host "Source   : $dist"
Write-Host "Target   : obs://$Bucket  (endpoint $Endpoint)"
Write-Host "Mode     : $(if ($DryRun) { 'DRY RUN (nothing is uploaded)' } else { 'upload' })"

$syncArgs = @('sync', $dist, "obs://$Bucket", "-e=$Endpoint", '-vlength')
if ($DryRun) { $syncArgs += '-dryRun' }

$out = & $Obsutil @syncArgs 2>&1 | Tee-Object -Variable syncOut
if ($LASTEXITCODE -ne 0) { throw "obsutil sync failed (exit code $LASTEXITCODE). See output above." }
if (($syncOut | Out-String) -match 'Failed count:\s*[1-9]') { throw "obsutil reported failed objects. See output above." }

if ($DryRun -or $SkipContentTypeCheck) { Write-Host "`nDone (Content-Type check skipped)."; return }

# ---- Content-Type check: a wrong type (e.g. text/plain for .js) breaks module scripts in browsers. ----
$expected = @{
  '.html' = 'text/html'
  '.js'   = @('text/javascript', 'application/javascript')
  '.css'  = 'text/css'
  '.svg'  = 'image/svg+xml'
}
Write-Host "`nChecking Content-Type of uploaded files..."
$problems = 0
foreach ($f in Get-ChildItem -LiteralPath $dist -Recurse -File | Where-Object { $expected.ContainsKey($_.Extension.ToLower()) }) {
  $key  = $f.FullName.Substring($dist.Length + 1).Replace([string][char]92, '/')
  $info = (& $Obsutil stat "obs://$Bucket/$key" "-e=$Endpoint" 2>&1 | Out-String)
  if ($info -match '(?im)^\s*Content-?Type\s*:?\s*([^\s;]+)') {
    $actual = $Matches[1].ToLower()
    $ok = @($expected[$f.Extension.ToLower()]) -contains $actual
    Write-Host ("  {0,-4} {1,-40} {2}" -f $(if ($ok) { 'OK' } else { 'FIX' }), $key, $actual)
    if (-not $ok) { $problems++ }
  } else {
    Write-Warning "Could not read Content-Type for $key (check it in the OBS console: object > Set metadata)."
  }
}
if ($problems -gt 0) {
  Write-Warning "$problems file(s) have a wrong Content-Type. Fix it in the OBS console (object > Set metadata > Content-Type) - see deploy/obs/README.md section 6."
  exit 3
}
Write-Host "`nDone."
