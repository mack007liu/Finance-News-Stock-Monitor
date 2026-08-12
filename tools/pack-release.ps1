# 打干净发布包（不含 tools / IDE / git）
# 用法: powershell -ExecutionPolicy Bypass -File tools\pack-release.ps1

$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

$manifestPath = Join-Path $root 'manifest.json'
if (-not (Test-Path $manifestPath)) { throw "manifest.json not found at $root" }

$manifestText = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)
if ($manifestText -notmatch '"version"\s*:\s*"([^"]+)"') {
  throw 'Cannot parse version from manifest.json'
}
$version = $Matches[1]

$dist = Join-Path $root 'dist'
$stage = Join-Path $dist ("stage-" + $version)
$zipName = "Finance-Discipline-Executor-$version.zip"
$zipPath = Join-Path $dist $zipName

$includeFiles = @(
  'manifest.json',
  'newtab.html',
  'newtab.js',
  'styles.css',
  'background.js',
  'license.js',
  'discipline.js',
  'disciplineEngine.js',
  'disciplineTime.js',
  'disciplineMarket.js',
  'communityLinks.js',
  'community.js',
  'community.html',
  'aiAssistant.js',
  'symbolSectorMap.json',
  'cnEtfMeta.json',
  'privacy.html',
  'PRIVACY.md',
  'RELEASE.md',
  'icon16.png',
  'icon48.png',
  'icon128.png'
)

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
New-Item -ItemType Directory -Path $dist -Force | Out-Null

foreach ($f in $includeFiles) {
  $src = Join-Path $root $f
  if (-not (Test-Path $src)) { throw "Missing required file: $f" }
  Copy-Item $src (Join-Path $stage $f)
}

$assetsSrc = Join-Path $root 'assets'
$assetsDst = Join-Path $stage 'assets'
New-Item -ItemType Directory -Path $assetsDst | Out-Null
$wechatQr = Join-Path $assetsSrc 'wechat-contact.png'
if (-not (Test-Path $wechatQr)) { throw 'Missing assets/wechat-contact.png' }
Copy-Item $wechatQr (Join-Path $assetsDst 'wechat-contact.png')
$groupQr = Join-Path $assetsSrc 'wechat-group-qr.png'
if (-not (Test-Path $groupQr)) { throw 'Missing assets/wechat-group-qr.png' }
Copy-Item $groupQr (Join-Path $assetsDst 'wechat-group-qr.png')
# 收款码已改为联系作者开通，不打入 pay-*.png

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zipPath)
Remove-Item $stage -Recurse -Force

$bad = New-Object System.Collections.Generic.List[string]
$zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
try {
  foreach ($e in $zip.Entries) {
    $n = $e.FullName.Replace('\', '/')
    if ($n -match '(^|/)(tools|\.git|\.idea|\.vscode|\.gitee)(/|$)' -or $n -match 'gen-license|src-backup|pay-wechat|pay-alipay') {
      [void]$bad.Add($n)
    }
  }
  $names = @($zip.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
} finally {
  $zip.Dispose()
}

if ($bad.Count -gt 0) {
  throw ("Zip contains forbidden entries: " + ($bad -join ', '))
}

$required = @('manifest.json', 'privacy.html', 'background.js', 'license.js', 'assets/wechat-contact.png')
foreach ($r in $required) {
  if (-not ($names | Where-Object { $_.Replace('\','/') -eq $r })) {
    throw "Zip missing required entry: $r (have: $($names -join ', '))"
  }
}

Write-Host "OK: $zipPath"
Write-Host ("Size: {0} KB" -f [math]::Round((Get-Item $zipPath).Length / 1KB, 1))
Write-Host "Entries:"
$names | Sort-Object | ForEach-Object { Write-Host ("  " + $_) }
