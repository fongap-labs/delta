# Build the Delta Windows x64 portable release staging directory for central assembly.
# Requires the pinned Node version from .node-version on PATH or via DELTA_NODE_EXE.
param(
  [Parameter(Mandatory = $true)][string]$Target,
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$OutputDir,
  [string]$DshInstallRoot = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

if ($Target -cne 'x86_64-pc-windows-msvc') {
  throw "Unsupported release target: $Target"
}
if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT -or
    [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne [System.Runtime.InteropServices.Architecture]::X64) {
  throw 'Delta Windows x64 release build requires a native Windows x64 host.'
}

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$nodeExe = if ($env:DELTA_NODE_EXE) { $env:DELTA_NODE_EXE } else { 'node' }
$nodeVersion = (& $nodeExe -p 'process.versions.node' 2>$null).Trim()
if ($LASTEXITCODE -ne 0) {
  throw 'Node.js is unavailable for the Delta release build.'
}
$pinnedNode = (Get-Content -Raw -LiteralPath (Join-Path $repoRoot '.node-version')).Trim()
if ($nodeVersion -cne $pinnedNode) {
  throw "Delta release build requires Node $pinnedNode (running $nodeVersion)."
}

$outputRoot = [System.IO.Path]::GetFullPath($OutputDir)
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
$workRoot = Join-Path $outputRoot '.build'
$strictRoot = Join-Path $workRoot 'strict-runtime'
$stagingRoot = Join-Path $outputRoot '.packaging'
$hostedBuild = $env:CI -eq 'true' -and ($env:GITHUB_ACTIONS -eq 'true' -or $env:CENTRAL_CI_AW_ROOT)
$completed = $false
try {
  if (Test-Path -LiteralPath $workRoot) {
    Remove-Item -LiteralPath $workRoot -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $workRoot | Out-Null

  & pnpm.cmd --dir $repoRoot install --frozen-lockfile --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw 'Package test dependency installation failed.' }
  & pnpm.cmd --dir (Join-Path $repoRoot 'apps\desktop') install --frozen-lockfile --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw 'Desktop dependency installation failed.' }

  $prepareArgs = @(
    (Join-Path $repoRoot 'scripts\prepare-dsh-runtime.mjs'),
    '--output', $strictRoot,
    '--lock', (Join-Path $repoRoot 'engine\lock.json'),
    '--decisions', (Join-Path $repoRoot 'engine\upstream-decisions.json')
  )
  $dshCache = if ($hostedBuild) { Join-Path $workRoot 'dsh-cache' } else { Join-Path $repoRoot '.work\dsh-runtime-build' }
  $prepareArgs += @('--cache-dir', $dshCache)
  $effectiveSource = if ($DshInstallRoot) { $DshInstallRoot } else { $env:DELTA_DSH_INSTALL_ROOT }
  if ($effectiveSource) {
    $prepareArgs += @('--source', $effectiveSource)
  }
  if ($env:DELTA_DSH_TARBALL) {
    $prepareArgs += @('--tarball', $env:DELTA_DSH_TARBALL)
  }
  elseif (-not $effectiveSource -and $hostedBuild) {
    # A clean central runner has no developer cache. The preparer verifies the
    # locked archive digest before extraction and the install tree before use.
    $lock = Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'engine/lock.json') | ConvertFrom-Json
    $dshVersion = [string]$lock.engine.version
    if ($dshVersion -cnotmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
      throw 'Invalid DSH archive version.'
    }
    $archive = Join-Path $workRoot 'dsh.tgz'
    $uri = "https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-$dshVersion.tgz"
    Invoke-WebRequest -Uri $uri -OutFile $archive -MaximumRedirection 0 -TimeoutSec 120
    $prepareArgs += @('--tarball', $archive)
  }
  & $nodeExe @prepareArgs
  if ($LASTEXITCODE -ne 0) {
    throw "DSH runtime preparation failed with exit $LASTEXITCODE."
  }

  if ($hostedBuild) {
    $nodeArchive = Join-Path $workRoot 'node-win-x64.zip'
    Invoke-WebRequest -Uri ("https://nodejs.org/dist/v{0}/node-v{0}-win-x64.zip" -f $pinnedNode) -OutFile $nodeArchive -TimeoutSec 180
    $nodeArchiveHash = (Get-FileHash -LiteralPath $nodeArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($nodeArchiveHash -cne '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc') {
      throw 'Official Node win-x64 archive digest mismatch.'
    }
    $nodeLicenseRoot = Join-Path $workRoot 'node-license'
    Expand-Archive -LiteralPath $nodeArchive -DestinationPath $nodeLicenseRoot
    $nodeLicensePath = Join-Path $nodeLicenseRoot ("node-v{0}-win-x64\LICENSE" -f $pinnedNode)
  }

  $packageArgs = @(
    (Join-Path $repoRoot 'apps\desktop\scripts\package-delta-portable.mjs'),
    '--output-dir', $outputRoot, '--version', $Version, '--target', $Target,
    '--dsh-runtime', $strictRoot
  )
  if ($hostedBuild) {
    $packageArgs += @('--node-license', $nodeLicensePath)
  }
  & $nodeExe @packageArgs
  if ($LASTEXITCODE -ne 0) {
    throw "Portable staging failed with exit $LASTEXITCODE."
  }
  $completed = $true
  Write-Host 'Delta portable staging completed.'
}
catch {
  if (Test-Path -LiteralPath $stagingRoot) {
    Remove-Item -LiteralPath $stagingRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
  throw
}
finally {
  if (Test-Path -LiteralPath $workRoot) {
    Remove-Item -LiteralPath $workRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (-not $completed -and (Test-Path -LiteralPath $stagingRoot)) {
    Remove-Item -LiteralPath $stagingRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
