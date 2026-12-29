import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const setup = read('scripts/office_panel/setup-office-control.ps1');

test('the setup script is ASCII and changes nothing before every check has passed', () => {
    assert.ok([...setup].every((character) => character.charCodeAt(0) <= 0x7f));
    const refusal = setup.indexOf('Bu bilgisayarin duzeni taninmadi');
    const install = setup.slice(setup.indexOf('# Every check comes before'));
    const firstChange = install.search(/Stop-Listener|New-Item|Remove-Item|Start-ScheduledTask|taskkill/);
    assert.ok(refusal > 0 && firstChange > install.indexOf('Hicbir sey degistirilmedi.'));
    assert.ok(firstChange > install.indexOf('ocr-link.secret'));
    // It must neither read a secret nor touch a task's definition.
    assert.doesNotMatch(setup, /Get-Content[^\n]*secret|Register-ScheduledTask|Unregister-ScheduledTask|Set-ScheduledTask/);
    for (const known of ['.topkapi-print-agent', 'TopkapiScanner.vbs', 'runner-id.txt', 'TopkapiPrintAgent.vbs']) assert.ok(install.slice(0, firstChange).includes(known));
});

test('ending the listener leaves the services it started alone', () => {
    const [body] = setup.match(/^function Stop-Listener \{[\s\S]*?^\}/m);
    assert.match(body, /taskkill \/PID \$\(\$Running\[0\]\.ProcessId\) \/F /);
    assert.doesNotMatch(body, /\/T\b/i);
    // The first process found is ended first, so the loop has to come before the program.
    assert.match(body, /\$Running = @\(Get-ScriptProcess 'TopkapiYonetim\.vbs'\) \+ @\(Get-ScriptProcess 'office_agent\.py'\)/);
    assert.equal(setup.match(/taskkill/g).length, 2, 'one call and the comment that explains it');
});

test('every service loop ends while its own marker exists', () => {
    const panel = read('scripts/office_panel/office_status.py');
    for (const [path, marker] of [['scripts/scanner/TopkapiScanner.vbs', 'scanner-off'], ['scripts/scanner/TopkapiOkuma.vbs', 'reader-off'],
        ['scripts/print_agent/windows/TopkapiPrintAgent.vbs.example', 'printer-off']]) {
        const script = read(path);
        assert.match(script, /^Do Until files\.FileExists\(/m, path);
        assert.ok(script.includes(`\\${marker}"`), path);
        assert.ok(panel.includes(`'${marker}'`), marker);
    }
    const listener = read('scripts/office_panel/TopkapiYonetim.vbs');
    assert.match(listener, /^Do While files\.FileExists\(stateFolder & "\\office-control"\)/m);
    assert.ok(setup.includes("'office-control'") && panel.includes("CONTROL_MARKER = 'office-control'"));
});
