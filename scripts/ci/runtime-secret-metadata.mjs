import assert from 'node:assert/strict';

// Reviewed names only. D1_ANALYTICS_API_TOKEN powers the staff D1 usage counter;
// see docs/d1-usage-counter.md and its introduction in commit 9acc1d8.
// STAFF_ROSTER_PIN protects timesheet people changes and past corrections; it is not in the required list.
const expectedSecretNames = [
    'APPS_SCRIPT_API_KEY', 'APPS_SCRIPT_URL',
    'D1_ANALYTICS_API_TOKEN',
    'PRINTER_SECRET', 'PRINT_R2_ACCESS_KEY_ID', 'PRINT_R2_SECRET_ACCESS_KEY',
    'R2_ACCESS_KEY_ID', 'R2_ACCOUNT_ID', 'R2_SECRET_ACCESS_KEY', 'REFERENCE_MAIL_ENDPOINT', 'REFERENCE_MAIL_TOKEN',
    'SCANNER_SECRET', 'STAFF_BOOTSTRAP_TOKEN', 'STAFF_ROSTER_PIN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'
];
// SCANNER_SECRET_2 lets the second office PC scan (docs/ikinci-ofis-bilgisayari-kurulumu.md). Deleting it shuts out only that PC,
// so the live Worker may or may not have it. Nothing else is optional.
const optionalSecretNames = ['SCANNER_SECRET_2'];

export function assertProductionRuntimeSecretMetadata(secrets, requiredNames) {
    // Project metadata only; never inspect secret content or accept new names automatically.
    const actualSecrets = (Array.isArray(secrets) ? secrets : secrets?.secrets || [])
        .map(secret => ({ name: secret.name, type: secret.type }));
    // Default string sort uses UTF-16 code units and is independent of the runner locale.
    const actualNames = actualSecrets.map(secret => secret.name);
    const presentOptionalNames = optionalSecretNames.filter(name => actualNames.includes(name));
    assert.deepEqual(actualNames.sort(), [...expectedSecretNames, ...presentOptionalNames].sort(),
        'Production runtime secret metadata differs from the reviewed baseline.');
    for (const requiredName of [...requiredNames, ...presentOptionalNames]) {
        const secret = actualSecrets.find(item => item.name === requiredName);
        assert.equal(secret?.type, 'secret_text', `Required production secret metadata is missing or has the wrong type: ${requiredName}.`);
    }
    return actualSecrets;
}
