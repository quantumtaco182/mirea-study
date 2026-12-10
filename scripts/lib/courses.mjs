import { idPattern, MireaError, openPage, origin } from './browser.mjs';
import { attachment } from './materials.mjs';
import { withStage } from './diagnostics.mjs';
import { assertCourseAllowed, readCourseBlacklist } from './course-blacklist.mjs';

export const courseUrl = id => `${origin}/course/view.php?id=${id}`;

export async function courses(page) {
    const excluded = await readCourseBlacklist();
    await withStage('courses.navigation', () => openPage(page, `${origin}/my/courses.php`, 'page-my-index'));
    const method = 'core_course_get_enrolled_courses_by_timeline_classification';
    const result = [];
    let offset = 0;
    const limit = 100;
    await withStage('courses.configuration', () =>
        page.waitForFunction(() => typeof window.M?.cfg?.sesskey === 'string'));
    while (true) {
        const reply = await withStage('courses.fetch', () => page.evaluate(async ({ method, offset, limit }) => {
            const url = new URL('/lib/ajax/service.php', location.origin);
            url.searchParams.set('sesskey', M.cfg.sesskey);
            url.searchParams.set('info', method);
            const response = await fetch(url, {
                method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify([{ index: 0, methodname: method, args: {
                    classification: 'allincludinghidden', offset, limit, sort: 'fullname',
                } }]),
            });
            if ([401, 403].includes(response.status) || response.type === 'opaqueredirect') return { auth: true };
            if (!response.ok || !response.headers.get('content-type')?.includes('json')) return null;
            const [entry] = await response.json();
            if (['invalidsesskey', 'requireloginerror'].includes(entry?.exception?.errorcode)) return { auth: true };
            if (entry?.error || !Array.isArray(entry?.data?.courses)) return null;
            return { rows: entry.data.courses.map(({ id, fullname }) => ({ id, fullname })), next: entry.data.nextoffset };
        }, { method, offset, limit }));
        if (reply?.auth) throw new MireaError('AUTH_REQUIRED', 'Moodle refused the session. Run login, then retry.');
        if (!reply) throw new MireaError('PORTAL_ERROR', 'Moodle did not return the enrolled course list.');
        for (const row of reply.rows) {
            const id = String(row.id);
            if (!idPattern.test(id) || typeof row.fullname !== 'string') {
                throw new MireaError('PORTAL_ERROR', 'Moodle returned an invalid course record.');
            }
            if (excluded.has(id)) continue;
            result.push({ id, name: row.fullname, url: courseUrl(id) });
        }
        if (reply.rows.length < limit) break;
        if (!Number.isSafeInteger(reply.next) || reply.next <= offset) {
            throw new MireaError('PORTAL_ERROR', 'Moodle did not return a valid course pagination offset.');
        }
        offset = reply.next;
    }
    return { courses: result };
}

async function coursePage(page, url) {
    await openPage(page, url);
    return page.evaluate(() => {
        const main = document.querySelector('#region-main, main');
        const label = link => {
            const root = link.querySelector('.instancename') ?? link;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
                acceptNode: node => node.parentElement.closest('.accesshide, .sr-only, .visually-hidden, [hidden], script, style')
                    ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
            });
            let value = '';
            while (walker.nextNode()) value += walker.currentNode.textContent;
            return value.replace(/\s+/g, ' ').trim();
        };
        return {
            title: document.querySelector('#page-header h1, .page-header-headings h1')?.innerText.trim() ?? null,
            courseId: String(window.M?.cfg?.courseId ?? ''),
            hasMain: !!main,
            links: [...(main?.querySelectorAll('a[href]') ?? [])].map(a => ({
                url: a.href, label: label(a),
            })),
        };
    });
}

export async function course(page, id) {
    await assertCourseAllowed(id);
    const url = courseUrl(id);
    const source = await coursePage(page, url);
    if (!source.hasMain || source.courseId !== id || !source.title) {
        throw new MireaError('NOT_AVAILABLE', 'The requested course could not be verified.');
    }
    const activity = new Map();
    const materials = new Map();
    const seen = new Set();
    const sections = [];
    let part = source;
    for (let index = 0; ; index++) {
        for (const link of part.links) {
            const target = URL.parse(link.url);
            if (target?.origin !== origin || target.username || target.password) continue;
            const moduleId = target.searchParams.get('id');
            const type = /^\/mod\/(\w+)\/view\.php$/.exec(target.pathname)?.[1];
            if (type && idPattern.test(moduleId ?? '') && !target.searchParams.has('action') && link.label) {
                const canonical = `${origin}${target.pathname}?id=${moduleId}`;
                const item = { id: moduleId, name: link.label, type, url: canonical };
                if (type === 'resource' || type === 'folder') item.downloadId = `${type}:${moduleId}`;
                activity.set(moduleId, item);
            } else if (target.pathname === '/course/section.php' && idPattern.test(moduleId ?? '') && !seen.has(moduleId)) {
                seen.add(moduleId);
                sections.push(`${origin}/course/section.php?id=${moduleId}`);
            } else {
                const file = attachment(link.url, link.label);
                if (file) materials.set(file.id, file);
            }
        }
        if (index === sections.length) break;
        part = await coursePage(page, sections[index]);
        if (part.courseId !== id || !part.hasMain) {
            throw new MireaError('PORTAL_ERROR', 'Moodle returned a section outside the requested course.');
        }
    }
    return { id, name: source.title, url, activities: [...activity.values()], materials: [...materials.values()] };
}

async function courseBrs(page, courseId) {
    const url = `${origin}/grade/report/user/index.php?id=${courseId}`;
    await openPage(page, url, 'page-grade-report-user-index');
    const report = await page.evaluate(() => {
        const table = document.querySelector('table.user-grade');
        const text = cell => {
            const value = cell?.innerText.trim();
            return value && !/^[-–—]$/.test(value) ? value : null;
        };
        const rows = [...(table?.querySelectorAll('tr') ?? [])].filter(row =>
            row.querySelector('.column-itemname .gradeitemheader')?.textContent.trim()
                .replace(/\s+/g, ' ').toLowerCase() === 'сумма баллов');
        return {
            valid: !!table?.querySelector('th.column-grade') && !!table.querySelector('th.column-itemname'),
            totals: rows.map(row => ({
                hasGrade: !!row.querySelector('.column-grade'),
                display: text(row.querySelector('.column-grade')),
            })),
        };
    });
    if (!report.valid || report.totals.length > 1 || report.totals.some(row => !row.hasGrade)) {
        throw new MireaError('PORTAL_ERROR', 'Moodle did not show an unambiguous BRS grade report.');
    }
    if (!report.totals.length) return null;
    const { display } = report.totals[0];
    let points = null;
    if (display !== null) {
        const numeric = display.replace(/\s+/g, '').replace(',', '.');
        if (!/^-?\d+(?:\.\d+)?$/.test(numeric) || !Number.isFinite(Number(numeric))) {
            throw new MireaError('PORTAL_ERROR', 'Moodle did not publish BRS points as a number.');
        }
        points = Number(numeric);
    }
    return { points };
}

export async function grades(page) {
    const excluded = await readCourseBlacklist();
    const url = `${origin}/grade/report/overview/index.php`;
    await withStage('grades.overview', () => openPage(page, url, 'page-grade-report-overview-index'));
    const report = await page.evaluate(expectedOrigin => ({
        valid: !!document.querySelector('#overview-grade'),
        rows: [...document.querySelectorAll('#overview-grade tbody tr')].flatMap(row => {
            const link = row.cells[0]?.querySelector('a[href]');
            if (!link || !row.cells[1]) return [];
            const target = new URL(link.href);
            return [{
                courseId: target.searchParams.get('id'), courseName: link.innerText.trim(),
                sameSite: target.origin === expectedOrigin,
            }];
        }),
    }), origin);
    if (!report.valid || report.rows.some(row => !row.sameSite || !idPattern.test(row.courseId ?? '') || !row.courseName)) {
        throw new MireaError('PORTAL_ERROR', 'Moodle did not show a valid grade overview.');
    }
    const result = { grades: [], unavailableCourses: [] };
    for (const { courseId, courseName } of report.rows) {
        if (excluded.has(courseId)) continue;
        const entry = {
            courseId, courseName,
            url: `${origin}/grade/report/user/index.php?id=${courseId}`, brs: null,
        };
        try {
            entry.brs = await withStage('grades.report', () => courseBrs(page, courseId));
        } catch (error) {
            if (error.code !== 'NOT_AVAILABLE') throw error;
            result.unavailableCourses.push({ id: courseId, name: courseName });
        }
        result.grades.push(entry);
    }
    return result;
}
