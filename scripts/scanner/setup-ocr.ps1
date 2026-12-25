# Installs and tests the free local OCR on the office PC. ASCII only.
#   .\scripts\scanner\setup-ocr.ps1            install + speed/accuracy test; the scanner is not changed
#   .\scripts\scanner\setup-ocr.ps1 -Enable    also lets the scanner use OCR after its next restart
#   .\scripts\scanner\setup-ocr.ps1 -Disable   turns OCR off after the next scanner restart
param([switch]$Enable, [switch]$Disable)

$ErrorActionPreference = 'Stop'
$StateDir = Join-Path $env:USERPROFILE '.uluslarasiofis-scanner'
$VenvDir = Join-Path $StateDir 'ocr-venv'
$ModelDir = Join-Path $StateDir 'ocr-models'
$Marker = Join-Path $StateDir 'ocr-enabled'
$VenvPython = Join-Path $VenvDir 'Scripts\python.exe'

function Stop-Setup([string]$Message) {
    Write-Host "[HATA] $Message" -ForegroundColor Red
    exit 1
}

if ($Enable -and $Disable) { Stop-Setup 'Enable ve Disable birlikte kullanilamaz.' }
if ($Disable) {
    if (Test-Path $Marker) { Remove-Item $Marker }
    Write-Host 'Yerel OCR kapatildi. Tarayiciyi yeniden baslatin.'
    exit 0
}

$Computer = Get-CimInstance Win32_ComputerSystem
$Processor = Get-CimInstance Win32_Processor | Select-Object -First 1
$RamGb = [math]::Round($Computer.TotalPhysicalMemory / 1GB, 1)
$FreeGb = [math]::Round((Get-PSDrive -Name $env:USERPROFILE.Substring(0, 1)).Free / 1GB, 1)
Write-Host "Islemci: $($Processor.Name) | Cekirdek: $($Processor.NumberOfCores) | RAM: $RamGb GB | Bos disk: $FreeGb GB"
if ($RamGb -lt 7.5) { Stop-Setup 'En az 8 GB RAM gerekli.' }
if ($FreeGb -lt 5) { Stop-Setup 'En az 5 GB bos disk gerekli.' }
if (-not [Environment]::Is64BitOperatingSystem) { Stop-Setup '64 bit Windows gerekli.' }

New-Item -ItemType Directory -Force $StateDir | Out-Null
if (-not (Test-Path $VenvPython)) {
    & python -c "import sys; sys.exit(0 if (3, 11) <= sys.version_info[:2] <= (3, 13) and sys.maxsize > 2**32 else 1)"
    if ($LASTEXITCODE -ne 0) { Stop-Setup '64 bit Python 3.11, 3.12 veya 3.13 gerekli.' }
    & python -m venv $VenvDir
    if ($LASTEXITCODE -ne 0) { Stop-Setup 'OCR ortami olusturulamadi.' }
}
Write-Host 'Paketler kuruluyor, birkac dakika surebilir...'
& $VenvPython -m pip install --disable-pip-version-check --quiet -r (Join-Path $PSScriptRoot 'requirements-ocr.txt')
if ($LASTEXITCODE -ne 0) { Stop-Setup 'Paketler kurulamadi. Internet baglantisini kontrol edin.' }

Write-Host 'Test calisiyor. Ilk seferde modeller indirilir...'
# Library notices go to stderr; Windows PowerShell must not treat them as a failure.
$ErrorActionPreference = 'Continue'
$env:PYTHONUTF8 = '1'
$TestLog = Join-Path $StateDir 'ocr-selftest.log'
& $VenvPython (Join-Path $PSScriptRoot 'ocr_selftest.py') $ModelDir 2> $TestLog
$TestExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($TestExit -ne 0) {
    Stop-Setup "Test gecmedi. Ayrinti: $TestLog . DLL hatasi varsa Microsoft Visual C++ Redistributable x64 kurun."
}

if ($Enable) {
    New-Item -ItemType File -Force $Marker | Out-Null
    Write-Host 'Yerel OCR acildi. Tarayiciyi yeniden baslatin.' -ForegroundColor Green
} else {
    Write-Host 'Kurulum ve test tamam. OCR henuz kapali; acmak icin -Enable ile calistirin.' -ForegroundColor Green
}
