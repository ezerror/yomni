param([switch]$DryRun)

$ErrorActionPreference = 'Stop'
$registry = 'https://registry.npmjs.org/'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$directories = @(
  'packages/contracts'
  'packages/plugin-sdk'
  'packages/plugin-build'
  'packages/ui'
  'packages/create-yomni-plugin'
)
$directories += Get-ChildItem -LiteralPath 'plugins' -Directory |
  Sort-Object Name |
  ForEach-Object { Join-Path 'plugins' $_.Name }

$packages = foreach ($directory in $directories) {
  $manifestPath = Join-Path $directory 'package.json'
  if (-not (Test-Path -LiteralPath $manifestPath)) { continue }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if (-not $manifest.private -and ($manifest.name -eq 'create-yomni-plugin' -or $manifest.name -like '@yomni/*')) {
    [pscustomobject]@{ Name = $manifest.name; Version = $manifest.version }
  }
}

if ($DryRun) {
  $packages | ForEach-Object { "Would publish $($_.Name)@$($_.Version)" }
  exit 0
}

$account = & npm whoami --registry=$registry
if ($LASTEXITCODE -ne 0) { throw 'Log in to the official npm registry first.' }
Write-Host "Publishing as $account"
$receiptPath = Join-Path $root 'apps/desktop/artifacts/npm-accepted-receipts.txt'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $receiptPath) | Out-Null
$receipts = if (Test-Path -LiteralPath $receiptPath) {
  @(Get-Content -LiteralPath $receiptPath)
} else { @() }

foreach ($package in $packages) {
  $spec = "$($package.Name)@$($package.Version)"
  if ($receipts -contains $spec) {
    Write-Host "Already accepted by npm: $spec"
    continue
  }
  $published = & npm view $spec version --registry=$registry --prefer-online --silent 2>$null
  if ($LASTEXITCODE -eq 0 -and $published -eq $package.Version) {
    Write-Host "Already published: $spec"
    continue
  }

  Write-Host "Publishing $spec"
  & npm publish --workspace $package.Name --access public --registry=$registry --auth-type=web
  if ($LASTEXITCODE -ne 0) { throw "Publish failed: $spec" }
  Add-Content -LiteralPath $receiptPath -Value $spec
  $receipts += $spec

  $visible = $false
  for ($attempt = 0; $attempt -lt 8; $attempt++) {
    $published = & npm view $spec version --registry=$registry --prefer-online --silent 2>$null
    if ($LASTEXITCODE -eq 0 -and $published -eq $package.Version) {
      $visible = $true
      break
    }
    Start-Sleep -Seconds 2
  }
  if ($visible) {
    Write-Host "Verified $spec"
  } else {
    Write-Warning "npm accepted $spec, but the registry is still processing it. Verify after the release."
  }
}
