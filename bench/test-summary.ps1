$ErrorActionPreference = 'Stop'
$summary = Join-Path $PSScriptRoot 'summarize-local.ps1'
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("forge-summary-" + [guid]::NewGuid() + '.csv')
$cases = 'startup','idle','loop-bench','json-bench','microtask-bench','promise-chain-bench',
         'timer-bench','web-bench','fs-bench','fs-async-bench'

function Invoke-Fixture($Rows, $Rounds) {
  $Rows | Export-Csv -LiteralPath $fixture
  & $summary -InputFile $fixture -Rounds $Rounds
}

function Assert-Rejected($Rows, $Pattern) {
  try { $null = Invoke-Fixture $Rows 3 }
  catch {
    if ($_.Exception.Message -notmatch $Pattern) { throw }
    return
  }
  throw "Expected rejection matching $Pattern"
}

try {
  $rows = foreach ($round in 1..3) {
    foreach ($engine in 'Forge','Node','Bun') {
      foreach ($case in $cases) {
        $names = switch ($case) {
          'web-bench' { 'web-a','web-b','web-c','web-d','web-e' }
          'idle' { 'Idle working set' }
          default { $case }
        }
        foreach ($name in $names) {
          [pscustomobject]@{
            Round = $round; Runtime = $engine; Version = "$engine-1"; Benchmark = $name
            Value = @(9, 2, 5)[$round - 1] + @{Forge=0; Node=1; Bun=2}[$engine]
            Unit = if ($case -eq 'idle') { 'MiB' } else { 'ms' }
            Process = $case; ProcessCpuMs = 1; Checksum = "ok-$name"
          }
        }
      }
    }
  }
  $odd = Invoke-Fixture $rows 3
  if ($odd -cnotcontains '| startup | ms | 5 | 6 | 7 | Forge |') { throw 'Odd median failed' }
  if ($odd -cnotcontains '| Idle working set | MiB | 5 | 6 | 7 | Forge |') { throw 'Idle summary failed' }
  if (@($odd | Where-Object { $_ -like '| web-*' }).Count -ne 5) { throw 'Web summary failed' }
  $even = Invoke-Fixture ($rows | Where-Object Round -le 2) 2
  if ($even -cnotcontains '| startup | ms | 5.5 | 6.5 | 7.5 | Forge |') { throw 'Even median failed' }
  Assert-Rejected ($rows + $rows[0]) 'Duplicate sample'
  Assert-Rejected $rows[1..($rows.Count - 1)] 'Missing sample'
  $rows[0].Checksum = 'wrong'
  Assert-Rejected $rows 'Checksum mismatch'
  'Summary tests passed'
} finally {
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Force }
}
