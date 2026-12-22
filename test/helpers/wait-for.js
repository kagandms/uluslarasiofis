import assert from 'node:assert/strict';

/** Waits for the expected state itself, so a busy machine only makes the test slower. */
export async function waitFor(description, isReached, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    while (!isReached()) {
        if (Date.now() > deadline) assert.fail(`Timed out after ${timeoutMs} ms waiting for: ${description}`);
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
}
