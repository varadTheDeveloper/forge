<#
.SYNOPSIS
  Run Forge's offline checks on an existing Windows development machine.
  Requires PowerShell 7, Node 24 or newer, cached TypeScript 5.9.3 and Python.
  -Build uses the pinned local engine and the runtime suite.
  -Core includes the independent MSVC tests.
#>
param(
  [string]$Python = "python",
  [string]$EngineDir = "C:\forge-engine\esr153",
  [string]$InstallDir,
  [switch]$Build,
  [switch]$Core
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ($Build -and !$InstallDir) {
  throw "Supply -InstallDir for this checkout's build output."
}
if ($Build) {
  $InstallDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InstallDir)
}

function Invoke-ForgeCheck([string]$Label, [scriptblock]$Action) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Label failed (exit $LASTEXITCODE)" }
  Write-Host ("[local] {0} passed in {1:N2}s" -f $Label, $timer.Elapsed.TotalSeconds)
}

Push-Location -LiteralPath $root
try {
  Invoke-ForgeCheck "Test syntax" { node --experimental-vm-modules tools/ci/check-test-syntax.mjs }
  Invoke-ForgeCheck "Generated web APIs" { & $Python tools/gen-webapis.py --check }
  Invoke-ForgeCheck "WPT coverage" { & $Python tools/wpt-coverage.py --check }
  Invoke-ForgeCheck "Types" { npx --offline --yes --package=typescript@5.9.3 -- tsc -p types/test }
  if ($Build) {
    Invoke-ForgeCheck "Engine build and runtime tests" {
      & ./tools/build.ps1 -EngineDir $EngineDir -InstallDir $InstallDir -Python $Python -Test
    }
    $exe = Join-Path $InstallDir "forge.exe"
    foreach ($test in Get-ChildItem -LiteralPath tests/manual -Filter "*-interop.mjs" -File) {
      Invoke-ForgeCheck $test.BaseName { node $test.FullName $exe }
    }
  }
  if ($Core) {
    Invoke-ForgeCheck "MSVC core tests" { & ./tools/ci/forge-core-tests.ps1 }
  }
} finally {
  Pop-Location
}
