import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { readCourseBlacklist } from './course-blacklist.mjs';

async function configFile(t, content) {
    const directory = await mkdtemp(join(tmpdir(), 'mirea-blacklist-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, 'course-blacklist.json');
    if (content !== undefined) await writeFile(path, content);
    return pathToFileURL(path);
}

test('blacklist configuration can add and remove course IDs without a stale cache', async t => {
    const url = await configFile(t, '{"7":"An excluded course"}');
    assert.deepEqual(await readCourseBlacklist(url), new Set(['7']));
    await writeFile(url, '{}');
    assert.deepEqual(await readCourseBlacklist(url), new Set());
});

test('default configuration excludes nothing and an external override is reloaded', async t => {
    const previous = process.env.MIREA_COURSE_BLACKLIST;
    t.after(() => {
        if (previous === undefined) delete process.env.MIREA_COURSE_BLACKLIST;
        else process.env.MIREA_COURSE_BLACKLIST = previous;
    });
    delete process.env.MIREA_COURSE_BLACKLIST;
    assert.deepEqual(await readCourseBlacklist(), new Set());
    const url = await configFile(t, '{"101":"Synthetic excluded course"}');
    process.env.MIREA_COURSE_BLACKLIST = fileURLToPath(url);
    assert.deepEqual(await readCourseBlacklist(), new Set(['101']));
    await writeFile(url, '{}');
    assert.deepEqual(await readCourseBlacklist(), new Set());
    process.env.MIREA_COURSE_BLACKLIST = fileURLToPath(await configFile(t));
    await assert.rejects(readCourseBlacklist(), { code: 'SETUP_REQUIRED' });
});

for (const [name, content] of [
    ['missing file', undefined], ['invalid JSON', '{private-invalid-content'],
    ['array', '[]'], ['null', 'null'], ['nondecimal ID', '{"wrong":"Course"}'],
    ['missing name', '{"7":null}'], ['empty name', '{"7":" "}'],
]) {
    test(`blacklist reports SETUP_REQUIRED for ${name}`, async t => {
        const url = await configFile(t, content);
        await assert.rejects(readCourseBlacklist(url), error => {
            assert.equal(error.code, 'SETUP_REQUIRED');
            assert.equal(error.message.includes('private-invalid-content'), false);
            return true;
        });
    });
}
