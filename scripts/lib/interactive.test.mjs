import './test-config.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { MireaError } from './browser.mjs';
import { failure } from './commands.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));

// Only help, rejected arguments, and locally blacklisted IDs are used here.
// Firefox uses a fresh test-owned profile; no test contacts the portal.
async function start(t, args = ['interactive'], invalidProfile = false) {
    const directory = await mkdtemp(join(tmpdir(), 'mirea-interactive-'));
    const profile = join(directory, 'profile');
    if (invalidProfile) await writeFile(profile, 'not a directory');
    const child = spawn(process.execPath, [cli, ...args], {
        cwd: directory, env: { ...process.env, MIREA_PROFILE: profile },
        stdio: ['pipe', 'pipe', 'pipe'], detached: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    const firstOutput = once(child.stdout, 'data');
    const finished = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({
            code, signal, stdout, stderr,
            responses: stdout.trim() ? stdout.trim().split('\n').map(line => JSON.parse(line)) : [],
        }));
    });
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            await Promise.race([finished, delay(1000)]);
            if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL');
            await finished;
        }
        await rm(directory, { recursive: true, force: true });
    });
    return { child, finished, firstOutput };
}

const options = { timeout: 15_000 };

test('piped interactive commands drain in order at EOF and recover from command errors', options, async t => {
    const { child, finished } = await start(t);
    child.stdin.end('--help\ncourse 101\nassignment 0\n--help\n');
    const result = await finished;
    assert.equal(result.code, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.responses.map(row => row.ok ? 'OK' : row.error.code), [
        'OK', 'NOT_AVAILABLE', 'INVALID_ARGUMENT', 'OK',
    ]);
    assert.equal(result.responses[1].error.diagnostics.stage, 'command');
});

test('interactive input ignores blanks, rejects nesting and credential arguments, and does not execute after quit', options, async t => {
    const { child, finished } = await start(t);
    child.stdin.end('\n \n--help\ninteractive\nlogin user PRIVATE_TEST_VALUE\nexit extra\n--help\nquit\nassignment 0\n');
    const result = await finished;
    assert.equal(result.code, 0);
    assert.deepEqual(result.responses.map(row => row.ok ? 'OK' : row.error.code), [
        'OK', 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'INVALID_ARGUMENT', 'OK',
    ]);
    assert.equal(result.stdout.includes('PRIVATE_TEST_VALUE'), false);
    assert.equal(result.stderr, '');
});

for (const command of ['exit', 'quit']) {
    test(`${command} closes the interactive session without an extra JSON response`, options, async t => {
        const { child, finished } = await start(t);
        child.stdin.end(`--help\n${command}\nassignment 0\n`);
        const result = await finished;
        assert.equal(result.code, 0);
        assert.deepEqual(result.responses.map(row => row.ok), [true]);
    });
}

test('empty EOF closes an interactive browser without emitting a fake command result', options, async t => {
    const { child, finished } = await start(t);
    child.stdin.end();
    const result = await finished;
    assert.equal(result.code, 0);
    assert.deepEqual(result.responses, []);
    assert.equal(result.stderr, '');
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    test(`${signal} gracefully closes an idle interactive session`, options, async t => {
        const { child, finished, firstOutput } = await start(t);
        child.stdin.write('--help\n');
        await firstOutput;
        child.kill(signal);
        const result = await finished;
        assert.equal(result.code, code);
        assert.equal(result.signal, null);
        assert.deepEqual(result.responses.map(row => row.ok), [true]);
        assert.equal(result.stderr, '');
    });
}

test('a closed output pipe shuts down the interactive browser instead of hanging', options, async t => {
    const { child, finished, firstOutput } = await start(t);
    child.stdin.write('--help\n');
    await firstOutput;
    child.stdout.destroy();
    child.stdin.write('--help\n');
    const result = await finished;
    assert.equal(result.code, 1);
    assert.equal(result.signal, null);
    assert.match(result.stderr, /^MIREA could not write command output\.\n$/);
});

test('interactive browser startup failures remain structured JSON errors', options, async t => {
    const { child, finished } = await start(t, ['interactive'], true);
    child.stdin.end('--help\n');
    const result = await finished;
    assert.equal(result.code, 1);
    assert.deepEqual(result.responses.map(row => [row.ok, row.error.code, row.error.diagnostics.stage]), [
        [false, 'BROWSER_UNAVAILABLE', 'interactive'],
    ]);
    assert.equal(result.stderr, '');
});

test('one-shot help and argument errors keep their JSON and exit-status contracts', options, async t => {
    for (const [args, code, error] of [
        [['--help'], 0, null], [['assignment', '0'], 1, 'INVALID_ARGUMENT'],
        [['interactive', 'extra'], 1, 'INVALID_ARGUMENT'],
    ]) {
        await t.test(args.join(' '), async t => {
            const { child, finished } = await start(t, args);
            child.stdin.end();
            const result = await finished;
            assert.equal(result.code, code);
            assert.equal(result.responses.length, 1);
            assert.equal(result.responses[0].ok, error === null);
            if (error) assert.equal(result.responses[0].error.code, error);
            assert.equal(result.stderr, '');
        });
    }
});

test('shared CLI failures preserve authentication recovery and redact unexpected diagnostics', () => {
    const authentication = failure(new MireaError('AUTH_REQUIRED', 'Run login.'));
    assert.equal(authentication.error.code, 'AUTH_REQUIRED');
    const unexpected = failure(new Error('private password and browser URL'));
    assert.equal(unexpected.error.code, 'PORTAL_ERROR');
    assert.equal(JSON.stringify(unexpected).includes('private password and browser URL'), false);
});
