import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const script = read('scripts/office_panel/setup-office-control-first-pc.ps1');
const undo = script.slice(script.indexOf('if ($GeriAl) {'), script.indexOf('# --- Every check comes before the first change.'));
const install = script.slice(script.indexOf('# --- Every check comes before the first change.'));
const CHANGES = /New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|WriteAll|Invoke-Git switch|Start-ScheduledTask|Stop-Listener/;

/** Applies the script's own pattern and line; both are written so that .NET and JavaScript read them alike. */
function addOffLine(text, marker) {
    const pattern = script.match(/^\$LoopLine = '\(\?m\)(.+)'$/m)[1];
    const line = script.match(/^\$OffLine = '(.+)'$/m)[1].replace('${1}', '$1').replace('MARKER', marker);
    const loops = text.match(new RegExp(pattern, 'gm'))?.length ?? 0;
    return { loops, text: text.replace(new RegExp(pattern, 'gm'), line) };
}

test('the script is ASCII, and nothing changes before the layout is recognised', () => {
    assert.ok([...script].every((character) => character.charCodeAt(0) <= 0x7f));
    const firstChange = install.search(CHANGES);
    assert.ok(install.indexOf("if ($Problems.Count -gt 0)") > 0 && firstChange > install.indexOf('if ($Denetle)'));
    assert.match(install, /if \(\$Denetle\) \{[^}]*exit 0\s*\}/);
    // The undo refuses before its first change, too.
    assert.ok(undo.search(CHANGES) > undo.lastIndexOf('Hicbir sey degistirilmedi'));
    // Everything before both branches only defines functions or stops.
    const start = script.slice(script.indexOf('# --- Which folder'), script.indexOf('if ($GeriAl) {'));
    assert.doesNotMatch(start, CHANGES);
});

test('no running service is stopped, and no task, shortcut or secret is touched', () => {
    assert.doesNotMatch(script, /Register-ScheduledTask|Set-ScheduledTask|Stop-ScheduledTask|Disable-ScheduledTask|\.lnk|Stop-Process/);
    assert.doesNotMatch(script, /(Get-Content|Read-Text|ReadAll\w+|Copy-Item)[^\n]*secret/i);
    const kills = script.split('\n').filter((line) => line.includes('taskkill') && !line.trim().startsWith('#'));
    assert.equal(kills.length, 1);
    assert.doesNotMatch(kills[0], /\/T/);
    assert.match(script, /\$Running = @\(Get-ScriptProcess 'TopkapiYonetim\.vbs'\) \+ @\(Get-ScriptProcess 'office_agent\.py'\)/);
    // The listener comes last in and first out, so it never works with half a change.
    assert.ok(install.indexOf('New-Item -ItemType File -Force $Marker') > install.indexOf('$File.New, $Bytes'));
    assert.ok(undo.indexOf('Remove-Item -LiteralPath $Marker') < undo.indexOf('Copy-Item'));
    assert.deepEqual(script.match(/Remove-Item[^\n]*/g), ['Remove-Item -LiteralPath $Marker }']);
});

test('a hand-made start file gets one changed line and comes back unchanged', () => {
    for (const newline of ['\r\n', '\n']) {
        const scanner = ["' Baslatici", 'Set shell = CreateObject("WScript.Shell")', 'shell.CurrentDirectory = "C:\\x\\repo"', 'Do',
            '    shell.Run "cmd /c scripts\\scanner\\run-scanner.bat < NUL", 0, True', '    WScript.Sleep 30000', 'Loop', ''].join(newline);
        const { loops, text } = addOffLine(scanner, 'scanner-off');
        assert.equal(loops, 1);
        const [before, after] = [scanner.split(newline), text.split(newline)];
        assert.equal(after.length, before.length);
        assert.deepEqual(after.filter((line, index) => line !== before[index]), ['Do Until CreateObject("Scripting.FileSystemObject").FileExists('
            + 'CreateObject("WScript.Shell").ExpandEnvironmentStrings("%USERPROFILE%") & "\\.uluslarasiofis-scanner\\scanner-off")']);
        assert.equal(addOffLine(text, 'scanner-off').loops, 0, 'running it again changes nothing more');
    }
    // "Exit Do" and other loop forms are not taken for the loop's first line.
    assert.equal(addOffLine('Do While True\r\n  Exit Do\r\nLoop', 'x').loops, 0);
    assert.equal(addOffLine('Do\r\nLoop\r\nDo\r\nLoop', 'x').loops, 2);
    assert.match(script, /Matches\(\$Original, \$LoopLine\)\.Count -ne 1/);
    const panel = read('scripts/office_panel/office_status.py');
    for (const marker of ['scanner-off', 'reader-off', 'printer-off']) assert.ok(script.includes(`'${marker}'`) && panel.includes(`'${marker}'`));
});

const git = (directory, ...values) => execFileSync('git', ['-C', directory, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...values],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

test('the guide\'s download also works in a clone of a single branch, and a failed download runs nothing', (context) => {
    const guide = read('docs/bilgisayar-yonetimi.md');
    const block = guide.split('```powershell\n').map((part) => part.split('```')[0]).find((part) => part.includes('-Denetle'));
    const refspec = block.match(/^git -C \$r fetch origin "([^"]+)"$/m)[1];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-pc-'));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const [source, panel] = [path.join(root, 'source'), path.join(root, 'panel')];
    fs.mkdirSync(source);
    git(source, 'init', '-q', '-b', 'production');
    git(source, 'commit', '-q', '--allow-empty', '-m', 'old');
    git(source, 'branch', 'agent/old');
    execFileSync('git', ['clone', '-q', '--single-branch', '--branch', 'agent/old', source, panel]);
    const resolve = () => git(panel, 'rev-parse', '--verify', '--quiet', 'origin/production');
    git(panel, 'fetch', '-q', 'origin', 'production');
    assert.throws(resolve, 'the short form leaves origin/production missing');
    for (const message of ['new', 'newer']) {
        git(source, 'commit', '-q', '--allow-empty', '-m', message);
        git(panel, 'fetch', '-q', 'origin', refspec);
        assert.equal(resolve(), git(source, 'rev-parse', 'production'));
    }

    // Windows PowerShell 5.1 has no &&, and an exit would close the window the block was pasted into.
    assert.doesNotMatch(block, /&&|\|\||\bexit\b/);
    assert.equal(block.match(/if \(\$LASTEXITCODE -eq 0\)/g).length, 2);
    // The script runs, and replaces the copy that -GeriAl needs, only inside the second check.
    const guarded = block.slice(block.lastIndexOf('if ($LASTEXITCODE'), block.indexOf('} else {'));
    for (const command of ['Move-Item', 'powershell -ExecutionPolicy']) {
        assert.equal(block.split(command).length, 2);
        assert.ok(guarded.includes(command));
    }
});

test('the folder moves to the new version and back without losing the branch or untracked files', (context) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-pc-'));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const [source, panel] = [path.join(root, 'source'), path.join(root, 'panel')];
    fs.mkdirSync(source);
    git(source, 'init', '-q', '-b', 'production');
    fs.writeFileSync(path.join(source, 'a.txt'), 'old');
    git(source, 'add', '.');
    git(source, 'commit', '-qm', 'old');
    execFileSync('git', ['clone', '-q', source, panel]);
    git(panel, 'switch', '-q', '-c', 'agent/old');
    fs.mkdirSync(path.join(panel, 'pip'));
    fs.writeFileSync(path.join(panel, 'pip', 'keep.txt'), 'x');
    const oldSha = git(panel, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(source, 'a.txt'), 'new');
    git(source, 'commit', '-qam', 'new');
    git(panel, 'fetch', '-q', 'origin', 'production');
    const newSha = git(panel, 'rev-parse', '--verify', '--quiet', 'origin/production^{commit}');
    assert.notEqual(newSha, oldSha);

    // The same Git commands as in the script.
    assert.ok(install.includes('Invoke-Git switch --quiet --detach $NewSha') && undo.includes('Invoke-Git switch --quiet $OldBranch'));
    git(panel, 'merge-base', '--is-ancestor', oldSha, newSha);
    git(panel, 'switch', '--quiet', '--detach', newSha);
    assert.equal(fs.readFileSync(path.join(panel, 'a.txt'), 'utf8'), 'new');
    assert.equal(git(panel, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.equal(git(panel, 'rev-parse', '--verify', '--quiet', 'refs/heads/agent/old'), oldSha);
    git(panel, 'switch', '--quiet', 'agent/old');
    assert.deepEqual([git(panel, 'rev-parse', 'HEAD'), git(panel, 'branch', '--show-current')], [oldSha, 'agent/old']);
    assert.equal(fs.readFileSync(path.join(panel, 'pip', 'keep.txt'), 'utf8'), 'x');
});
