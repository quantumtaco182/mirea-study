import assert from 'node:assert/strict';
import test from 'node:test';
import { MireaError, origin } from './browser.mjs';
import { courses } from './courses.mjs';
import { withStage } from './diagnostics.mjs';

const secret = 'https://example.invalid/?password=DO_NOT_LOG_THIS';

for (const [name, category] of [
    ['TimeoutError', 'TIMEOUT'], ['SyntaxError', 'INVALID_RESPONSE'], ['Error', 'UNEXPECTED_ERROR'],
]) {
    test(`diagnostics redact ${name} messages and retain the failing stage`, async () => {
        const cause = new Error(secret);
        cause.name = name;
        await assert.rejects(withStage('command', () => withStage('courses.fetch', () => { throw cause; })), error => {
            assert.equal(error.code, 'PORTAL_ERROR');
            assert.deepEqual(error.diagnostics, { stage: 'courses.fetch', category });
            const output = JSON.stringify({ code: error.code, message: error.message, diagnostics: error.diagnostics });
            assert.equal(output.includes(secret), false);
            assert.equal(output.includes('DO_NOT_LOG_THIS'), false);
            return true;
        });
    });
}

test('diagnostics preserve authentication errors for CLI recovery', async () => {
    await assert.rejects(withStage('courses.navigation', () => {
        throw new MireaError('AUTH_REQUIRED', 'Run login.');
    }), error => {
        assert.equal(error.code, 'AUTH_REQUIRED');
        assert.equal(error.message, 'Run login.');
        assert.deepEqual(error.diagnostics, { stage: 'courses.navigation' });
        return true;
    });
});

for (const stage of ['navigation', 'configuration', 'fetch']) {
    test(`enrolled-course ${stage} failures have safe, specific diagnostics`, async () => {
        const fail = () => { const error = new Error(secret); error.name = 'TimeoutError'; throw error; };
        const page = {
            goto: async () => stage === 'navigation' ? fail() : null,
            url: () => `${origin}/my/courses.php`,
            locator: selector => ({ count: async () => selector === 'body#page-my-index' ? 1 : 0 }),
            waitForFunction: async () => stage === 'configuration' ? fail() : undefined,
            evaluate: async () => fail(),
        };
        await assert.rejects(courses(page), error => {
            assert.equal(error.code, 'PORTAL_ERROR');
            assert.deepEqual(error.diagnostics, { stage: `courses.${stage}`, category: 'TIMEOUT' });
            assert.equal(error.message.includes(secret), false);
            return true;
        });
    });
}
