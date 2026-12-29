# Makes the second office PC's own reading and scanner secrets and sends them to Cloudflare. ASCII only.
# The owner runs it by hand, once, from a normal PowerShell; only the Cloudflare login is typed:
#   .\scripts\scanner\setup-office-secrets.ps1
# The values go from the file straight to Wrangler and are never shown. A secret whose file exists is left alone,
# so the script can be run again after an error. To renew one secret, rename its file first.
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path (Split-Path $PSScriptRoot)
$StateDir = Join-Path $env:USERPROFILE '.uluslarasiofis-scanner'
$IdFile = Join-Path $StateDir 'runner-id.txt'
$Secrets = @(
    @{ Title = 'Okuma sifresi'; File = 'ocr-link.secret'; Name = 'OFFICE_OCR_SECRET_2'; Target = '--config workers/office-ocr/wrangler.jsonc' },
    @{ Title = 'Tarayici sifresi'; File = 'scanner.secret'; Name = 'SCANNER_SECRET_2'; Target = '--env production' }
)

function Stop-Setup([string]$Message) {
    Write-Host "[HATA] $Message" -ForegroundColor Red
    exit 1
}

function New-SecretFile([string]$Path) {
    $Bytes = New-Object byte[] 48
    $Generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $Generator.GetBytes($Bytes)
    $Generator.Dispose()
    # No line end: the Worker accepts only letters, digits, - and _.
    [IO.File]::WriteAllText($Path, [Convert]::ToBase64String($Bytes).Replace('+', '-').Replace('/', '_'), [Text.Encoding]::ASCII)
}

# The names above belong to the second PC only; the first PC keeps its own secrets.
if ((Test-Path (Join-Path $StateDir 'TopkapiScanner.vbs')) -or (Test-Path (Join-Path $env:USERPROFILE '.topkapi-print-agent'))) {
    Stop-Setup 'Bu ilk ofis bilgisayari. Hicbir sey degistirilmedi.'
}
if (-not (Test-Path $IdFile) -or "$(Get-Content $IdFile -TotalCount 1)".Trim() -cne 'okul-pc-runner-2') {
    Stop-Setup 'Once: .\scripts\scanner\setup-office-pc.ps1 -RunnerId okul-pc-runner-2'
}

$Missing = @($Secrets | Where-Object { -not (Test-Path (Join-Path $StateDir $_.File)) })
foreach ($Secret in $Secrets) {
    if ($Missing -notcontains $Secret) { Write-Host "$($Secret.Title) zaten var, degistirilmedi." }
}
if ($Missing.Count -eq 0) { exit 0 }
# Without the installed Wrangler, npx would ask whether to download it and take the secret on its input as the answer.
if (-not (Test-Path (Join-Path $RepoRoot 'node_modules\wrangler\package.json')) -or -not (Get-Command npx.cmd -ErrorAction SilentlyContinue)) {
    Stop-Setup 'Wrangler kurulu degil. Repo klasorunde once: npm.cmd ci'
}

$Failed = ''
Push-Location $RepoRoot
try {
    Write-Host 'Internet tarayicisinda Cloudflare girisi acilacak...'
    & npx.cmd --no-install wrangler login
    if ($LASTEXITCODE -ne 0) { $Failed = 'Cloudflare girisi yapilamadi.' }
    foreach ($Secret in $Missing) {
        if ($Failed) { break }
        $File = Join-Path $StateDir $Secret.File
        $Draft = "$File.yeni"
        try {
            New-SecretFile $Draft
            & cmd.exe /c "npx --no-install wrangler secret put $($Secret.Name) $($Secret.Target) < `"$Draft`""
            # The programs see the file only after Cloudflare has the same value.
            if ($LASTEXITCODE -eq 0) {
                Move-Item $Draft $File
                Write-Host "[TAMAM] $($Secret.Title) olusturuldu ve gonderildi." -ForegroundColor Green
            } else { $Failed = "$($Secret.Title) gonderilemedi." }
        } finally {
            if (Test-Path $Draft) { Remove-Item $Draft }
        }
    }
} finally {
    & npx.cmd --no-install wrangler logout
    Pop-Location
}
if ($Failed) { Stop-Setup "$Failed Ayni komutu yeniden calistirin; tamamlanan sifre degismez." }
Write-Host 'Bitti. Belge okuma 5 dakika icinde kendiliginden baslar. Tarayici kapali kalir.' -ForegroundColor Green
