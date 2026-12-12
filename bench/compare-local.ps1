# PowerShell 7 on Windows. All three runtimes are required.
param(
  [Parameter(Mandatory)][string]$ForgePath,
  [Parameter(Mandatory)][string]$OutputFile,
  [ValidateRange(1, 99)][int]$Rounds = 7
)
$ErrorActionPreference = "Stop"
$engines = [ordered]@{
  Forge = (Resolve-Path -LiteralPath $ForgePath).Path
  Node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
  Bun = (Get-Command bun.exe -CommandType Application | Select-Object -First 1).Source
}
$names = @($engines.Keys)
$versions = @{}
foreach ($name in $names) {
  $versions[$name] = (& $engines[$name] --version).Trim()
  if ($LASTEXITCODE) { throw "$name version check failed" }
}
$cases = 'startup','idle','loop-bench','json-bench','microtask-bench','promise-chain-bench',
         'timer-bench','web-bench','fs-bench','fs-async-bench'
$rows = [Collections.Generic.List[object]]::new()
$expected = @{}
$temp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("forge-bench-" + [guid]::NewGuid()))

function Measure-ForgeCase($name, $case, $round) {
  $p = [Diagnostics.Process]::new()
  $info = $p.StartInfo
  $info.FileName = $engines[$name]
  $info.WorkingDirectory = $temp.FullName
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.CreateNoWindow = $true
  if ($name -eq 'Forge' -and $case.StartsWith('fs-')) {
    $info.ArgumentList.Add("--allow-read=$case-scratch")
    $info.ArgumentList.Add("--allow-write=$case-scratch")
  }
  $info.ArgumentList.Add((Join-Path $PSScriptRoot "$case.js"))
  $watch = [Diagnostics.Stopwatch]::StartNew()
  try {
    if (!$p.Start()) { throw "Could not start $name" }
    $errors = $p.StandardError.ReadToEndAsync()
    if ($case -eq 'idle') {
      $ready = $p.StandardOutput.ReadLineAsync()
      if (!$ready.Wait(10000) -or $ready.Result -ne 'ready') { throw "$name idle startup failed" }
      Start-Sleep -Milliseconds 150
      $p.Refresh()
      $memory = $p.WorkingSet64 / 1MB
    }
    $output = $p.StandardOutput.ReadToEndAsync()
    if (!$p.WaitForExit(60000)) { throw "$name $case timed out" }
    $watch.Stop()
    $cpu = $p.TotalProcessorTime.TotalMilliseconds
    $lines = $output.Result.Trim() -split '\r?\n'
    if ($p.ExitCode -ne 0 -or $output.Result.Contains('FAILED')) {
      throw "$name $case failed $($errors.Result) $($output.Result)"
    }
  } finally {
    if ($p.Id -and !$p.HasExited) { $p.Kill($true); $p.WaitForExit() }
    $p.Dispose()
  }
  if ($case -eq 'web-bench') {
    if ($lines.Count -ne 5) { throw "Incomplete Web API run for $name" }
    $values = @($lines | ForEach-Object { $_ | ConvertFrom-Json })
  } elseif ($case -eq 'idle') {
    if ($lines[0] -ne 'done' -or $memory -le 0) { throw "Invalid memory sample" }
    $values = @([pscustomobject]@{name='Idle working set';ms=$memory;checksum='done'})
  } else {
    if ($lines.Count -ne 2 -or !$lines[0] -or $lines[1] -notmatch '^work-ms=(\d+)$') {
      throw "Invalid $name $case output $lines"
    }
    $ms = if ($case -eq 'startup') { $watch.Elapsed.TotalMilliseconds } else { [double]$Matches[1] }
    $values = @([pscustomobject]@{name=$case;ms=$ms;checksum=$lines[0]})
  }
  $signature = ($values | ForEach-Object { "$($_.name)=$($_.checksum)" }) -join '|'
  if (!$expected.ContainsKey($case)) { $expected[$case] = $signature }
  if ($expected[$case] -cne $signature) { throw "$name failed $case result check: $signature vs $($expected[$case])" }
  foreach ($v in $values) {
    if (!$v.checksum -or !$v.name -or !([double]$v.ms -gt 0)) { throw "$name invalid sample for $case" }
    if ($round -gt 0) {
      $rows.Add([pscustomobject]@{
        Round=$round; Runtime=$name; Version=$versions[$name]; Benchmark=$v.name
        Value=[math]::Round($v.ms,4); Unit=if ($case -eq 'idle') {'MiB'} else {'ms'}
        Process=$case; ProcessCpuMs=$cpu; Checksum=$v.checksum
      })
    }
  }
}

try {
  for ($round=0; $round -le $Rounds; $round++) {
    foreach ($case in $cases) {
      for ($index=0; $index -lt 3; $index++) {
        Measure-ForgeCase $names[($index + $round) % 3] $case $round
      }
    }
    Write-Host "Round $round completed (0 is warm-up)"
  }
  $rows | Export-Csv -LiteralPath $OutputFile -NoClobber
} finally {
  $target = $temp.FullName
  if ((Split-Path $target -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
      $temp.Name -match '^forge-bench-[0-9a-f-]{36}$') {
    Remove-Item -LiteralPath $target -Force -Recurse
  }
}
