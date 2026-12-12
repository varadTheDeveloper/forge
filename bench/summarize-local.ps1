param(
  [Parameter(Mandatory)][string]$InputFile,
  [ValidateRange(1, 99)][int]$Rounds = 7
)
$ErrorActionPreference = 'Stop'
$engines = 'Forge','Node','Bun'
$cases = 'startup','idle','loop-bench','json-bench','microtask-bench','promise-chain-bench',
         'timer-bench','web-bench','fs-bench','fs-async-bench'
$culture = [Globalization.CultureInfo]::InvariantCulture
$versions = @{}
$checksums = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
$samples = [Collections.Generic.Dictionary[string,double]]::new([StringComparer]::Ordinal)
$web = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)

function Get-Median([double[]]$Values) {
  [Array]::Sort($Values)
  $mid = $Values.Length -shr 1
  if ($Values.Length % 2) { return $Values[$mid] }
  return $Values[$mid - 1] + ($Values[$mid] - $Values[$mid - 1]) / 2
}

foreach ($row in (Import-Csv -LiteralPath $InputFile)) {
  $engine = $row.Runtime
  $case = $row.Process
  $name = $row.Benchmark
  if ($engine -cnotin $engines -or $case -cnotin $cases) { throw "Unknown runtime or process: $engine $case" }
  if ($row.Round -cnotmatch '^[1-9][0-9]?$' -or [int]$row.Round -gt $Rounds) { throw "Invalid round: $($row.Round)" }
  if ([string]::IsNullOrWhiteSpace($row.Version)) { throw "Missing version for $engine" }
  if ($versions.ContainsKey($engine) -and $versions[$engine] -cne $row.Version) { throw "Version changed for $engine" }
  $versions[$engine] = $row.Version
  $unit = if ($case -ceq 'idle') { 'MiB' } else { 'ms' }
  if ($row.Unit -cne $unit) { throw "Invalid unit for $case" }
  if ([string]::IsNullOrWhiteSpace($name) -or $name -match '[|\r\n]') { throw "Invalid benchmark name: $name" }
  if ($case -ceq 'web-bench') {
    [void]$web.Add($name)
  } else {
    $expected = if ($case -ceq 'idle') { 'Idle working set' } else { $case }
    if ($name -cne $expected) { throw "Unexpected benchmark for $case`: $name" }
  }
  $id = "$case|$name"
  if ([string]::IsNullOrWhiteSpace($row.Checksum)) { throw "Missing checksum for $id" }
  if ($checksums.ContainsKey($id) -and $checksums[$id] -cne $row.Checksum) { throw "Checksum mismatch for $id" }
  $checksums[$id] = $row.Checksum
  $value = 0.0
  if (![double]::TryParse($row.Value, [Globalization.NumberStyles]::Float, $culture, [ref]$value) -or
      ![double]::IsFinite($value) -or $value -le 0) { throw "Invalid value for $id" }
  $key = "$engine|$id|$($row.Round)"
  if (!$samples.TryAdd($key, $value)) { throw "Duplicate sample: $key" }
}
if ($web.Count -ne 5) { throw "Expected five web benchmarks, found $($web.Count)" }

$lines = [Collections.Generic.List[string]]::new()
$lines.Add("| Benchmark | Unit | Forge | Node | Bun | Lowest median |")
$lines.Add("| --- | --- | ---: | ---: | ---: | --- |")
foreach ($case in $cases) {
  $names = switch -CaseSensitive ($case) {
    'web-bench' { $web | Sort-Object -CaseSensitive }
    'idle' { 'Idle working set' }
    default { $case }
  }
  $unit = if ($case -ceq 'idle') { 'MiB' } else { 'ms' }
  foreach ($name in $names) {
    $medians = @{}
    foreach ($engine in $engines) {
      $values = for ($round = 1; $round -le $Rounds; $round++) {
        $key = "$engine|$case|$name|$round"
        if (!$samples.ContainsKey($key)) { throw "Missing sample: $key" }
        $samples[$key]
      }
      $medians[$engine] = Get-Median $values
    }
    $best = ($medians.Values | Measure-Object -Minimum).Minimum
    $winners = ($engines | Where-Object { $medians[$_] -eq $best }) -join ', '
    $cells = ($engines | ForEach-Object { $medians[$_].ToString('0.#####', $culture) }) -join ' | '
    $lines.Add("| $name | $unit | $cells | $winners |")
  }
}
"## Local benchmark medians ($Rounds rounds)"
''
($engines | ForEach-Object {
  if ($versions[$_].StartsWith("$_ ")) { $versions[$_] } else { "$_ $($versions[$_])" }
}) -join ' · '
''
$lines
