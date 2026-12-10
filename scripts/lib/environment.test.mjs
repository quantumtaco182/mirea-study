import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), 'mirea-env-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    // Exercise the real CLI and default file lookup without touching local settings.
    await cp(new URL('../', import.meta.url), join(directory, 'scripts'), { recursive: true });
    return directory;
}

function run(directory, body, overrides = {}) {
    const env = { ...process.env };
    for (const key of ['MIREA_ENV_DEFAULT', 'MIREA_ENV_OVERRIDE', 'MIREA_ENV_EMPTY']) delete env[key];
    const loader = pathToFileURL(join(directory, 'scripts/lib/environment.mjs')).href;
    return spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { loadEnvironment } from ${JSON.stringify(loader)};
        loadEnvironment();
        ${body}
    `], { cwd: tmpdir(), env: { ...env, ...overrides }, encoding: 'utf8' });
}

test('repository .env defaults work from another directory without replacing explicit or empty values', async t => {
    const directory = await fixture(t);
    await writeFile(join(directory, '.env'), [
        '# Local defaults',
        'MIREA_ENV_DEFAULT="a path with spaces # literal"',
        'MIREA_ENV_OVERRIDE=file',
        'MIREA_ENV_EMPTY=file',
    ].join('\n'));
    const result = run(directory, `console.log(JSON.stringify([
        process.env.MIREA_ENV_DEFAULT, process.env.MIREA_ENV_OVERRIDE, process.env.MIREA_ENV_EMPTY,
    ]));`, { MIREA_ENV_OVERRIDE: 'explicit', MIREA_ENV_EMPTY: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), ['a path with spaces # literal', 'explicit', '']);
});

test('a missing optional .env preserves explicit environment configuration', async t => {
    const directory = await fixture(t);
    const result = run(directory, 'console.log(JSON.stringify(process.env.MIREA_ENV_OVERRIDE));', {
        MIREA_ENV_OVERRIDE: 'explicit',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout), 'explicit');
});

test('CLI reports an unreadable .env as a safe setup error even for help', async t => {
    const directory = await fixture(t);
    await mkdir(join(directory, '.env'));
    const result = spawnSync(process.execPath, [join(directory, 'scripts/cli.mjs'), '--help'], {
        cwd: tmpdir(), encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), {
        ok: false,
        error: { code: 'SETUP_REQUIRED', message: 'Could not read the skill .env file. Check that it is a readable file.' },
    });
    assert.equal(result.stdout.includes(directory), false);
});
