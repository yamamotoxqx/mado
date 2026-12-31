# 作った MSIX が Windows に入るか・起動するかを、CI のランナーの中だけで確かめる (SPEC 6.1)。
# その場で作る使い捨ての証明書で、写しに署名して入れる。証明書と写しは外に出さない
#   -Step install … 署名して入れる   -Step command … コマンド mado が答えるか   -Step launch … 起動して 8080 が応答するか
param([Parameter(Mandatory)][ValidateSet('install', 'command', 'launch')][string]$Step)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw '証明書を PC に入れるので、CI の中だけで動かします' }
$desktop = Split-Path -Parent $PSScriptRoot
[xml]$m = Get-Content (Join-Path $desktop 'build\msix\AppxManifest.xml') -Raw -Encoding utf8
$name = $m.Package.Identity.Name

if ($Step -eq 'install') {
  $src = Get-ChildItem (Join-Path $desktop 'build\msix-out\*.msix') | Select-Object -First 1
  $copy = Join-Path $env:RUNNER_TEMP 'mado-test.msix'
  Copy-Item $src.FullName $copy -Force
  $cert = New-SelfSignedCertificate -Type Custom -Subject $m.Package.Identity.Publisher -KeyUsage DigitalSignature `
    -CertStoreLocation Cert:\CurrentUser\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  $cer = Join-Path $env:RUNNER_TEMP 'mado-test.cer'
  Export-Certificate -Cert $cert -FilePath $cer | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
  $signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\10.*\x64\signtool.exe' | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
  & $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $copy
  if ($LASTEXITCODE -ne 0) { throw 'SignTool が失敗しました' }
  # Appx のコマンドは Windows PowerShell の側で動かす
  powershell.exe -NoProfile -Command "`$ErrorActionPreference='Stop'; Add-AppxPackage -Path '$copy'; Get-AppxPackage -Name '$name' | Format-List Name,Version,PackageFamilyName,Status,SignatureKind"
  if ($LASTEXITCODE -ne 0) { throw 'MSIX を入れられません' }
  exit 0
}

# コマンド mado (App execution alias)。まだ Mado を開いていないので status は 3
if ($Step -eq 'command') {
  $mado = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\mado.exe'
  if (-not (Test-Path $mado)) { throw "$mado がありません" }
  $PSNativeCommandUseErrorActionPreference = $false
  $v = (& $mado --version | Out-String).Trim(); $vc = $LASTEXITCODE
  $s = (& $mado status --json | Out-String).Trim(); $sc = $LASTEXITCODE
  Write-Host "mado --version → $v ($vc)"
  Write-Host "mado status --json → $s ($sc)"
  if ($vc -ne 0 -or "$v.0" -ne $m.Package.Identity.Version -or $sc -ne 3 -or $s -notmatch 'not_running') { throw 'mado の答えが違います' }
  exit 0
}

$family = powershell.exe -NoProfile -Command "(Get-AppxPackage -Name '$name').PackageFamilyName"
if (-not $family) { throw '入っていません' }
Start-Process "shell:AppsFolder\$family!Mado"
$ok = $false
foreach ($i in 1..30) {
  Start-Sleep 1
  try { $r = Invoke-WebRequest 'http://127.0.0.1:8080/' -TimeoutSec 2; $ok = $r.StatusCode -eq 200; if ($ok) { break } } catch { }
}
Get-Process mado, mado-server -ErrorAction SilentlyContinue | Format-Table Name, Id, Path | Out-Host
Get-ChildItem "$env:LOCALAPPDATA\Packages\$family" -Recurse -Filter server.log -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName; Get-Content $_.FullName -Tail 30 -Encoding utf8 } | Out-Host
Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Mado' -or $_.Name -match 'Mado' } | Format-Table DisplayName, Direction, Action, Profile | Out-Host
Get-Process mado, mado-server -ErrorAction SilentlyContinue | Stop-Process -Force
if (-not $ok) { throw '30 秒以内に 8080 が応答しませんでした' }
Write-Host '起動して 8080 が応答しました'
