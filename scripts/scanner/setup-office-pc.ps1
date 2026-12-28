# Prepares the second office PC (reading first, no printer) beside the first one. ASCII only. Safe to run again.
#   .\scripts\scanner\setup-office-pc.ps1 -RunnerId okul-pc-runner-2    checks, packages, name, two tasks; scanner stays off
#   .\scripts\scanner\setup-office-pc.ps1 -Scanner On                  turns the scanner on
#   .\scripts\scanner\setup-office-pc.ps1 -Scanner Off                 turns it off and tells the portal
#   .\scripts\scanner\setup-office-pc.ps1 -Remove                      removes only the two tasks
# It never opens a secret file.
param([string]$RunnerId, [ValidateSet('On', 'Off')][string]$Scanner, [switch]$Remove)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path (Split-Path $PSScriptRoot)
$StateDir = Join-Path $env:USERPROFILE '.uluslarasiofis-scanner'
$IdFile = Join-Path $StateDir 'runner-id.txt'
$SecretFile = Join-Path $StateDir 'scanner.secret'
$OffMarker = Join-Path $StateDir 'scanner-off'
$ScannerVbs = Join-Path $PSScriptRoot 'TopkapiScanner.vbs'
$PanelScript = Join-Path $RepoRoot 'scripts\office_panel\office_panel.pyw'
$ScannerTask = 'TopkapiScanner'
$CheckTask = 'TopkapiOfisKontrol'

function Stop-Setup([string]$Message) {
    Write-Host "[HATA] $Message" -ForegroundColor Red
    exit 1
}

function Write-Check([bool]$Good, [string]$Message) {
    if ($Good) { Write-Host "[TAMAM] $Message" } else { Write-Host "[DIKKAT] $Message" -ForegroundColor Yellow }
}

function Test-Program([string]$Name) {
    if (Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue) { return $true }
    return (Test-Path "C:\Program Files\ClamAV\$Name.exe")
}

# Minutes until sleep on mains power, 0 for never, -1 when unknown. The texts are translated by Windows,
# so only the order counts: the last two hexadecimal numbers are the mains and the battery value.
function Get-IdleMinutes([string]$Setting) {
    $Output = (& powercfg.exe /query SCHEME_CURRENT SUB_SLEEP $Setting) -join ' '
    $Values = @([regex]::Matches($Output, '0x[0-9a-fA-F]{8}') | ForEach-Object { $_.Value })
    if ($Values.Count -lt 2) { return -1 }
    return [math]::Ceiling([Convert]::ToInt64($Values[-2], 16) / 60)
}

# The supervisor sorts before the program, so it cannot start the program again.
function Get-ScannerProcess {
    Get-CimInstance Win32_Process -Filter "Name='wscript.exe' OR Name='python.exe' OR Name='pythonw.exe'" | Where-Object {
        $Line = "$($_.CommandLine)".Replace('/', '\')
        ($_.Name -eq 'wscript.exe' -and $Line -like '*topkapiscanner.vbs*') -or
        ($_.Name -like 'python*' -and $Line -like '*scanner\runner.py*')
    } | Sort-Object Name -Descending
}

if (@($RunnerId, $Scanner, $Remove.IsPresent | Where-Object { $_ }).Count -ne 1) {
    Stop-Setup 'Tek bir secenek verin: -RunnerId <ad>, -Scanner On, -Scanner Off veya -Remove.'
}

# The first office PC has a hand-made scanner task. This script must never rename that PC or touch its task.
if ((Test-Path (Join-Path $StateDir 'TopkapiScanner.vbs')) -or (Test-Path (Join-Path $env:USERPROFILE '.topkapi-print-agent'))) {
    Stop-Setup 'Bu bilgisayarda elle kurulmus tarayici var (ilk ofis bilgisayari). Hicbir sey degistirilmedi.'
}
$OwnTasks = @{ $ScannerTask = '*scripts\scanner\TopkapiScanner.vbs*'; $CheckTask = '*scripts\office_panel\office_panel.pyw*' }
foreach ($Name in $OwnTasks.Keys) {
    foreach ($Task in @(Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue)) {
        if ("$($Task.Actions.Arguments)" -notlike $OwnTasks[$Name]) {
            Stop-Setup "$Name gorevi bu betikle kurulmamis. Hicbir sey degistirilmedi."
        }
    }
}
$HasScannerTask = [bool](Get-ScheduledTask -TaskName $ScannerTask -ErrorAction SilentlyContinue)

if ($Remove) {
    foreach ($Name in $ScannerTask, $CheckTask) {
        if (Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $Name -Confirm:$false
            Write-Host "$Name gorevi kaldirildi."
        } else {
            Write-Host "$Name gorevi zaten yok."
        }
    }
    Write-Host 'Calisan programlar durdurulmadi; bilgisayar yeniden baslayinca kapanirlar ve kendiliginden acilmazlar.'
    Write-Host "Yerinde kalanlar: $StateDir (ad, sifre dosyalari, imzalar, kayitlar), Python paketleri ve repo klasoru."
    exit 0
}

if ($Scanner) {
    # Without its own name this PC would speak for the first one.
    if (-not ($HasScannerTask -and (Test-Path $IdFile))) { Stop-Setup 'Once -RunnerId ile kurulum yapin.' }
}

if ($Scanner -eq 'On') {
    if (-not (Test-Path $SecretFile)) { Stop-Setup "scanner.secret yok. Konum: $SecretFile" }
    if (-not ((Test-Program 'clamscan') -and (Test-Program 'freshclam'))) { Stop-Setup 'ClamAV kurulu degil (clamscan ve freshclam gerekli).' }
    if (Test-Path $OffMarker) { Remove-Item $OffMarker }
    Start-ScheduledTask -TaskName $ScannerTask
    Write-Host 'Tarayici acildi. Ilk acilista virus imzalari indirilir, birkac dakika surebilir.' -ForegroundColor Green
    exit 0
}

if ($Scanner -eq 'Off') {
    # The marker comes first, so nothing can start the scanner again while it is being stopped.
    New-Item -ItemType File -Force $OffMarker | Out-Null
    foreach ($Attempt in 1..10) {
        $Running = @(Get-ScannerProcess)
        if ($Running.Count -eq 0) { break }
        & cmd.exe /c "taskkill /PID $($Running[0].ProcessId) /T /F >NUL 2>&1"
        Start-Sleep -Seconds 1
    }
    if (@(Get-ScannerProcess).Count -gt 0) {
        Stop-Setup 'Tarayici durdurulamadi. Bilgisayari yeniden baslatin; tarayici acilmaz. Sonra -Scanner Off komutunu tekrarlayin.'
    }
    Write-Host 'Tarayici kapatildi. Yarida kalan belge varsa kaybolmaz, daha sonra yeniden taranir.' -ForegroundColor Green
    Push-Location $RepoRoot
    & cmd.exe /c 'scripts\scanner\run-scanner.bat --announce-off < NUL'
    $AnnounceExit = $LASTEXITCODE
    Pop-Location
    if ($AnnounceExit -ne 0) {
        Stop-Setup 'Tarayici kapali, ama portala bildirilemedi; portal onu bozuk sanabilir. Tekrarlayin: .\scripts\scanner\setup-office-pc.ps1 -Scanner Off'
    }
    Write-Host 'Portala bildirildi: tarayici bilerek kapali.'
    exit 0
}

if ($RunnerId -cnotmatch '\A[A-Za-z0-9_-]{1,64}\z') {
    Stop-Setup 'Gecersiz bilgisayar adi. Ornek: -RunnerId okul-pc-runner-2 (harf, rakam, - ve _ ; en cok 64 karakter)'
}
if ($RunnerId -eq 'okul-pc-runner-1') { Stop-Setup 'okul-pc-runner-1 ilk bilgisayarin adidir. Baska bir ad verin.' }

$Python = Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $Python) { Stop-Setup 'Python bulunamadi. 64 bit Python 3.12 kurun ve "Add python.exe to PATH" kutusunu isaretleyin.' }
& python -c "import sys, tkinter; sys.exit(0 if (3, 11) <= sys.version_info[:2] <= (3, 13) and sys.maxsize > 2**32 else 1)"
if ($LASTEXITCODE -ne 0) { Stop-Setup '64 bit Python 3.11, 3.12 veya 3.13 gerekli (tcl/tk ile).' }
$PythonW = Join-Path (Split-Path $Python.Source) 'pythonw.exe'
if (-not (Test-Path $PythonW)) { Stop-Setup "pythonw.exe bulunamadi: $PythonW" }
Write-Check $true "Python: $($Python.Source)"

New-Item -ItemType Directory -Force (Join-Path $StateDir 'signatures') | Out-Null
# First install: the scanner is only a fallback here. A later run leaves the owner's choice alone.
if (-not $HasScannerTask) { New-Item -ItemType File -Force $OffMarker | Out-Null }
New-Item -ItemType File -Force (Join-Path $StateDir 'scanner-low-priority') | Out-Null
[IO.File]::WriteAllText($IdFile, "$RunnerId`r`n", [Text.Encoding]::ASCII)
Write-Check $true "Bilgisayar adi: $RunnerId (acik tarayici yeni adi yeniden baslayinca alir)"

Write-Host 'Tarayici paketleri kuruluyor...'
& python -m pip install --disable-pip-version-check --quiet -r (Join-Path $PSScriptRoot 'requirements.txt')
if ($LASTEXITCODE -ne 0) { Stop-Setup 'Paketler kurulamadi. Internet baglantisini kontrol edin.' }

$RamGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
$FreeGb = [math]::Round((Get-PSDrive -Name $env:USERPROFILE.Substring(0, 1)).Free / 1GB, 1)
Write-Check ($RamGb -ge 7.5) "RAM: $RamGb GB (belge okuma icin 8 GB gerekli)"
Write-Check ($FreeGb -ge 5) "Bos disk: $FreeGb GB (en az 5 GB gerekli)"
foreach ($Item in @(@('STANDBYIDLE', 'Uyku', 'standby'), @('HIBERNATEIDLE', 'Hazirda bekletme', 'hibernate'))) {
    $Minutes = Get-IdleMinutes $Item[0]
    if ($Minutes -eq 0) { Write-Check $true "$($Item[1]) (prizde): kapali" }
    elseif ($Minutes -lt 0) { Write-Check $false "$($Item[1]) (prizde): okunamadi, Windows guc ayarlarindan bakin" }
    else { Write-Check $false "$($Item[1]) (prizde): $Minutes dakika. Kapatmak icin: powercfg /change $($Item[2])-timeout-ac 0" }
}
$HasClamAv = (Test-Program 'clamscan') -and (Test-Program 'freshclam')
Write-Check $HasClamAv "ClamAV: $(if ($HasClamAv) { 'var' } else { 'yok, tarayiciyi acmak icin gerekli' })"
foreach ($Item in @(@('scanner.secret', 'tarayiciyi acmak'), @('ocr-link.secret', 'belge okuma'))) {
    $Exists = Test-Path (Join-Path $StateDir $Item[0])
    Write-Check $Exists "$($Item[0]): $(if ($Exists) { 'var' } else { 'yok, ' + $Item[1] + ' icin gerekli' })"
}

$User = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$Principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$Common = @{ AllowStartIfOnBatteries = $true; DontStopIfGoingOnBatteries = $true; StartWhenAvailable = $true; MultipleInstances = 'IgnoreNew' }
try {
    # Zero means no time limit; the default would end the scanner after 72 hours.
    Register-ScheduledTask -TaskName $ScannerTask -Force -Principal $Principal `
        -Action (New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "//B `"$ScannerVbs`"" -WorkingDirectory $RepoRoot) `
        -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $User) `
        -Settings (New-ScheduledTaskSettingsSet @Common -ExecutionTimeLimit ([TimeSpan]::Zero)) | Out-Null
    # Without -RepetitionDuration the repetition never ends; TimeSpan MaxValue is refused by Windows 10 and 11.
    # Priority 5 is normal: tasks run below normal by default and the reader started here would inherit that.
    Register-ScheduledTask -TaskName $CheckTask -Force -Principal $Principal `
        -Action (New-ScheduledTaskAction -Execute $PythonW -Argument "`"$PanelScript`" --ensure" -WorkingDirectory $RepoRoot) `
        -Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)) `
        -Settings (New-ScheduledTaskSettingsSet @Common -Priority 5 -ExecutionTimeLimit (New-TimeSpan -Minutes 5)) | Out-Null
} catch {
    Stop-Setup "Gorevler kurulamadi: $($_.Exception.Message) Erisim engellendiyse ayni Windows kullanicisiyla yonetici PowerShell'de yeniden calistirin."
}
Write-Host 'Kurulum tamam. Belge okuma, ocr-link.secret varsa 5 dakika icinde kendiliginden baslar.' -ForegroundColor Green
if (Test-Path $OffMarker) {
    Write-Host 'Tarayici KAPALI. Acmak icin: .\scripts\scanner\setup-office-pc.ps1 -Scanner On'
} else {
    Write-Host 'Tarayici ACIK (onceki secim korundu). Kapatmak icin: .\scripts\scanner\setup-office-pc.ps1 -Scanner Off'
}
