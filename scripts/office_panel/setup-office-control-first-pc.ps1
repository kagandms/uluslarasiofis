# Lets the staff screen start and stop the services of the FIRST office PC, whose scanner and print agent were set up by hand.
# ASCII only. No service is stopped or restarted, no task or shortcut is changed, no secret file is opened. Safe to run again.
#   -Denetle   checks only, changes nothing
#   (none)     checks, keeps copies, then switches over; run again after an update to take the newer version
#   -GeriAl    puts everything back as it was
# What it changes: the version of the folder the 5-minute check runs from, one line in the two hand-made start files (their loop
# ends while the service is closed from the staff screen), and the marker that switches the listener on.
# The scanner's own folder is left alone. Prepared PCs without a printer use setup-office-control.ps1.
param([switch]$Denetle, [switch]$GeriAl)

$ErrorActionPreference = 'Stop'
$StateDir = Join-Path $env:USERPROFILE '.uluslarasiofis-scanner'
$PrintDir = Join-Path $env:USERPROFILE '.topkapi-print-agent'
$ScannerVbs = Join-Path $StateDir 'TopkapiScanner.vbs'
$PrinterVbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'TopkapiPrintAgent.vbs'
$BackupDir = Join-Path $StateDir 'yonetim-yedek'
$VersionFile = Join-Path $BackupDir 'surum.txt'
$Marker = Join-Path $StateDir 'office-control'
$LogFile = Join-Path $StateDir 'office-agent.log'
$OwnCopy = Join-Path $StateDir 'yonetim-gecisi.ps1'
$ScannerTask = 'TopkapiScanner'
$CheckTask = 'TopkapiOfisBekcisi'
$Target = 'origin/production'
# Every byte keeps its value in this encoding, so the hand-made files stay the same except for the one line.
$Bytes = [Text.Encoding]::GetEncoding(28591)
$LoopLine = '(?m)^([ \t]*)Do[ \t]*(?=\r?$)'
$OffLine = '${1}Do Until CreateObject("Scripting.FileSystemObject").FileExists(CreateObject("WScript.Shell").ExpandEnvironmentStrings("%USERPROFILE%") & "\.uluslarasiofis-scanner\MARKER")'
$Problems = New-Object System.Collections.Generic.List[string]

function Stop-Setup([string]$Message) {
    Write-Host "[HATA] $Message" -ForegroundColor Red
    exit 1
}

function Add-Problem([bool]$Bad, [string]$Message) {
    if ($Bad) { $Problems.Add($Message) }
}

function Test-Contains([string]$Text, [string]$Part) {
    return $Text.Replace('/', '\').IndexOf($Part, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

function Get-ScriptProcess([string]$Script) {
    Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='python.exe' OR Name='pythonw.exe'" |
        Where-Object { Test-Contains "$($_.CommandLine)" $Script }
}

function Get-LoopIds {
    $Ids = foreach ($Name in 'TopkapiScanner.vbs', 'TopkapiPrintAgent.vbs', 'TopkapiOkuma.vbs') { Get-ScriptProcess $Name | ForEach-Object { $_.ProcessId } }
    return (@($Ids) | Sort-Object) -join ','
}

# Git writes notes to its error output; only the exit code counts.
function Invoke-Git {
    $ErrorActionPreference = 'Continue'
    & git -C $PanelRoot @args 2>$null
}

function Read-Text([string]$Path) {
    return [IO.File]::ReadAllText($Path, $Bytes)
}

# Checks one hand-made start file and works out its new text. Nothing is written here.
function Read-StartFile([string]$Path, [string]$OffName, [string[]]$Needed) {
    $Name = Split-Path $Path -Leaf
    $Backup = Join-Path $BackupDir $Name
    if (-not (Test-Path -LiteralPath $Path)) { $Problems.Add("$Name yok"); return $null }
    $Current = Read-Text $Path
    $Original = if (Test-Path -LiteralPath $Backup) { Read-Text $Backup } else { $Current }
    $New = [regex]::Replace($Original, $LoopLine, $OffLine.Replace('MARKER', $OffName))
    Add-Problem ([regex]::Matches($Original, $LoopLine).Count -ne 1 -or $Original.Contains($OffName)) "$Name icindeki dongu taninmadi"
    foreach ($Part in $Needed) { Add-Problem (-not (Test-Contains $Original $Part)) "$Name beklenen icerikte degil: $Part" }
    Add-Problem ($Current -cne $Original -and $Current -cne $New) "$Name gecisten sonra elle degistirilmis"
    return [pscustomobject]@{ Name = $Name; Path = $Path; Backup = $Backup; Original = $Original; New = $New }
}

# The loop ends first, so it cannot start the program again. Never with taskkill /T: services started from the staff screen
# are children of the listener and must keep running.
function Stop-Listener {
    foreach ($Attempt in 1..10) {
        $Running = @(Get-ScriptProcess 'TopkapiYonetim.vbs') + @(Get-ScriptProcess 'office_agent.py')
        if ($Running.Count -eq 0) { return $true }
        & cmd.exe /c "taskkill /PID $($Running[0].ProcessId) /F >NUL 2>&1"
        Start-Sleep -Seconds 1
    }
    return $false
}

# The folder must not change while the 5-minute check reads it, so wait for the gap between two runs.
function Wait-CheckGap {
    foreach ($Attempt in 1..60) {
        $Next = (Get-ScheduledTaskInfo -TaskName $CheckTask).NextRunTime
        $IsNear = $Next -and ($Next - (Get-Date)).TotalSeconds -lt 45 -and ($Next - (Get-Date)).TotalSeconds -gt -5
        if (-not $IsNear -and "$((Get-ScheduledTask -TaskName $CheckTask).State)" -ne 'Running') { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

# --- Which folder the 5-minute check runs from: taken from the task itself.
$Admin = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if ($Admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Stop-Setup 'Yonetici penceresi. Normal PowerShell acin. Hicbir sey degistirilmedi.' }
$Checks = @(Get-ScheduledTask -TaskName $CheckTask -ErrorAction SilentlyContinue)
$Found = [regex]::Match("$($Checks.Actions.Arguments)", '^\s*"?([A-Za-z]:\\[^"]+)\\scripts\\office_panel\\office_panel\.pyw"?\s+--ensure\s*$')
if ($Checks.Count -ne 1 -or -not $Found.Success) { Stop-Setup "$CheckTask gorevi taninmadi. Hicbir sey degistirilmedi." }
$PanelRoot = $Found.Groups[1].Value
if (-not (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)) { Stop-Setup 'Git bulunamadi. Hicbir sey degistirilmedi.' }

if ($GeriAl) {
    if (-not (Test-Path -LiteralPath $VersionFile)) { Stop-Setup 'Yedek yok: gecis yapilmamis veya zaten geri alinmis. Hicbir sey degistirilmedi.' }
    $OldSha, $OldBranch = @(Get-Content -LiteralPath $VersionFile)
    if ($OldSha -notmatch '^[0-9a-f]{40}$') { Stop-Setup 'surum.txt okunamadi. Hicbir sey degistirilmedi.' }
    if (@(Invoke-Git status --porcelain '--untracked-files=no').Count -gt 0 -or $LASTEXITCODE -ne 0) { Stop-Setup 'Panel klasorunde degisiklik var. Hicbir sey degistirilmedi.' }
    $LoopsBefore = Get-LoopIds
    if (Test-Path -LiteralPath $Marker) { Remove-Item -LiteralPath $Marker }
    if (-not (Stop-Listener)) { Stop-Setup 'Dinleyici durdurulamadi. Ayni komutu yeniden calistirin.' }
    Write-Host '[TAMAM] Yonetim baglantisi kapandi.'
    foreach ($Path in $ScannerVbs, $PrinterVbs) {
        $Backup = Join-Path $BackupDir (Split-Path $Path -Leaf)
        $Original = Read-Text $Backup
        $New = [regex]::Replace($Original, $LoopLine, $OffLine.Replace('MARKER', $(if ($Path -eq $ScannerVbs) { 'scanner-off' } else { 'printer-off' })))
        if (Test-Path -LiteralPath $Path) {
            $Current = Read-Text $Path
            if ($Current -cne $Original -and $Current -cne $New) { Copy-Item -LiteralPath $Path "$Backup.degismis" -Force }
        }
        Copy-Item -LiteralPath $Backup $Path -Force
        if ((Read-Text $Path) -cne $Original) { Stop-Setup "$(Split-Path $Path -Leaf) geri konamadi. Ayni komutu yeniden calistirin." }
    }
    Write-Host '[TAMAM] Iki baslatici dosya eski icerigine dondu.'
    # Without the markers either version of the 5-minute check starts what had been closed.
    foreach ($Name in 'scanner-off', 'reader-off', 'printer-off') {
        $Path = Join-Path $StateDir $Name
        if (Test-Path -LiteralPath $Path) {
            Move-Item -LiteralPath $Path (Join-Path $BackupDir $Name) -Force
            Write-Host "Portaldan kapatilmis hizmet 5 dakika icinde yeniden acilir: $Name"
        }
    }
    if (-not (Wait-CheckGap)) { Stop-Setup 'Kontrol gorevi bitmedi. Ayni komutu yeniden calistirin.' }
    if ($OldBranch -and "$(Invoke-Git rev-parse --verify --quiet "refs/heads/$OldBranch")" -eq $OldSha) { Invoke-Git switch --quiet $OldBranch }
    else { Invoke-Git switch --quiet --detach $OldSha }
    if ("$(Invoke-Git rev-parse HEAD)" -ne $OldSha) { Stop-Setup 'Panel klasoru eski surume donemedi. Hizmetler calisiyor; ayni komutu yeniden calistirin.' }
    Write-Host "[TAMAM] Panel klasoru eski surumde: $($OldSha.Substring(0, 7))"
    Rename-Item -LiteralPath $BackupDir "yonetim-yedek-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Start-ScheduledTask -TaskName $CheckTask
    if ((Get-LoopIds) -eq $LoopsBefore) { Write-Host '[TAMAM] Calisan hizmetler durmadi.' }
    Write-Host 'SONUC: GERI ALINDI' -ForegroundColor Green
    exit 0
}

# --- Every check comes before the first change.
$Check = $Checks[0]
Add-Problem ("$($Check.Actions.Execute)" -notmatch '(?i)pythonw(\.exe)?"?$') "$CheckTask pythonw ile calismiyor"
Add-Problem (-not (@($Check.Triggers | ForEach-Object { $_.Repetition.Interval }) -contains 'PT5M')) "$CheckTask 5 dakikada bir calismiyor"
Add-Problem ("$($Check.State)" -eq 'Disabled') "$CheckTask kapali"
# A task that also runs without a signed-in user works outside the desktop; printing started from there may fail.
Add-Problem (@('Password', 'S4U', 'ServiceAccount') -contains "$($Check.Principal.LogonType)") "$CheckTask oturum acmadan calisacak bicimde kurulu"

$ScanTasks = @(Get-ScheduledTask -TaskName $ScannerTask -ErrorAction SilentlyContinue)
if ($ScanTasks.Count -ne 1) { $Problems.Add("$ScannerTask gorevi yok veya birden fazla") } else {
    $Scan = $ScanTasks[0]
    Add-Problem (-not (Test-Contains ([Environment]::ExpandEnvironmentVariables("$($Scan.Actions.Arguments)")) $ScannerVbs)) "$ScannerTask beklenen dosyayi calistirmiyor"
    Add-Problem ("$($Scan.State)" -eq 'Disabled') "$ScannerTask kapali"
    Add-Problem ("$($Scan.Settings.MultipleInstances)" -eq 'Parallel') "$ScannerTask ayni anda iki kopya acabilir"
    Add-Problem ("$($Scan.Principal.RunLevel)" -eq 'Highest' -and "$($Check.Principal.RunLevel)" -ne 'Highest') "$ScannerTask yonetici olarak calisiyor, portaldan durdurulamaz"
}
foreach ($Task in @(Get-ScheduledTask -TaskName 'Topkapi*' -ErrorAction SilentlyContinue)) {
    Add-Problem (@($ScannerTask, $CheckTask) -notcontains $Task.TaskName) "taninmayan gorev: $($Task.TaskName)"
}

$ScannerFile = Read-StartFile $ScannerVbs 'scanner-off' @('scripts\scanner\run-scanner.bat', 'scanner.log', 'CurrentDirectory')
$PrinterFile = Read-StartFile $PrinterVbs 'printer-off' @('.topkapi-print-agent', 'run_production_agent.py', 'CurrentDirectory')
$ScanRoot = ''
if ($ScannerFile -and $ScannerFile.Original -match '(?im)CurrentDirectory\s*=\s*"([A-Za-z]:\\[^"]+)"') { $ScanRoot = $Matches[1].TrimEnd('\') }
Add-Problem (-not $ScanRoot -or -not (Test-Path -LiteralPath "$ScanRoot\scripts\scanner\runner.py")) 'tarama klasoru bulunamadi'
Add-Problem ($ScanRoot -eq $PanelRoot) 'tarama ve panel ayni klasorden calisiyor'

foreach ($Item in @(@('TopkapiScanner.vbs', $ScannerVbs), @('TopkapiPrintAgent.vbs', $PrinterVbs), @('TopkapiOkuma.vbs', "$PanelRoot\scripts\scanner\TopkapiOkuma.vbs"))) {
    $Loops = @(Get-ScriptProcess $Item[0] | Where-Object { $_.Name -eq 'wscript.exe' })
    Add-Problem ($Loops.Count -gt 1) "$($Item[0]) iki kez calisiyor"
    foreach ($Process in $Loops) { Add-Problem (-not (Test-Contains "$($Process.CommandLine)" $Item[1])) "$($Item[0]) baska bir klasorden calisiyor" }
}
foreach ($Process in @(Get-ScriptProcess 'office_panel.pyw')) {
    Add-Problem (-not (Test-Contains "$($Process.CommandLine)" '--ensure')) 'ofis paneli penceresi acik; kapatip yeniden deneyin'
}
foreach ($Needed in 'scanner.secret', 'ocr-link.secret', 'ocr-venv\Scripts\pythonw.exe') { Add-Problem (-not (Test-Path -LiteralPath (Join-Path $StateDir $Needed))) "$Needed yok" }
Add-Problem (Test-Path -LiteralPath (Join-Path $StateDir 'runner-id.txt')) 'runner-id.txt var; bu ilk bilgisayar degil'
Add-Problem (-not (Test-Path -LiteralPath "$PrintDir\scripts\print_agent\run_production_agent.py")) 'yazdirma programi bulunamadi'
foreach ($Name in 'clamscan', 'freshclam') {
    $HasProgram = (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\ClamAV\$Name.exe")
    Add-Problem (-not $HasProgram) "$Name bulunamadi; tarama portaldan baslatilamazdi"
}

$OldSha = "$(Invoke-Git rev-parse HEAD)"
$NewSha = "$(Invoke-Git rev-parse --verify --quiet "$Target^{commit}")"
Add-Problem ($OldSha -notmatch '^[0-9a-f]{40}$' -or $NewSha -notmatch '^[0-9a-f]{40}$') 'panel klasorunun surumu okunamadi'
$Dirty = @(Invoke-Git status --porcelain '--untracked-files=no')
Add-Problem ($LASTEXITCODE -ne 0 -or $Dirty.Count -gt 0) 'panel klasorunde degistirilmis dosya var'
Invoke-Git merge-base --is-ancestor $OldSha $NewSha
Add-Problem ($LASTEXITCODE -ne 0) 'panel klasoru production dalinin gerisinde degil, ayri bir surumde'
Invoke-Git cat-file -e "${NewSha}:scripts/office_panel/office_agent.py"
Add-Problem ($LASTEXITCODE -ne 0) 'yeni surum henuz production dalinda yok'

if ($Problems.Count -gt 0) {
    foreach ($Reason in ($Problems | Select-Object -Unique)) { Write-Host "  - $Reason" }
    Stop-Setup 'Bu bilgisayarin duzeni beklenenden farkli. Hicbir sey degistirilmedi.'
}
Write-Host '[TAMAM] Duzen tanindi.'
Write-Host "  Panel, kontrol ve okuma: $PanelRoot ($($OldSha.Substring(0, 7)) -> $($NewSha.Substring(0, 7)))"
Write-Host "  Tarama: $ScanRoot (degismez)"
Write-Host "  Kontrol gorevi: oturum=$($Check.Principal.LogonType), oncelik=$($Check.Settings.Priority); tarama gorevi: ikinci kopya=$($Scan.Settings.MultipleInstances)"
if ($Denetle) {
    Write-Host 'SONUC: GECISE HAZIR. Hicbir sey degistirilmedi.' -ForegroundColor Green
    exit 0
}

# --- Copies first. An existing copy is the original from the first run and is never replaced.
$LoopsBefore = Get-LoopIds
New-Item -ItemType Directory -Force $BackupDir | Out-Null
foreach ($File in $ScannerFile, $PrinterFile) {
    if (-not (Test-Path -LiteralPath $File.Backup)) { [IO.File]::WriteAllText($File.Backup, $File.Original, $Bytes) }
    if ((Read-Text $File.Backup) -cne $File.Original) { Stop-Setup "$($File.Name) yedeklenemedi. Calisan hicbir sey degistirilmedi." }
}
if (-not (Test-Path -LiteralPath $VersionFile)) { [IO.File]::WriteAllLines($VersionFile, [string[]]@($OldSha, "$(Invoke-Git branch --show-current)")) }
if ($PSCommandPath -ne $OwnCopy) { Copy-Item -LiteralPath $PSCommandPath $OwnCopy -Force }
Write-Host "[TAMAM] Yedek: $BackupDir"

if ($OldSha -ne $NewSha) {
    if (-not (Wait-CheckGap)) { Stop-Setup 'Kontrol gorevi bitmedi. Calisan hicbir sey degistirilmedi; yeniden deneyin.' }
    # Detached on purpose: the old branch keeps pointing at the old version for -GeriAl.
    Invoke-Git switch --quiet --detach $NewSha
    if ("$(Invoke-Git rev-parse HEAD)" -ne $NewSha -or @(Invoke-Git status --porcelain '--untracked-files=no').Count -gt 0) {
        Stop-Setup 'Panel klasoru yeni surume gecemedi. Hizmetler calismaya devam ediyor. Yeniden deneyin veya -GeriAl kullanin.'
    }
}
Write-Host "[TAMAM] Panel klasoru: $($NewSha.Substring(0, 7))"

foreach ($File in $ScannerFile, $PrinterFile) {
    # Windows Script Host has already read the file, so the running loop goes on; the new line counts from its next start.
    if ((Read-Text $File.Path) -cne $File.New) { [IO.File]::WriteAllText($File.Path, $File.New, $Bytes) }
    if ((Read-Text $File.Path) -cne $File.New) { Stop-Setup "$($File.Name) yazilamadi. Hizmetler calismaya devam ediyor. Yeniden deneyin veya -GeriAl kullanin." }
}
Write-Host '[TAMAM] Iki baslatici dosya artik kapali isaretine uyuyor.'

if (-not (Stop-Listener)) { Stop-Setup 'Eski dinleyici durdurulamadi. Ayni komutu yeniden calistirin.' }
$StartedAt = Get-Date
New-Item -ItemType File -Force $Marker | Out-Null
Start-ScheduledTask -TaskName $CheckTask
Write-Host 'Dinleyici baslatiliyor, en cok 90 saniye...'
$Last = ''
foreach ($Attempt in 1..45) {
    Start-Sleep -Seconds 2
    if (-not (Test-Path $LogFile) -or (Get-Item $LogFile).LastWriteTime -lt $StartedAt) { continue }
    $Last = Get-Content $LogFile -Tail 20 | Where-Object { $_ -match 'control_(connected|failed|stopped)' } | Select-Object -Last 1
    if ($Last -match 'control_connected') { break }
}
if ((Get-LoopIds) -eq $LoopsBefore) { Write-Host '[TAMAM] Tarama, okuma ve yazdirma bu sirada hic durmadi.' }
else { Write-Host '[DIKKAT] Hizmetlerden biri bu sirada yeniden basladi; ofis panelinden bakin.' -ForegroundColor Yellow }
$Session = (Get-Process -Id $PID).SessionId
if (@(Get-ScriptProcess 'office_agent.py' | Where-Object { $_.SessionId -ne $Session }).Count -gt 0) {
    Write-Host '[DIKKAT] Dinleyici masaustu oturumunun disinda; yazdirmayi portaldan baslatmayin.' -ForegroundColor Yellow
}
if ($Last -match 'control_connected') {
    Write-Host 'SONUC: BAGLANDI. Yetkili ekraninda bu bilgisayarin dugmeleri birazdan gorunur.' -ForegroundColor Green
    exit 0
}
Write-Host "[DIKKAT] Henuz baglanamadi: $("$Last" -replace '^.*(control_\w+)', '$1')" -ForegroundColor Yellow
Write-Host 'Kendiliginden denemeye devam eder. Vazgecmek icin ayni betigi -GeriAl ile calistirin.'
exit 1
