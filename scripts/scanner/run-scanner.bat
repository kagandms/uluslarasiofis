@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo ===================================================
echo   Istanbul Topkapi Universitesi - ClamAV Runner
echo ===================================================

:: Default target: production (or passed as argument %1 if it starts with http)
set "SCANNER_ORIGIN=https://goc.topkapiuni.workers.dev"
set "FIRST_ARG=%~1"
if defined FIRST_ARG (
    if /i "!FIRST_ARG:~0,4!"=="http" set "SCANNER_ORIGIN=%~1"
)

set "SCANNER_RUNNER_ID=okul-pc-runner-1"
set "SCANNER_STATE_DIR=%USERPROFILE%\.uluslarasiofis-scanner"
set "SCANNER_DATABASE_DIR=%SCANNER_STATE_DIR%\signatures"
set "SCANNER_SECRET_FILE=%SCANNER_STATE_DIR%\scanner.secret"

:: Add default ClamAV installation path to PATH if present
if exist "C:\Program Files\ClamAV" (
    set "PATH=C:\Program Files\ClamAV;%PATH%"
)

:: Check Python
where python >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [HATA] Python bulunamadi!
    echo Lutfen python.org adresinden Python 3.11 veya 3.12 indirip kurun.
    echo Kurulum yaparken "Add python.exe to PATH" kutucugunu mutlaka isaretleyin.
    pause
    exit /b 1
)

:: Ensure state and signatures directories exist
if not exist "%SCANNER_STATE_DIR%" mkdir "%SCANNER_STATE_DIR%"
if not exist "%SCANNER_DATABASE_DIR%" mkdir "%SCANNER_DATABASE_DIR%"

:: A second office PC has its own name in runner-id.txt. A broken file stops here:
:: two PCs under one name would hide a stopped one. No file means the first PC.
if exist "%SCANNER_STATE_DIR%\runner-id.txt" set "SCANNER_RUNNER_ID="
if exist "%SCANNER_STATE_DIR%\runner-id.txt" for /f "delims=" %%i in ('python -c "import os, re; name = open(os.environ['SCANNER_STATE_DIR'] + '/runner-id.txt', encoding='utf-8-sig', errors='replace').readline().strip(); print(name if re.fullmatch('[A-Za-z0-9_-]{1,64}', name) else '')"') do set "SCANNER_RUNNER_ID=%%i"
if not defined SCANNER_RUNNER_ID (
    echo [HATA] runner-id.txt bos veya gecersiz! Tarayici baslatilmadi.
    echo Konum: %SCANNER_STATE_DIR%\runner-id.txt
    echo Ilk satirda yalniz bu bilgisayarin adi olmali: harf, rakam, - ve _ ; en cok 64 karakter.
    echo Duzeltmek icin scripts\scanner\setup-office-pc.ps1 dosyasini -RunnerId ile yeniden calistirin.
    pause
    exit /b 1
)

:: Check secret file
if not exist "%SCANNER_SECRET_FILE%" (
    echo [HATA] scanner.secret dosyasi bulunamadi!
    echo Konum: %SCANNER_SECRET_FILE%
    echo.
    echo Ikinci ofis bilgisayarinda sifreyi ofis sahibi bir kez olusturur:
    echo .\scripts\scanner\setup-office-secrets.ps1
    pause
    exit /b 1
)

:: Install required python packages if not installed
python -c "import pypdf, PIL" >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [BILGI] Gerekli Python paketleri yukleniyor...
    python -m pip install -r scripts\scanner\requirements.txt
)

:: Optional local OCR: used only after setup-ocr.ps1 -Enable created the marker file
if exist "%SCANNER_STATE_DIR%\ocr-enabled" (
    set "SCANNER_OCR_PYTHON=%SCANNER_STATE_DIR%\ocr-venv\Scripts\python.exe"
)

:: Optional fast scanning: clamd keeps the signatures in memory, about 1 GB. Used only where the marker file exists
if exist "%SCANNER_STATE_DIR%\scanner-clamd" set "SCANNER_CLAMD=clamd"

:: Generate freshclam.conf if not present
if not exist "%SCANNER_STATE_DIR%\freshclam.conf" (
    (
        echo DatabaseDirectory %SCANNER_DATABASE_DIR%
        echo DatabaseMirror database.clamav.net
        echo Checks 12
        echo ScriptedUpdates yes
    ) > "%SCANNER_STATE_DIR%\freshclam.conf"
)

:: Check if signatures exist; telling the portal that scanning is off needs none
if not "%~1"=="--announce-off" if not exist "%SCANNER_DATABASE_DIR%\daily.cvd" if not exist "%SCANNER_DATABASE_DIR%\daily.cld" (
    echo [BILGI] Ilk calisma: Virus imzalari indiriliyor, bu birkac dakika surebilir...
    freshclam --config-file="%SCANNER_STATE_DIR%\freshclam.conf"
)

echo.
echo [BASARILI] Tarayici baslatiliyor...
echo Hedef Sunucu: %SCANNER_ORIGIN%
echo Runner ID:    %SCANNER_RUNNER_ID%
echo.

:: On a PC where reading comes first, scanning gives way; clamscan inherits the priority
set "SCANNER_START="
if exist "%SCANNER_STATE_DIR%\scanner-low-priority" set "SCANNER_START=start "" /b /wait /belownormal"

%SCANNER_START% python scripts\scanner\runner.py %*
:: Without an explicit exit cmd returns the result of the IF below, so a failed action would look successful
set "SCANNER_EXIT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %SCANNER_EXIT%
