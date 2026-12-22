import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANONICAL_ORIGIN, checkReadOnlyHealth, PRODUCTION_ORIGIN } from '../scripts/ci/post-deploy-healthcheck.mjs';
import { gitAuthEnv } from '../scripts/ci/git-auth-env.mjs';

const guard = fileURLToPath(new URL('../scripts/ci/check-release-sha.mjs', import.meta.url));
const artifactGuard = fileURLToPath(new URL('../scripts/ci/candidate-artifact.mjs', import.meta.url));
const backupGuard = fileURLToPath(new URL('../scripts/ci/check-backup-evidence.mjs', import.meta.url));
const rollbackGuard = fileURLToPath(new URL('../scripts/ci/check-rollback-evidence.mjs', import.meta.url));

test('release SHA guard rejects another repository, dispatch branch, input or checkout', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-guard-'));
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
        git('init', '--initial-branch=production');
        git('-c', 'user.name=Synthetic CI', '-c', 'user.email=ci@example.invalid', 'commit', '--allow-empty', '-m', 'synthetic');
        const sha = git('rev-parse', 'HEAD');
        git('update-ref', 'refs/remotes/origin/production', sha);
        const env = { ...process.env, GITHUB_REPOSITORY: 'kagandms/uluslarasiofis', GITHUB_REF: 'refs/heads/production', GITHUB_SHA: sha, RELEASE_SHA: sha };
        const run = overrides => spawnSync(process.execPath, [guard], { cwd: root, env: { ...env, ...overrides }, encoding: 'utf8' });
        assert.equal(run({}).status, 0);
        for (const overrides of [
            { GITHUB_REPOSITORY: 'someone/fork' },
            { GITHUB_REF: 'refs/heads/work' },
            { GITHUB_SHA: '0'.repeat(40) },
            { RELEASE_SHA: sha.slice(0, 7) },
            { RELEASE_SHA: `$(echo ${sha})` },
            { RELEASE_SHA: '0'.repeat(40) }
        ]) assert.notEqual(run(overrides).status, 0, JSON.stringify(overrides));
        git('-c', 'user.name=Synthetic CI', '-c', 'user.email=ci@example.invalid', 'commit', '--allow-empty', '-m', 'next synthetic');
        const next = git('rev-parse', 'HEAD');
        assert.notEqual(run({ RELEASE_SHA: next, GITHUB_SHA: next }).status, 0, 'A newer checkout cannot use stale production approval');
        git('update-ref', 'refs/remotes/origin/production', next);
        assert.equal(run({ RELEASE_SHA: next, GITHUB_SHA: next }).status, 0);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('release artifact manifest binds allowlisted hidden build files and rejects sensitive or unexpected files', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-artifact-'));
    const dist = join(root, 'dist');
    const sha = 'a'.repeat(40);
    const roundtrip = join(root, 'uploaded-artifact');
    try {
        mkdirSync(join(dist, 'assets'), { recursive: true });
        mkdirSync(join(dist, 'client'), { recursive: true });
        mkdirSync(join(dist, 'uluslarasiofis_local', '.vite'), { recursive: true });
        writeFileSync(join(dist, 'index.html'), '<main>candidate</main>');
        writeFileSync(join(dist, 'assets', 'app.js'), 'export default 1;');
        writeFileSync(join(dist, 'client', '.assetsignore'), '/index.html\n');
        writeFileSync(join(dist, 'uluslarasiofis_local', '.vite', 'manifest.json'), '{}\n');
        writeFileSync(join(root, 'candidate-sha.txt'), `${sha}\n`);
        writeFileSync(join(root, 'candidate-config.sha256'), '');
        const run = (...args) => spawnSync(process.execPath, [artifactGuard, ...args], { cwd: root, encoding: 'utf8' });
        assert.equal(run('create', sha).status, 0);
        assert.equal(run('verify', sha).status, 0);
        const manifest = JSON.parse(readFileSync(join(root, 'candidate-artifact.json'), 'utf8'));
        assert.deepEqual(manifest.files.filter(file => file.path.startsWith('client/.') || file.path.includes('/.vite/')).map(file => file.path), [
            'client/.assetsignore', 'uluslarasiofis_local/.vite/manifest.json'
        ]);
        assert.notEqual(run('verify', 'b'.repeat(40)).status, 0);

        // Model the artifact service's default hidden-file exclusion: verification must reject the incomplete download.
        mkdirSync(roundtrip);
        cpSync(dist, join(roundtrip, 'dist'), { recursive: true, filter: source => !source.includes(`${join('client', '.assetsignore')}`) && !source.includes(`${join('uluslarasiofis_local', '.vite')}`) });
        cpSync(join(root, 'candidate-artifact.json'), join(roundtrip, 'candidate-artifact.json'));
        cpSync(join(root, 'candidate-sha.txt'), join(roundtrip, 'candidate-sha.txt'));
        cpSync(join(root, 'candidate-config.sha256'), join(roundtrip, 'candidate-config.sha256'));
        assert.notEqual(run('verify', sha, roundtrip).status, 0, 'A hidden-file-dropping artifact round trip must fail verification.');

        // Model include-hidden-files: true; the exact downloaded tree must verify successfully.
        rmSync(roundtrip, { recursive: true, force: true });
        mkdirSync(roundtrip);
        cpSync(dist, join(roundtrip, 'dist'), { recursive: true });
        cpSync(join(root, 'candidate-artifact.json'), join(roundtrip, 'candidate-artifact.json'));
        cpSync(join(root, 'candidate-sha.txt'), join(roundtrip, 'candidate-sha.txt'));
        cpSync(join(root, 'candidate-config.sha256'), join(roundtrip, 'candidate-config.sha256'));
        assert.equal(run('verify', sha, roundtrip).status, 0);

        writeFileSync(join(dist, 'index.html'), '<main>modified</main>');
        assert.notEqual(run('verify', sha).status, 0);
        writeFileSync(join(dist, 'index.html'), '<main>candidate</main>');
        unlinkSync(join(root, 'candidate-artifact.json'));
        writeFileSync(join(dist, 'client', '.env'), 'MUST_NOT_UPLOAD=1');
        assert.notEqual(run('create', sha).status, 0, 'Environment files must fail closed before upload.');
        unlinkSync(join(dist, 'client', '.env'));
        writeFileSync(join(dist, 'assets', 'backup.sql'), 'MUST_NOT_UPLOAD');
        assert.notEqual(run('create', sha).status, 0, 'Database exports must fail closed before upload.');
        unlinkSync(join(dist, 'assets', 'backup.sql'));
        writeFileSync(join(dist, 'assets', 'private.txt'), '-----BEGIN PRIVATE KEY-----\nMUST_NOT_UPLOAD');
        assert.notEqual(run('create', sha).status, 0, 'Private key content must fail closed before upload.');
        unlinkSync(join(dist, 'assets', 'private.txt'));
        writeFileSync(join(dist, 'client', '.unreviewed-hidden-file'), 'unexpected');
        assert.notEqual(run('create', sha).status, 0, 'Unknown hidden files must fail closed before upload.');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('production backup evidence requires a fresh backup and recent successful restore drill', () => {
    const root = mkdtempSync(join(tmpdir(), 'backup-evidence-'));
    const evidencePath = join(root, 'evidence.json');
    const now = Date.parse('2026-10-15T12:00:00Z');
    const evidence = {
        environment: 'production',
        backup_id: 'backup-20261015-abc123',
        backup_verified_at: '2026-10-15T11:30:00Z',
        coverage: { d1_snapshot: true, d1_sql_export: true, r2_objects: true },
        restore_drill: {
            verified_at: '2026-10-01T11:30:00Z',
            evidence_ref: 'a'.repeat(64),
            result: 'passed',
            coverage: { d1: true, r2: true }
        }
    };
    try {
        writeFileSync(evidencePath, JSON.stringify(evidence));
        const run = () => spawnSync(process.execPath, [backupGuard, evidencePath], {
            encoding: 'utf8', env: { ...process.env, EVIDENCE_NOW: new Date(now).toISOString() }
        });
        assert.equal(run().status, 0);
        evidence.backup_verified_at = '2026-10-08T00:00:00Z';
        writeFileSync(evidencePath, JSON.stringify(evidence));
        assert.notEqual(run().status, 0, 'stale backup must block publication');
        evidence.backup_verified_at = '2026-10-15T11:30:00Z';
        evidence.restore_drill.result = 'failed';
        writeFileSync(evidencePath, JSON.stringify(evidence));
        assert.notEqual(run().status, 0, 'failed restore drill must block publication');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('rollback evidence requires fresh schema, secret, binding and cron compatibility checks', () => {
    const root = mkdtempSync(join(tmpdir(), 'rollback-evidence-'));
    const evidencePath = join(root, 'evidence.json');
    const now = Date.parse('2026-10-15T12:00:00Z');
    const evidence = {
        environment: 'production',
        verified_at: '2026-10-15T11:30:00Z',
        current_version_id: 'current-version-123',
        rollback_version_id: 'rollback-version-123',
        evidence_ref: 'b'.repeat(64),
        result: 'passed',
        compatibility: { schema: true, runtime_secrets: true, d1_r2_bindings: true, cron_schedules: true }
    };
    try {
        writeFileSync(evidencePath, JSON.stringify(evidence));
        const run = () => spawnSync(process.execPath, [rollbackGuard, evidencePath], {
            encoding: 'utf8', env: { ...process.env, EVIDENCE_NOW: new Date(now).toISOString() }
        });
        assert.equal(run().status, 0);
        evidence.compatibility.cron_schedules = false;
        writeFileSync(evidencePath, JSON.stringify(evidence));
        assert.notEqual(run().status, 0);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('post-deploy health check uses only fixed public GET routes and rejects any other host', async () => {
    const requests = [];
    const fakeFetch = async (url, options) => {
        requests.push({ url: url.toString(), options });
        return { status: 200, redirected: false };
    };
    await checkReadOnlyHealth(fakeFetch);
    assert.equal(requests.length, 6);
    assert.ok(requests.every(({ url, options }) => new URL(url).origin === PRODUCTION_ORIGIN
        && options.method === 'GET' && options.redirect === 'manual'));
    await assert.rejects(checkReadOnlyHealth(fakeFetch, 'https://attacker.example'));
    await assert.rejects(checkReadOnlyHealth(async () => ({ status: 503, redirected: false })));
    await assert.rejects(checkReadOnlyHealth(async () => ({ status: 500, redirected: false })));
});

test('post-deploy health check accepts canonical redirects only when Location and canonical GET 200 match', async () => {
    for (const status of [301, 302, 307, 308]) {
        const requests = [];
        const fakeFetch = async (url, options) => {
            const parsed = new URL(url);
            requests.push({ url: parsed.href, options });
            if (parsed.origin === PRODUCTION_ORIGIN && parsed.pathname === '/') {
                return { status, redirected: false, headers: new Headers({ location: `${CANONICAL_ORIGIN}/` }) };
            }
            return { status: 200, redirected: false };
        };
        await checkReadOnlyHealth(fakeFetch);
        assert.equal(requests.length, 7);
        assert.ok(requests.every(({ options }) => options.method === 'GET' && options.redirect === 'manual'));
        assert.equal(requests.filter(({ url }) => new URL(url).origin === CANONICAL_ORIGIN).length, 1);
        assert.equal(requests[1].url, `${CANONICAL_ORIGIN}/`);
    }

    await assert.rejects(checkReadOnlyHealth(async url => {
        if (new URL(url).pathname === '/') {
            return { status: 302, redirected: false, headers: new Headers({ location: 'https://attacker.example/' }) };
        }
        return { status: 200, redirected: false };
    }));

    await assert.rejects(checkReadOnlyHealth(async url => {
        if (new URL(url).pathname === '/') {
            return { status: 308, redirected: false, headers: new Headers({ location: `${CANONICAL_ORIGIN}/basvuru/` }) };
        }
        return { status: 200, redirected: false };
    }));

    await assert.rejects(checkReadOnlyHealth(async url => {
        const parsed = new URL(url);
        if (parsed.origin === PRODUCTION_ORIGIN && parsed.pathname === '/') {
            return { status: 308, redirected: false, headers: new Headers({ location: `${CANONICAL_ORIGIN}/` }) };
        }
        if (parsed.origin === CANONICAL_ORIGIN) {
            return { status: 503, redirected: false };
        }
        return { status: 200, redirected: false };
    }));

    await assert.rejects(checkReadOnlyHealth(async url => {
        const parsed = new URL(url);
        if (parsed.origin === PRODUCTION_ORIGIN && parsed.pathname === '/') {
            return { status: 301, redirected: false, headers: new Headers({ location: `${CANONICAL_ORIGIN}/` }) };
        }
        if (parsed.origin === CANONICAL_ORIGIN) {
            return { status: 301, redirected: false, headers: new Headers({ location: `${PRODUCTION_ORIGIN}/` }) };
        }
        return { status: 200, redirected: false };
    }));
});

test('CI jobs run side by side without dropping a check, and Validate fails unless all of them succeed', () => {
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const readJob = (id) => ci.match(new RegExp(`\\n  ${id}:\\n([\\s\\S]*?)(?=\\n  (?:#|[a-z]+:\\n)|$)`))[1];

    // Every quarter runs twice, and the quarters together use the same files as `npm test`.
    const tests = readJob('tests');
    const files = pkg.scripts.test.split(' ').at(-1);
    assert.match(tests, /shard: \[1, 2, 3, 4\]/);
    assert.match(tests, /TEST_SHARD: \$\{\{ matrix\.shard \}\}\/4/);
    assert.equal(tests.split(`--test --test-shard="$TEST_SHARD" '${files}'`).length - 1, 2);
    for (const command of ['actionlint"', 'npm audit --omit=dev --audit-level=high', 'test:receipt-stability -- 20',
        'unittest discover -s test/scanner', 'unittest discover -s scripts/print_agent', 'rm -rf .ci-venv', 'npm run ci:local']) {
        assert.ok(readJob('checks').includes(command), command);
    }
    assert.ok(readJob('build').includes('npm run build:production'));
    assert.doesNotMatch(ci.replace(/steps\.download\d/g, '').replace(/continue-on-error: true\n\s+uses: actions\/download-artifact/g, ''), /continue-on-error/);

    const gate = readJob('validate');
    assert.match(gate, /name: Validate\n/);
    assert.match(gate, /needs: \[tests, checks, build\]/);
    assert.match(gate, /if: \$\{\{ always\(\) \}\}/);
    for (const name of ['TESTS', 'CHECKS', 'BUILD']) assert.ok(gate.includes(`test "$${name}" = success`), name);
});

test('production release workflow stays manual, serialized, environment-gated and explicitly opted into', () => {
    const workflow = readFileSync(new URL('../.github/workflows/production-release.yml', import.meta.url), 'utf8');
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    assert.match(workflow, /^  workflow_dispatch:/m);
    assert.doesNotMatch(workflow, /^  (?:push|pull_request|schedule|workflow_run):/m);
    assert.match(workflow, /group: production-release\s+cancel-in-progress: false/);
    assert.match(workflow, /environment: Production[\s\S]*secrets\.CLOUDFLARE_API_TOKEN/);
    assert.doesNotMatch(workflow, /check-(?:backup|rollback)-evidence|exit 1/);
    assert.match(workflow, /default: preflight/);
    assert.match(workflow, /inputs.operation == 'publish'/);
    assert.match(workflow, /inputs.operation == 'cron-update'/);
    assert.match(workflow, /inputs.operation == 'cron-release'/);
    assert.match(workflow, /update-production-crons\.mjs/);
    assert.match(workflow, /artifact-dry-run\.mjs/);
    assert.match(workflow, /needs: \[candidate, validate\]/);
    assert.doesNotMatch(workflow, /npm run (?:build|deploy)/);
    assert.match(workflow, /sha256sum --check "\$ARTIFACT_ROOT\/candidate-config\.sha256"/);
    assert.doesNotMatch(workflow, /wrangler deploy --env production(?! --dry-run)/);
    assert.doesNotMatch(workflow, /d1 migrations apply .*--remote/);
    assert.match(ci, /candidate-artifact\.mjs create/);
    assert.match(ci, /candidate-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
    assert.match(ci, /include-hidden-files: true/);
    assert.match(ci, /actions\/download-artifact@[\da-f]{40}/);
    assert.match(ci, /candidate-artifact\.mjs verify "\$EXPECTED_SHA" "\$ARTIFACT_ROOT"/);
    assert.match(ci, /sha256sum --check "\$ARTIFACT_ROOT\/candidate-config\.sha256"/);
});

test('local production deploy is blocked while the explicit production dry-run remains available', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.scripts['deploy:production'], 'node scripts/block-local-production-deploy.mjs');
    assert.equal(pkg.scripts['predeploy:production'], undefined);
    assert.match(pkg.scripts['deploy:dry-run:production'], /wrangler deploy --env production --dry-run/);
    assert.equal(pkg.scripts['predeploy:dry-run:production'], 'node scripts/check-production-print-secrets.mjs');

    const result = spawnSync('npm', ['run', 'deploy:production'], {
        cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Production release \(manual\) workflow/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /wrangler deploy/);
});

test('release HEAD confirmation fetches with the job token yet keeps the exact-SHA equality checks and no persisted credentials', () => {
    const workflow = readFileSync(new URL('../.github/workflows/production-release.yml', import.meta.url), 'utf8');
    const start = workflow.indexOf('- name: Confirm production HEAD still matches the reviewed SHA');
    const step = workflow.slice(start, workflow.indexOf('- name: Download artifact produced by exact-SHA CI'));
    assert.ok(start > 0 && step.length > 0);
    assert.match(step, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
    assert.match(step, /http\.https:\/\/github\.com\/\.extraheader/);
    assert.match(step, /::add-mask::/);
    assert.match(step, /git fetch --no-tags origin production/);
    assert.match(step, /test "\$\(git rev-parse HEAD\)" = "\$RELEASE_SHA"/);
    assert.match(step, /test "\$\(git rev-parse refs\/remotes\/origin\/production\)" = "\$RELEASE_SHA"/);
    assert.doesNotMatch(step, /git config|\bset-url\b/);
    assert.equal(/persist-credentials: true/.test(workflow), false);
    assert.equal((workflow.match(/GITHUB_TOKEN:/g) || []).length, 2);
});

test('release script authenticates both production HEAD refresh fetches with the job token only through the child environment', () => {
    assert.deepEqual(gitAuthEnv({}), {});
    assert.deepEqual(gitAuthEnv({ GITHUB_TOKEN: '' }), {});
    const env = gitAuthEnv({ GITHUB_TOKEN: 'synthetic-token' });
    assert.equal(env.GIT_CONFIG_COUNT, '1');
    assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
    assert.equal(env.GIT_CONFIG_VALUE_0, 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:synthetic-token').toString('base64'));
    assert.equal(JSON.stringify(env).includes('synthetic-token'), false);
    const source = readFileSync(new URL('../scripts/ci/exact-artifact-release.mjs', import.meta.url), 'utf8');
    const fetches = source.match(/spawnSync\('git', \['fetch', '--no-tags', 'origin', 'production'\][^)]*\)/g) || [];
    assert.equal(fetches.length, 2);
    assert.ok(fetches.every(call => call.includes('...gitAuthEnv()')));
});

test('local worker smoke refuses credentials, strips ai only from the temp copy, stays local, and checks chatbot 503 fallback', () => {
    const smoke = readFileSync(new URL('../scripts/ci/local-worker-smoke.mjs', import.meta.url), 'utf8');
    for (const credential of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL']) {
        assert.match(smoke, new RegExp(credential));
    }
    assert.match(smoke, /Local smoke refuses service credential/);
    assert.match(smoke, /127\.0\.0\.1/);
    assert.match(smoke, /never switch to a remote endpoint/);
    assert.doesNotMatch(smoke, /--remote/);
    assert.match(smoke, /binding\.remote === false/);
    assert.match(smoke, /config\.ai\?\.binding,\s*'AI'/);
    assert.match(smoke, /config\.env\?\.production\?\.ai\?\.binding,\s*'AI'/);
    assert.match(smoke, /const configPath = join\(checkout, 'wrangler\.jsonc'\)/);
    assert.match(smoke, /delete config\.ai/);
    assert.match(smoke, /delete envConfig\.ai/);
    assert.match(smoke, /writeFileSync\(configPath,/);
    assert.doesNotMatch(smoke, /writeFileSync\(\s*join\(\s*root/);
    assert.match(smoke, /\/api\/public\/chat/);
    assert.match(smoke, /503/);
    assert.match(smoke, /CHATBOT_UNAVAILABLE/);
});
