param(
  [Parameter(Mandatory = $true)]
  [string]$TargetRoot
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $TargetRoot -PathType Container)) {
  throw "central-ci: target root is required"
}

# Delta's product tree lives under projects/delta (ADR-0080 layout); the phases below run there.
# Changed-file paths from git stay repository-relative, and detect-ci-path.sh normalizes them.
$ProductRoot = Join-Path $TargetRoot "projects/delta"
Set-Location $ProductRoot
$runPython = $true
$runRustTests = $false

if ($env:CENTRAL_CI_PR_NUMBER -ne "0") {
  $changedFiles = git diff --name-only "$env:CENTRAL_CI_BASE_SHA...$env:CENTRAL_CI_HEAD_SHA"
  if ($LASTEXITCODE -ne 0) {
    throw "central-ci: failed to read changed files"
  }

  $selectedText = $changedFiles | bash scripts/detect-ci-path.sh
  if ($LASTEXITCODE -ne 0) {
    throw "central-ci: failed to detect changed areas"
  }

  $selected = @{}
  foreach ($line in $selectedText) {
    if ($line -match '^([a-z_]+)=(true|false)$') {
      $selected[$matches[1]] = $matches[2]
    }
  }

  $runPython = $selected["python"] -eq "true"
  $runRustTests = $selected["rust"] -eq "true"
  if (-not $runPython -and -not $runRustTests) {
    Write-Host "central-ci: Windows Python and Rust checks not required for this PR."
    exit 0
  }
}

if ($runRustTests) {
  Write-Host "central-ci: Windows Rust tests selected; running delta-core tests."
  cargo test --locked --manifest-path (Join-Path $ProductRoot "crates/delta-core/Cargo.toml")
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $runPython) {
  Write-Host "central-ci: Windows Python checks not required for this PR."
  exit 0
}

$pythonVersion = (Get-Content .python-version -Raw).Trim()
python -m pip install --disable-pip-version-check uv==0.12.3
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

uv python install $pythonVersion
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$env:UV_PYTHON = $pythonVersion
uv sync --locked --extra dev
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

uv pip check --python .venv\Scripts\python.exe
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

node "$env:CENTRAL_CI_AW_ROOT\tests\run-pack.mjs" delta "$ProductRoot"
exit $LASTEXITCODE
