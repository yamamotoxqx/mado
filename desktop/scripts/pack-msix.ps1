# Windows のストア版 (MSIX) を作る (SPEC 6.1)。Windows の CI で `npm run build` のあとに動かす。
#   pwsh desktop/scripts/pack-msix.ps1  →  desktop/build/msix-out/Mado_<版>_x64.msix (未署名。ストアが署名する)
# 要るのは Windows SDK の MakeAppx・MakePri だけ
$ErrorActionPreference = 'Stop'
$desktop = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $desktop
$tauri = Join-Path $desktop 'src-tauri'
$stage = Join-Path $desktop 'build\msix'
$out = Join-Path $desktop 'build\msix-out'

function Find-SdkTool([string]$name) {
  $t = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin' -Directory |
    Where-Object { $_.Name -match '^10\.' -and (Test-Path (Join-Path $_.FullName "x64\$name")) } |
    Sort-Object { [version]$_.Name } | Select-Object -Last 1
  if (-not $t) { throw "Windows SDK の $name が見つかりません" }
  Join-Path $t.FullName "x64\$name"
}
function Run([string]$exe, [string[]]$arguments) {
  & $exe @arguments | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $exe) が失敗しました ($LASTEXITCODE)" }
}
function Setting([string]$name, [string]$default) {
  $v = [Environment]::GetEnvironmentVariable($name)
  if ($v) { $v } else { $default }
}
$makeappx = Find-SdkTool 'makeappx.exe'
$makepri = Find-SdkTool 'makepri.exe'

# 版: tauri.conf.json の 1.2.3 → 1.2.3.0 (4 つ目はストアが使うので必ず 0)
$conf = Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw -Encoding utf8 | ConvertFrom-Json
if ($conf.version -notmatch '^\d+\.\d+\.\d+$') { throw "版の形が違います: $($conf.version)" }
$version = "$($conf.version).0"

# 集める (target\release には中間のファイルが多いので、要るものだけ)
foreach ($d in $stage, $out) {
  if (Test-Path $d) { Remove-Item $d -Recurse -Force }
  New-Item -ItemType Directory $d -Force | Out-Null
}
Copy-Item (Join-Path $tauri 'target\release\mado.exe') (Join-Path $stage 'Mado.exe')
Copy-Item (Join-Path $tauri 'binaries\mado-server-x86_64-pc-windows-msvc.exe') (Join-Path $stage 'mado-server.exe')
Copy-Item (Join-Path $repo 'public') (Join-Path $stage 'public') -Recurse
Copy-Item (Join-Path $desktop 'msix\Assets') (Join-Path $stage 'Assets') -Recurse

# 既定は Partner Center で予約した値 (パッケージに書かれて公開される)
$values = @{
  IDENTITY_NAME          = Setting 'MSIX_IDENTITY_NAME' 'yamamotoxqx.Mado-RecorderWebcam'
  PUBLISHER              = Setting 'MSIX_PUBLISHER' 'CN=0498DB80-8447-45A4-82EF-359352D48BC9'
  PUBLISHER_DISPLAY_NAME = Setting 'MSIX_PUBLISHER_DISPLAY_NAME' 'yamamotoxqx'
  VERSION                = $version
}
$xml = Get-Content (Join-Path $desktop 'msix\AppxManifest.xml') -Raw -Encoding utf8
foreach ($k in $values.Keys) { $xml = $xml.Replace("{{$k}}", [System.Security.SecurityElement]::Escape($values[$k])) }
$manifest = Join-Path $stage 'AppxManifest.xml'
[IO.File]::WriteAllText($manifest, $xml, [Text.UTF8Encoding]::new($false))
if (([regex]::Replace($xml, '(?s)<!--.*?-->', '')) -match '\{\{') { throw 'マニフェストに埋まっていない印があります' }

# resources.pri (targetsize の付いたアイコンを効かせる)。言語ごとに分けない (1 つのパッケージに全部入れる)
$pricfg = Join-Path $desktop 'build\priconfig.xml'
Run $makepri @('createconfig', '/cf', $pricfg, '/dq', 'ja-JP_en-US', '/o')
$cfg = [xml](Get-Content $pricfg -Raw)
$cfg.SelectNodes("//*[local-name()='packaging']") | ForEach-Object { [void]$_.ParentNode.RemoveChild($_) }
$cfg.Save($pricfg)
Run $makepri @('new', '/pr', $stage, '/cf', $pricfg, '/mn', $manifest, '/of', (Join-Path $stage 'resources.pri'), '/o')

$msix = Join-Path $out "Mado_${version}_x64.msix"
Run $makeappx @('pack', '/d', $stage, '/p', $msix, '/o')

# 中身を確かめる
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($msix)
$names = $zip.Entries | ForEach-Object { [Uri]::UnescapeDataString($_.FullName) }
$zip.Entries | ForEach-Object { '{0,12:N0}  {1}' -f $_.Length, [Uri]::UnescapeDataString($_.FullName) } | Out-Host
$zip.Dispose()
foreach ($need in 'Mado.exe', 'mado-server.exe', 'public/viewer.html', 'resources.pri', 'AppxManifest.xml') {
  if ($names -notcontains $need) { throw "$need が入っていません" }
}
Write-Host "MSIX: $msix ($([math]::Round((Get-Item $msix).Length / 1MB, 1)) MB)"
Write-Host "  $($values.IDENTITY_NAME) / $($values.PUBLISHER) / $version"
Write-Host "  sha256 $((Get-FileHash $msix -Algorithm SHA256).Hash.ToLower())"
