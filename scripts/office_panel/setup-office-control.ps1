# Switches on the listener that lets the staff screen start and stop this PC's services. ASCII only. Safe to run again.
#   .\scripts\office_panel\setup-office-control.ps1            checks everything, then switches it on
#   .\scripts\office_panel\setup-office-control.ps1 -GeriAl    switches it off again; services go back to how they ran before
# It knows only PCs prepared by setup-office-pc.ps1 (the first PC has setup-office-control-first-pc.ps1). On any other layout it stops before changing anything.
# It installs nothing, changes no task and never opens a secret file.
param([switch]$GeriAl)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path (Split-Path $PSScriptRoot)
$StateDir = Join-Path $env:USERPROFILE '.uluslarasiofis-scanner'
$Marker = Join-Path $StateDir 'office-control'
$ReaderOff = Join-Path $StateDir 'reader-off'
$LogFile = Join-Path $StateDir 'office-agent.log'
$ScannerVbs = Join-Path $RepoRoot 'scripts\scanner\TopkapiScanner.vbs'
$ReaderVbs = Join-Path $RepoRoot 'scripts\scanner\TopkapiOkuma.vbs'
$PanelScript = Join-Path $PSScriptRoot 'office_panel.pyw'
$ScannerTask = 'TopkapiScanner'
$CheckTask = 'TopkapiOfisKontrol'

function Stop-Setup([string]$Message) {
    Write-Host "[HATA] $Message" -ForegroundColor Red
    exit 1
}

function Test-Contains([string]$Text, [string]$Part) {
    return $Text.Replace('/', '\').IndexOf($Part, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

function Get-ScriptProcess([string]$Script) {
    Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='python.exe' OR Name='pythonw.exe'" |
        Where-Object { Test-Contains "$($_.CommandLine)" $Script }
}

# The loop ends first, so it cannot start the program again. Never with taskkill /T: a reader or printer loop that was
# started from the staff screen is a child of the listener and must keep running.
function Stop-Listener {
    foreach ($Attempt in 1..10) {
        $Running = @(Get-ScriptProcess 'TopkapiYonetim.vbs') + @(Get-ScriptProcess 'office_agent.py')
        if ($Running.Count -eq 0) { return $true }
        & cmd.exe /c "taskkill /PID $($Running[0].ProcessId) /F >NUL 2>&1"
        Start-Sleep -Seconds 1
    }
    return $false
}

if ($GeriAl) {
    if (Test-Path $Marker) { Remove-Item $Marker }
    if (-not (Stop-Listener)) { Stop-Setup 'Dinleyici durdurulamadi. Bilgisayari yeniden baslatin; dinleyici bir daha acilmaz.' }
    if (Test-Path $ReaderOff) {
        Remove-Item $ReaderOff
        Write-Host 'Belge okuma portaldan kapatilmisti; 5 dakika icinde yeniden acilir.'
    }
    Write-Host 'Yonetim baglantisi kapatildi. Tarama, okuma ve ofis paneli eskisi gibi calisir.' -ForegroundColor Green
    Write-Host 'Tarayicinin acik/kapali secimi degismedi: .\scripts\scanner\setup-office-pc.ps1 -Scanner On / Off'
    exit 0
}

# Every check comes before the first change.
$Unknown = New-Object System.Collections.Generic.List[string]
if (Test-Path (Join-Path $StateDir 'TopkapiScanner.vbs')) { $Unknown.Add('elle kurulmus tarayici baslaticisi var') }
if ((Test-Path (Join-Path $env:USERPROFILE '.topkapi-print-agent')) -or
    (Test-Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\TopkapiPrintAgent.vbs'))) { $Unknown.Add('yazdirma programi kurulu') }
if (-not (Test-Path (Join-Path $StateDir 'runner-id.txt'))) { $Unknown.Add('runner-id.txt yok') }
$Expected = @{ $ScannerTask = $ScannerVbs; $CheckTask = $PanelScript }
foreach ($Name in $Expected.Keys) {
    $Tasks = @(Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue)
    if ($Tasks.Count -ne 1) { $Unknown.Add("$Name gorevi yok veya birden fazla"); continue }
    if (-not (Test-Contains "$($Tasks[0].Actions.Arguments)" $Expected[$Name])) { $Unknown.Add("$Name gorevi bu klasoru kullanmiyor") }
}
foreach ($Task in @(Get-ScheduledTask -TaskName 'Topkapi*' -ErrorAction SilentlyContinue)) {
    if (-not $Expected.ContainsKey($Task.TaskName)) { $Unknown.Add("taninmayan gorev: $($Task.TaskName)") }
}
foreach ($Item in @(@('TopkapiOkuma.vbs', $ReaderVbs), @('TopkapiScanner.vbs', $ScannerVbs), @('ocr_link.py', (Join-Path $RepoRoot 'scripts\scanner\ocr_link.py')))) {
    foreach ($Process in @(Get-ScriptProcess $Item[0])) {
        if (-not (Test-Contains "$($Process.CommandLine)" $Item[1])) { $Unknown.Add("$($Item[0]) baska bir klasorden calisiyor") }
    }
}
if ($Unknown.Count -gt 0) {
    foreach ($Reason in ($Unknown | Select-Object -Unique)) { Write-Host "  - $Reason" }
    Stop-Setup 'Bu bilgisayarin duzeni taninmadi. Hicbir sey degistirilmedi.'
}
foreach ($Needed in 'ocr-link.secret', 'ocr-venv\Scripts\pythonw.exe') {
    if (-not (Test-Path (Join-Path $StateDir $Needed))) { Stop-Setup "$Needed yok. Once belge okumayi kurun. Hicbir sey degistirilmedi." }
}
if (-not (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)) {
    Write-Host '[DIKKAT] Git bulunamadi; portalda surum ve guncelleme bilgisi gorunmez.' -ForegroundColor Yellow
}

if (-not (Stop-Listener)) { Stop-Setup 'Calisan dinleyici durdurulamadi. Bilgisayari yeniden baslatip tekrar deneyin.' }
$StartedAt = Get-Date
New-Item -ItemType File -Force $Marker | Out-Null
# The 5-minute check starts it, exactly as after a reboot.
Start-ScheduledTask -TaskName $CheckTask
Write-Host 'Dinleyici baslatiliyor, en cok 90 saniye...'
foreach ($Attempt in 1..45) {
    Start-Sleep -Seconds 2
    if (-not (Test-Path $LogFile) -or (Get-Item $LogFile).LastWriteTime -lt $StartedAt) { continue }
    $Last = Get-Content $LogFile -Tail 20 | Where-Object { $_ -match 'control_(connected|failed|stopped)' } | Select-Object -Last 1
    if ($Last -match 'control_connected') {
        Write-Host 'SONUC: BAGLANDI. Yetkili ekraninda bu bilgisayarin dugmeleri birazdan gorunur.' -ForegroundColor Green
        exit 0
    }
}
Write-Host "[DIKKAT] Henuz baglanamadi: $($Last -replace '^.*(control_\w+)', '$1')" -ForegroundColor Yellow
Write-Host 'Kendiliginden denemeye devam eder. Vazgecmek icin: .\scripts\office_panel\setup-office-control.ps1 -GeriAl'
exit 1
