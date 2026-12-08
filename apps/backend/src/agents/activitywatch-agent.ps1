# Scheduled ActivityWatch uploader; runs in Windows PowerShell 5.1 or later.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$dir = Join-Path $env:LOCALAPPDATA 'aw-aurboda'
$config = Get-Content -Raw -LiteralPath (Join-Path $dir 'config.json') | ConvertFrom-Json
$awUrl = if ($env:AW_URL) { $env:AW_URL.TrimEnd('/') } else { 'http://localhost:5600' }
$awCredential = $null
$keyPath = Join-Path $dir 'aw-key.xml'
if (Test-Path -LiteralPath $keyPath) {
  $uri = [uri]$awUrl
  $ip = $null
  $loopback = $uri.Host -ieq 'localhost' -or ([Net.IPAddress]::TryParse($uri.DnsSafeHost, [ref]$ip) -and [Net.IPAddress]::IsLoopback($ip))
  if (-not $loopback -or $uri.Scheme -notin 'http','https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
    throw 'A local ActivityWatch key requires a loopback ActivityWatch URL.'
  }
  $awCredential = Import-Clixml -LiteralPath $keyPath
  if ($awCredential -isnot [Management.Automation.PSCredential] -or $awCredential.Password.Length -eq 0) {
    throw 'Invalid local ActivityWatch API key. Reconfigure the key using the installer.'
  }
}
$config.url = $config.url.TrimEnd('/')
$identity = ConvertTo-Json -InputObject @($awUrl, $config.url, $config.device_name, $config.token) -Compress
$sha = [Security.Cryptography.SHA256]::Create()
try {
  $scope = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity))).Replace('-', '').ToLowerInvariant()
} finally { $sha.Dispose() }
$captureTabs = $config.browser -eq $true
if ($captureTabs) {
  $stateFile = Join-Path $dir "coverage-browser-v1-$scope.json"
} else {
  $stateFile = Join-Path $dir "coverage-v2-$scope.json"
}
$legacyStateFile = Join-Path $dir 'coverage-v2.json'
$epoch = [datetimeoffset]'1970-01-01T00:00:00Z'
$begin = [long]-9223372036854
$pageSize = 500
$batchSize = 250
$invariant = [Globalization.CultureInfo]::InvariantCulture
if ($env:AW_SYNC_FROM) {
  $rewind = [datetimeoffset]::ParseExact($env:AW_SYNC_FROM, "yyyy-MM-dd'T'HH:mm:ss'Z'", $invariant,
    [Globalization.DateTimeStyles]::AssumeUniversal).ToUnixTimeMilliseconds()
}
$stats = @{ confirmed = 0 }

function Format-Time([long]$ms) {
  return $epoch.AddMilliseconds($ms).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", $invariant)
}

function Get-Millis($value) {
  if ($value -is [datetime]) { return ([datetimeoffset]$value).ToUnixTimeMilliseconds() }
  return [datetimeoffset]::Parse([string]$value, $invariant).ToUnixTimeMilliseconds()
}

function Get-AwJson([string]$path) {
  $request = [Net.HttpWebRequest]::Create($awUrl + '/api/0/' + $path)
  $request.AllowAutoRedirect = $false
  $request.Proxy = $null
  $request.Timeout = 30000
  $request.ReadWriteTimeout = 30000
  if ($awCredential) {
    $request.Headers['Authorization'] = 'Bearer ' + $awCredential.GetNetworkCredential().Password
  }
  try {
    $response = $request.GetResponse()
  } catch [Net.WebException] {
    if (-not $_.Exception.Response) { throw 'Local ActivityWatch is unreachable; check the watcher and its URL.' }
    $status = [int]$_.Exception.Response.StatusCode
    $_.Exception.Response.Dispose()
    if ($status -in 401, 403) {
      throw [UnauthorizedAccessException]::new('Local ActivityWatch access denied. Configure its local API key.')
    }
    throw "Local ActivityWatch returned HTTP $status."
  }
  try {
    if ([int]$response.StatusCode -ne 200) { throw "Local ActivityWatch returned HTTP $([int]$response.StatusCode)." }
    $reader = [IO.StreamReader]::new($response.GetResponseStream(), [Text.Encoding]::UTF8)
    try { $json = $reader.ReadToEnd() } finally { $reader.Dispose() }
  } finally { $response.Dispose() }
  return ,(ConvertFrom-Json -InputObject $json)
}

function Set-Coverage([string]$bucket, [long]$stop) {
  $coverage[$bucket] = $stop
  $tmp = $stateFile + '.tmp'
  [IO.File]::WriteAllText($tmp, ($coverage | ConvertTo-Json -Compress))
  if ([IO.File]::Exists($stateFile)) {
    [IO.File]::Replace($tmp, $stateFile, $stateFile + '.bak')
  } else {
    [IO.File]::Move($tmp, $stateFile)
  }
}

function Read-Pages([string]$bucket, [long]$low, [long]$high, [scriptblock]$visit) {
  $path = 'buckets/' + [uri]::EscapeDataString($bucket) + '/events'
  $pending = New-Object System.Collections.Stack
  $pending.Push(@($low, $high))
  while ($pending.Count -gt 0) {
    $pair = $pending.Pop()
    $left = $pair[0]
    $right = $pair[1]
    $bounds = 'end=' + (Format-Time $right)
    if ($left -ne $begin) { $bounds += '&start=' + (Format-Time $left) }
    $events = Get-AwJson ("${path}?${bounds}&limit=$pageSize")
    if ($events.Count -eq $pageSize) {
      if ($right - $left -gt 1) {
        $mid = $left + [long][math]::Floor(($right - $left) / 2)
        $pending.Push(@($mid, $right))
        $pending.Push(@($left, $mid))
        continue
      }
      $count = Get-AwJson ("${path}/count?${bounds}")
      $events = Get-AwJson ("${path}?${bounds}&limit=" + ([long]$count + 1))
      if ($events.Count -ne $count) { throw 'ActivityWatch changed during a dense page; retrying next run.' }
    }
    $rows = New-Object 'System.Collections.Generic.List[object]'
    foreach ($item in $events) {
      $start = Get-Millis $item.timestamp
      if ($start -le $left -or $start + [math]::Round($item.duration * 1000) -ge $right) {
        $item = Get-AwJson ($path + '/' + [long]$item.id)
      }
      $rows.Add($item)
    }
    & $visit $right $rows.ToArray()
  }
}

function Get-Context([string]$kind, $machine, [long]$from, [long]$until) {
  foreach ($entry in $buckets.PSObject.Properties) {
    if ($entry.Name -like '*-synced-from-*' -or $entry.Value.type -ne $kind -or $entry.Value.hostname -ne $machine) { continue }
    $seen = @{}
    Read-Pages $entry.Name $from $until {
      param($stop, $rows)
      foreach ($row in $rows) { $seen[[string]$row.id] = $row }
    }
    foreach ($raw in $seen.Values) { [pscustomobject]@{ bucket = $entry.Name; event = $raw } }
  }
}

function Get-BrowserFamily([string]$value) {
  $binary = ($value.Replace('\', '/').Split('/')[-1] -replace '(\.app|\.exe)$', '').ToLowerInvariant()
  switch -Regex ($binary -replace '[^a-z0-9]', '') {
    '^(chrome|googlechrome|googlechromestable|comgooglechrome)$' { return 'chrome' }
    '^(chromium|chromiumbrowser|orgchromiumchromium)$' { return 'chromium' }
    '^(firefox|firefoxesr|firefoxdeveloperedition|orgmozillafirefox)$' { return 'firefox' }
    '^(edge|msedge|microsoftedge|microsoftedgestable|commicrosoftedgemac)$' { return 'edge' }
    '^(brave|bravebrowser|combravebrowser)$' { return 'brave' }
    '^(safari|comapplesafari)$' { return 'safari' }
    '^(opera|comoperasoftwareopera)$' { return 'opera' }
    '^(vivaldi|vivaldistable|comvivaldivivaldi)$' { return 'vivaldi' }
    '^(arc|companythebrowserbrowser)$' { return 'arc' }
    '^(zen|zenbrowser)$' { return 'zen' }
  }
}

function Get-SafeText($value) {
  $address = '://|www\.|[^\s]*[./][^\s]*[?#@]|[^\s/@]+@[^\s/@]+[/#?]|' +
    '[^\s/:@]+:[^\s/@]*@(?:\[[^\]\s/]+\]|[\w.-]+)|' +
    '\b[\w-]+\?[^\s=]+=\S*|' +
    '(?:\blocalhost|\b[\w-]+:\d+|\[[0-9a-f:.]+(?:%[\w.~-]+)?\](?::\d+)?)[?#]\S'
  if ($value -isnot [string] -or $value -match $address) { return '' }
  return $value
}

function Get-Site($data) {
  $uri = $null
  if (-not [uri]::TryCreate([string]$data.url, 'Absolute', [ref]$uri)) { return }
  if ($uri.Scheme -notin 'http','https' -or -not $uri.Host) { return }
  $name = $uri.IdnHost.ToLowerInvariant().TrimEnd('.')
  if ($name -notmatch '^[a-z0-9.\[\]:_-]{1,255}$') { return }
  $site = [ordered]@{ hostname = $name }
  if ($uri.AbsolutePath.Length -le 8192) { $site.path = $uri.AbsolutePath }
  return $site
}

function Add-BrowserContext($record, $window, [object[]]$tabs) {
  $native = $window.raw.data
  if ((Get-BrowserFamily $record.app) -or (Get-Site $native)) { $record.title = Get-SafeText $record.title }
  if ($native.incognito -eq $true) { $record.title = ''; $record.browser_segments = @(); return }
  $family = Get-BrowserFamily $record.app
  $hits = @($tabs | Where-Object { $family -and $_.family -eq $family -and $_.start -lt $window.stop -and $_.stop -gt $window.start })
  $bounds = New-Object 'System.Collections.Generic.SortedSet[long]'
  [void]$bounds.Add($window.start)
  [void]$bounds.Add($window.stop)
  foreach ($tab in $hits) {
    [void]$bounds.Add([math]::Max([long]$window.start, [long]$tab.start))
    [void]$bounds.Add([math]::Min([long]$window.stop, [long]$tab.stop))
    if ($tab.data.incognito -eq $true) { $record.title = ''; $record.browser_segments = @() }
  }
  $segments = New-Object 'System.Collections.Generic.List[object]'
  $lastKey = ''
  $lastStop = $null
  $left = $window.start
  foreach ($right in $bounds) {
    if ($right -le $left) { continue }
    $active = @($hits | Where-Object { $_.start -le $left -and $_.stop -gt $left })
    $fields = $null
    if ($active.Count -eq 0) {
      $fields = Get-Site $native
      if ($fields -and $record.title) { $fields.title = $record.title }
    } elseif (-not ($active | Where-Object { $_.data.incognito -eq $true })) {
      $data = ($active | Sort-Object start,bucket,id | Select-Object -Last 1).data
      $fields = Get-Site $data
      if ($fields) {
        foreach ($key in 'title','tab_group','tab_group_color') {
          $text = Get-SafeText $data.$key
          if ($text) { $fields[$key] = $text }
        }
        if ($data.audible -is [bool]) { $fields.audible = $data.audible }
      }
    }
    if ($fields) {
      $key = $fields | ConvertTo-Json -Compress
      if ($segments.Count -gt 0 -and $key -ceq $lastKey -and $lastStop -eq $left) {
        $segment = $segments[$segments.Count - 1]
        $segment.duration_sec = [math]::Round(($right - $window.start) / 1000 - $segment.offset_sec, 3)
      } else {
        $fields.offset_sec = ($left - $window.start) / 1000
        $fields.duration_sec = ($right - $left) / 1000
        $segments.Add($fields)
      }
      $lastKey = $key
      $lastStop = $right
    }
    $left = $right
  }
  if ($segments.Count) { $record.browser_segments = $segments.ToArray() }
}

function Get-Records([string]$windowBucket, [object[]]$windowRows) {
  if ($windowRows.Count -eq 0) { return }
  $machine = $buckets.PSObject.Properties[$windowBucket].Value.hostname
  $lowTime = [long]::MaxValue
  $highTime = [long]::MinValue
  $timed = foreach ($row in $windowRows) {
    $ms = Get-Millis $row.timestamp
    if ($captureTabs) {
      $endMs = $ms + [long][math]::Floor($row.duration * 1000 + 1e-8)
    } else {
      $endMs = $ms + [long][math]::Round($row.duration * 1000)
    }
    $lowTime = [math]::Min($lowTime, $ms)
    $highTime = [math]::Max($highTime, $endMs)
    [pscustomobject]@{ raw = $row; start = $ms; stop = $endMs }
  }
  $away = foreach ($ctx in (Get-Context 'afkstatus' $machine $lowTime ($highTime + 1))) {
    if ($ctx.event.data.status -eq 'afk') {
      $ms = Get-Millis $ctx.event.timestamp
      [pscustomobject]@{ start = $ms; stop = $ms + [long][math]::Round($ctx.event.duration * 1000) }
    }
  }
  $tabs = @()
  if ($captureTabs -and $machine -and $machine -ine 'unknown' -and ($timed | Where-Object { Get-BrowserFamily $_.raw.data.app } | Select-Object -First 1)) {
    $tabs = @(foreach ($ctx in (Get-Context 'web.tab.current' $machine $lowTime ($highTime + 1))) {
      $raw = $ctx.event
      $browser = $raw.data.browser
      if (-not $browser) { $browser = (($ctx.bucket -split '_', 2)[0] -replace '^aw-watcher-web-', '') }
      $family = Get-BrowserFamily $browser
      if ($family) {
        $ms = Get-Millis $raw.timestamp
        [pscustomobject]@{ start = $ms; stop = $ms + [long][math]::Round($raw.duration * 1000)
          family = $family; bucket = $ctx.bucket; id = $raw.id; data = $raw.data }
      }
    })
  }
  foreach ($window in $timed) {
    if (-not $window.raw.data.app) { continue }
    $idle = $false
    foreach ($period in $away) {
      if ($window.start -ge $period.start -and $window.stop -le $period.stop) { $idle = $true; break }
    }
    if ($idle) { continue }
    $record = [ordered]@{ timestamp = Format-Time $window.start; duration = $window.raw.duration
      app = $window.raw.data.app; title = [string]$window.raw.data.title }
    if ($captureTabs) { Add-BrowserContext $record $window $tabs }
    $record
  }
}

function Send-Records([object[]]$records) {
  for ($i = 0; $i -lt $records.Count; $i += $batchSize) {
    $part = @($records[$i..([math]::Min($records.Count, $i + $batchSize) - 1)])
    $payload = @{ device_name = $config.device_name; events = $part } | ConvertTo-Json -Depth 8 -Compress
    $reply = Invoke-RestMethod -Uri ($config.url + '/sync/activitywatch') -Method Post -TimeoutSec 60 -MaximumRedirection 0 `
      -ContentType 'application/json; charset=utf-8' -Headers @{ Authorization = 'Bearer ' + $config.token } `
      -Body ([Text.Encoding]::UTF8.GetBytes($payload))
    if ($reply.success -isnot [bool] -or -not $reply.success -or $reply.result.status -cne 'success') {
      throw 'Aurboda did not acknowledge the upload.'
    }
    $stats.confirmed += $part.Count
  }
}

function Invoke-Upload {
  try {
    $buckets = Get-AwJson 'buckets/'
  } catch [UnauthorizedAccessException] {
    throw
  } catch {
    $buckets = $null
  }
  $windows = @()
  if ($buckets) {
    $windows = @($buckets.PSObject.Properties | Where-Object {
        $_.Name -notlike '*-synced-from-*' -and $_.Value.type -eq 'currentwindow'
    } | Sort-Object Name)
  }
  if ($windows.Count -eq 0) {
    Write-Output 'No aw-watcher-window bucket found - is ActivityWatch running?'
    return
  }
  $coverage = @{}
  if (-not $captureTabs -and -not (Test-Path -LiteralPath $stateFile) -and (Test-Path -LiteralPath $legacyStateFile)) {
    # The unscoped file is taken to belong to the first configuration that runs after the upgrade.
    [IO.File]::Move($legacyStateFile, $stateFile)
  }
  if (Test-Path -LiteralPath $stateFile) {
    try { $saved = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json } catch { $saved = $null }
    $valid = $saved -is [Management.Automation.PSCustomObject]
    if ($valid) {
      foreach ($item in $saved.PSObject.Properties) {
        if ($item.Value -isnot [int] -and $item.Value -isnot [long]) { $valid = $false; break }
        $cursor = [long]$item.Value
        $coverage[$item.Name] = if ($env:AW_SYNC_FROM) { [math]::Min($cursor, $rewind) } else { $cursor }
      }
    }
    if (-not $valid) {
      # Left in place: the next checkpoint replaces it.
      $coverage = @{}
      [Console]::Error.WriteLine("Ignoring unreadable checkpoint file $stateFile; reading the history again")
    }
  }
  $end = [datetimeoffset]::UtcNow.ToUnixTimeMilliseconds() - 300000
  $recent = $end - 3600000
  foreach ($windowBucket in $windows.Name) {
    Read-Pages $windowBucket $recent $end {
      param($stop, $rows)
      Send-Records @(Get-Records $windowBucket $rows)
    }
  }
  $timer = [diagnostics.stopwatch]::StartNew()
  foreach ($windowBucket in $windows.Name) {
    $cursor = if ($coverage.ContainsKey($windowBucket)) { [long]$coverage[$windowBucket] } else { $begin }
    if ($cursor -lt $recent) {
      Read-Pages $windowBucket $cursor $recent {
        param($stop, $rows)
        Send-Records @(Get-Records $windowBucket $rows)
        Set-Coverage $windowBucket $stop
        if ($timer.Elapsed.TotalSeconds -ge 75) {
          Write-Host "Backfill through $(Format-Time $stop) for $windowBucket; acknowledged $($stats.confirmed) events."
          throw [OperationCanceledException]::new('Resume backfill on the next run')
        }
      }
    }
    Set-Coverage $windowBucket ([math]::Max([long]$end, [long]$cursor))
  }
  Write-Output "Up to date through $(Format-Time $end); acknowledged $($stats.confirmed) events."
}

try {
  $lock = [IO.File]::Open((Join-Path $dir 'sync.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch [IO.IOException] {
  if (($_.Exception.HResult -band 65535) -in 32, 33) { exit 0 }
  throw
}
try { Invoke-Upload } catch [OperationCanceledException] {
  if ($_.Exception.Message -ne 'Resume backfill on the next run') { throw }
} finally { $lock.Dispose() }
