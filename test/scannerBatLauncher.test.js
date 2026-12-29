import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const BAT_PATH = new URL('../scripts/scanner/run-scanner.bat', import.meta.url);
const batContent = fs.readFileSync(BAT_PATH, 'utf8');
const batLines = batContent.split(/\r?\n/);

test('run-scanner.bat is ASCII-only', () => {
  for (let i = 0; i < batContent.length; i += 1) {
    const code = batContent.charCodeAt(i);
    assert.ok(
      code <= 0x7f,
      `Non-ASCII character at index ${i} (code ${code})`
    );
  }
});

test('run-scanner.bat has no parentheses in any echo line', () => {
  const echoLines = batLines.filter((line) => /^\s*echo(?:\s|\.)/i.test(line));
  assert.ok(echoLines.length > 0, 'Expected echo lines in batch file');

  for (const line of echoLines) {
    assert.ok(
      !line.includes('(') && !line.includes(')'),
      `Echo line must not contain parentheses: ${line}`
    );
  }
});

test('run-scanner.bat keeps production default origin and only overrides for http* args', () => {
  assert.ok(
    batContent.includes('set "SCANNER_ORIGIN=https://goc.topkapiuni.workers.dev"'),
    'Default production SCANNER_ORIGIN must be preserved'
  );

  assert.match(
    batContent,
    /if\s+(?:\/i\s+)?"![A-Za-z0-9_]+:~0,4!"=="http"\s+set\s+"SCANNER_ORIGIN=%~1"/i,
    'SCANNER_ORIGIN must only be overwritten when %~1 starts with http'
  );

  assert.doesNotMatch(
    batContent,
    /else\s*\(\s*set\s+"SCANNER_ORIGIN=%~1"/i,
    'SCANNER_ORIGIN must not be unconditionally set from %~1'
  );
});

test('run-scanner.bat forwards all arguments to runner.py and only pauses without args', () => {
  assert.ok(
    batContent.includes('runner.py %*'),
    'runner.py must receive all arguments via %*'
  );

  const runnerIndex = batLines.findIndex((line) => line.includes('runner.py %*'));
  assert.ok(runnerIndex >= 0);

  const trailingLines = batLines.slice(runnerIndex + 1).map((line) => line.trim());
  assert.ok(
    trailingLines.some((line) => /^if\s+"%~1"==""\s+pause$/i.test(line)),
    'pause must only run when no arguments were given'
  );
  assert.ok(
    !trailingLines.some((line) => /^pause$/i.test(line)),
    'Unconditional pause after runner.py must not be present'
  );
});

const readScript = (name) => fs.readFileSync(new URL(`../scripts/scanner/${name}`, import.meta.url), 'utf8');
const ID_COMMAND = batContent.match(/in \('python -c "([^"]+)"'\) do set "SCANNER_RUNNER_ID=%%i"/)?.[1];

test('run-scanner.bat is the first PC by default and takes another name only from runner-id.txt', () => {
  const marker = 'if exist "%SCANNER_STATE_DIR%\\runner-id.txt" ';
  const steps = ['set "SCANNER_RUNNER_ID=okul-pc-runner-1"', `${marker}set "SCANNER_RUNNER_ID="`, `${marker}for /f "delims=" %%i in (`,
    'if not defined SCANNER_RUNNER_ID (', '    echo [HATA] runner-id.txt', '    pause', '    exit /b 1', ')', '%SCANNER_START% python'];
  // Cleared before reading and refused when still empty: a broken file never falls back to the first PC's name.
  let position = -1;
  for (const step of steps) {
    position = batLines.findIndex((line, index) => index > position && line.startsWith(step));
    assert.ok(position >= 0, `${step} must follow the step before it`);
  }
  assert.equal(batContent.match(/okul-pc-runner-1/g).length, 1);
  assert.doesNotMatch(batContent, /\bgoto\b/i, 'cmd can miss a label in a file with LF line endings');
  assert.doesNotMatch(ID_COMMAND, /[%!^]/, 'cmd would change these characters');
});

test('the runner-id.txt reader accepts one clean name and nothing else', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-id-'));
  const read = (content) => {
    fs.writeFileSync(path.join(directory, 'runner-id.txt'), content);
    return execFileSync('python3', ['-B', '-c', ID_COMMAND], { env: { ...process.env, SCANNER_STATE_DIR: directory }, encoding: 'utf8' }).trim();
  };
  try {
    for (const good of ['pc-2', 'pc-2\r\n', '\ufeffpc-2 \nother']) assert.equal(read(good), 'pc-2');
    for (const bad of ['', '\r\npc-2', 'pc 2', 'pc!2', 'pc&2', 'ofis-\u015f', 'a'.repeat(65), Buffer.from('\ufeffpc-2', 'utf16le')]) assert.equal(read(bad), '');
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
});

test('run-scanner.bat lowers the priority only with the marker and skips the first download when announcing off', () => {
  assert.ok(batContent.includes('set "SCANNER_START="\nif exist "%SCANNER_STATE_DIR%\\scanner-low-priority" set "SCANNER_START=start "" /b /wait /belownormal"\n'));
  assert.ok(batLines.includes('%SCANNER_START% python scripts\\scanner\\runner.py %*'));
  assert.match(batContent, /if not "%~1"=="--announce-off" if not exist "%SCANNER_DATABASE_DIR%\\daily\.cvd"/);
});

test('run-scanner.bat passes on how the program ended, so a failed --announce-off or --update is seen', () => {
  // cmd /c returns the result of the last command; without the explicit exit that was the IF, which always succeeds.
  assert.match(batContent, /runner\.py %\*\n(::[^\n]*\n)?set "SCANNER_EXIT=%ERRORLEVEL%"\nif "%~1"=="" pause\nexit \/b %SCANNER_EXIT%\s*$/);
  const setup = readScript('setup-office-pc.ps1');
  assert.match(setup, /--announce-off < NUL'\n\s+\$AnnounceExit = \$LASTEXITCODE/);
});

test('run-scanner.bat uses clamd only with its marker file', () => {
  assert.equal(batContent.match(/SCANNER_CLAMD/g).length, 1);
  assert.ok(batLines.includes('if exist "%SCANNER_STATE_DIR%\\scanner-clamd" set "SCANNER_CLAMD=clamd"'));
});

test('TopkapiScanner.vbs obeys the off marker, runs hidden and keeps the log bounded', () => {
  const vbs = readScript('TopkapiScanner.vbs');
  assert.match(vbs, /^[\x00-\x7f]*$/);
  assert.match(vbs, /Do Until files\.FileExists\(stateFolder & "\\scanner-off"\)\r?\n\s+TrimLog\r?\n\s+shell\.Run .*run-scanner\.bat < NUL >> " & Chr\(34\) & logFile & Chr\(34\) & " 2>&1", 0, True\r?\n\s+WScript\.Sleep 30000\r?\nLoop/);
  assert.match(vbs, /Size > MAX_LOG_BYTES/);
});

test('setup-office-pc.ps1 protects the first PC, secrets and the off switch', () => {
  const setup = readScript('setup-office-pc.ps1');
  assert.match(setup, /^[\x00-\x7f]*$/);
  assert.doesNotMatch(setup.replace(/^\s*#.*$/gm, ''), /Get-Content|ReadAllText|MaxValue|-RepetitionDuration/);
  const guard = setup.indexOf("Join-Path $StateDir 'TopkapiScanner.vbs'");
  for (const change of ['Unregister-ScheduledTask', 'New-Item -', 'WriteAllText', 'Remove-Item', 'taskkill', 'Register-ScheduledTask -TaskName']) {
    assert.ok(guard > 0 && setup.indexOf(change) > guard, `${change} must come after the first-PC guard`);
  }
  assert.match(setup, /if \(\$RunnerId -eq 'okul-pc-runner-1'\) \{ Stop-Setup/);
  assert.match(setup, /if \(-not \$HasScannerTask\) \{ New-Item -ItemType File -Force \$OffMarker/);
  const off = setup.slice(setup.indexOf("if ($Scanner -eq 'Off')"));
  assert.ok(off.indexOf('$OffMarker') < off.indexOf('taskkill') && off.indexOf('taskkill') < off.indexOf('--announce-off'));
  assert.equal(setup.match(/Start-ScheduledTask/g).length, 1, 'only -Scanner On starts the scanner');
  assert.equal(setup.match(/IgnoreNew/g).length, 1);
  assert.match(setup, /-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
  assert.match(setup, /-Priority 5 /);
});

test('setup-office-secrets.ps1 never shows a secret and keeps a file only after Cloudflare accepted it', () => {
  const script = readScript('setup-office-secrets.ps1');
  assert.match(script, /^[\x00-\x7f]*$/);
  const code = script.replace(/^\s*#.*$/gm, '');
  const guard = code.indexOf('.topkapi-print-agent');
  for (const change of ['wrangler login', 'New-SecretFile $Draft', 'secret put', 'Move-Item', 'Remove-Item']) {
    assert.ok(guard > 0 && code.lastIndexOf(change) > guard, `${change} must exist after the first-PC guard`);
  }
  assert.match(code, /-cne 'okul-pc-runner-2'/);
  assert.match(code, /File = 'ocr-link\.secret'; Name = 'OFFICE_OCR_SECRET_2'; Target = '--config workers\/office-ocr\/wrangler\.jsonc'/);
  assert.match(code, /File = 'scanner\.secret'; Name = 'SCANNER_SECRET_2'; Target = '--env production'/);
  // The value lives in one expression that ends in the file; the only file read back is the PC's name.
  assert.equal(code.match(/ToBase64String/g).length, 1);
  assert.match(code, /WriteAllText\(\$Path, \[Convert\]::ToBase64String/);
  assert.deepEqual(code.match(/Get-Content[^)]*/g), ['Get-Content $IdFile -TotalCount 1']);
  assert.doesNotMatch(code, /Clipboard|ReadAll|\btype\b|Tee-Object|Start-Transcript/i);
  assert.match(code, /secret put [^\n]* < `"\$Draft`""\s+if \(\$LASTEXITCODE -eq 0\) \{\s+Move-Item \$Draft \$File/);
  assert.match(code, /finally \{\s+if \(Test-Path \$Draft\) \{ Remove-Item \$Draft \}/);
  assert.match(code, /finally \{\s+& npx\.cmd --no-install wrangler logout/);
  // A missing Wrangler must stop the script: npx would ask to download it and read the secret as the answer.
  assert.equal(code.match(/npx(\.cmd)? --no-install wrangler /g).length, 3);
  assert.doesNotMatch(code, /npx(\.cmd)? wrangler/);
  assert.ok(code.indexOf('node_modules\\wrangler\\package.json') < code.indexOf('wrangler login'));
});
