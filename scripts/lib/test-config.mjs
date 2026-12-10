import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

// Each test file runs in its own process; never consult the user's exclusions.
const directory = await mkdtemp(join(tmpdir(), 'mirea-test-config-'));
const previous = process.env.MIREA_COURSE_BLACKLIST;
const path = join(directory, 'course-blacklist.json');
after(async () => {
    if (previous === undefined) delete process.env.MIREA_COURSE_BLACKLIST;
    else process.env.MIREA_COURSE_BLACKLIST = previous;
    await rm(directory, { recursive: true, force: true });
});
await writeFile(path, JSON.stringify({
    101: 'Administrative course',
    102: 'Optional competition',
    103: 'Student orientation',
    104: 'Platform introduction',
}));
process.env.MIREA_COURSE_BLACKLIST = path;
