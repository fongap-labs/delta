param(
  [Parameter(Mandatory = $true)][string]$Target,
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($Target -ne 'x86_64-pc-windows-msvc' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -or -not $IsWindows) {
  throw 'Delta release requires Windows x64.'
}
if ($Version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.[1-9]\d*)?$') {
  throw 'Invalid Delta release version.'
}
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$output = [IO.Path]::GetFullPath($OutputDir)
$stage = Join-Path ([IO.Path]::GetFullPath((Join-Path $root '../../outputs'))) ("Delta-release-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $output -Force | Out-Null
foreach ($name in @('AW_PACKAGE_ARCHIVE', 'AW_PACKAGE_LAUNCHER', 'AW_PACKAGE_EXECUTABLE', 'AW_PACKAGE_CLI', 'AW_PACKAGE_COMMAND')) {
  if (-not [Environment]::GetEnvironmentVariable($name)) { throw "Missing central packaging name: $name" }
}
$archive = Join-Path $output $env:AW_PACKAGE_ARCHIVE
if (Test-Path -LiteralPath $archive) { throw 'Release output already exists.' }

Push-Location $root
try {
  $env:DELTA_OUTPUT_DIR = $stage
  $env:DELTA_RELEASE_VERSION = $Version
  foreach ($name in @('DELTA_SKIP_BUILD', 'DELTA_REUSE_PREPARED_RUNTIME', 'DELTA_REUSE_ELECTRON_OUTPUT', 'DELTA_REPLACE_OUTPUT')) {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
  $manifest = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
  $packageManager = [string]$manifest.packageManager
  if ($packageManager -notmatch '^pnpm@(\d+\.\d+\.\d+)$') {
    throw 'Delta release requires packageManager pinned to an exact pnpm version.'
  }
  $expectedPnpm = $Matches[1]
  $pnpmVersion = ''
  $pnpmCommand = Get-Command pnpm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $pnpmCommand) {
    try { $pnpmVersion = (& $pnpmCommand.Source --version | Out-String).Trim() }
    catch { $pnpmVersion = '' }
  }
  if ($pnpmVersion -cne $expectedPnpm) {
    & npm.cmd install --global "pnpm@$expectedPnpm"
  }
  if ((& pnpm.cmd --version | Out-String).Trim() -cne $expectedPnpm) {
    throw "Delta release requires pinned pnpm $expectedPnpm."
  }
  & pnpm.cmd install --frozen-lockfile
  & pnpm.cmd run package:desktop:portable
  $staging = Join-Path $output '.packaging'
  if (Test-Path -LiteralPath $staging) { throw 'Package staging already exists.' }
  New-Item -ItemType Directory -Path $staging | Out-Null
  foreach ($name in @('App', 'Other', $env:AW_PACKAGE_LAUNCHER)) {
    Move-Item -LiteralPath (Join-Path $stage $name) -Destination $staging
  }
  @{ app = 'App'; other = 'Other'; launcher = $env:AW_PACKAGE_LAUNCHER; output = $env:AW_PACKAGE_ARCHIVE } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $staging 'recipe.json') -Encoding utf8NoBOM
} finally {
  Pop-Location
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
