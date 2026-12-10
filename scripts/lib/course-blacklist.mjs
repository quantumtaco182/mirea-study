import { readFile } from 'node:fs/promises';
import { idPattern, MireaError } from './browser.mjs';

export async function readCourseBlacklist(url = process.env.MIREA_COURSE_BLACKLIST || new URL('../../course-blacklist.json', import.meta.url)) {
    let entries;
    try {
        entries = JSON.parse(await readFile(url, 'utf8'));
    } catch {
        throw new MireaError('SETUP_REQUIRED', 'Could not read course-blacklist.json. Restore a valid JSON object mapping course IDs to names.');
    }
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)
        || Object.entries(entries).some(([id, name]) => !idPattern.test(id) || typeof name !== 'string' || !name.trim())) {
        throw new MireaError('SETUP_REQUIRED', 'course-blacklist.json must map decimal course IDs to nonempty course names.');
    }
    return new Set(Object.keys(entries));
}

export async function assertCourseAllowed(id) {
    if ((await readCourseBlacklist()).has(id)) {
        throw new MireaError('NOT_AVAILABLE', 'This course is excluded by course-blacklist.json.');
    }
}
