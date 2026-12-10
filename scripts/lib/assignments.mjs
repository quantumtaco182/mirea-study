import { idPattern, MireaError, openPage, origin } from './browser.mjs';
import { courses } from './courses.mjs';
import { attachment } from './materials.mjs';
import { assertCourseAllowed } from './course-blacklist.mjs';

const assignmentUrl = id => `${origin}/mod/assign/view.php?id=${id}`;
const indexUrl = id => `${origin}/mod/assign/index.php?id=${id}`;

async function assignmentIndex(page, courseId) {
    await openPage(page, indexUrl(courseId), 'page-mod-assign-index');
    const result = await page.evaluate(() => {
        const text = cell => {
            const value = cell?.innerText.trim();
            return value && !/^[-–—]$/.test(value) ? value : null;
        };
        const entries = [...document.querySelectorAll('#region-main table tbody tr, main table tbody tr')].flatMap(row => {
            const link = [...row.querySelectorAll('a[href]')].find(a => {
                const target = new URL(a.href);
                return target.origin === location.origin && target.pathname === '/mod/assign/view.php'
                    && !target.searchParams.has('action') && target.searchParams.has('id');
            });
            if (!link) return [];
            const index = link.closest('td, th')?.cellIndex;
            if (index == null || row.cells.length < index + 4) return [];
            return [{
                id: new URL(link.href).searchParams.get('id'), name: link.innerText.trim(),
                dueDisplay: text(row.cells[index + 1]), submissionStatus: text(row.cells[index + 2]), grade: text(row.cells[index + 3]),
            }];
        });
        return {
            courseName: document.querySelector('#page-header h1, .page-header-headings h1')?.innerText.trim() ?? null,
            timeZone: window.M?.cfg?.usertimezone || null,
            entries,
        };
    });
    return {
        id: courseId, name: result.courseName,
        assignments: result.entries.filter(row => idPattern.test(row.id) && row.name).map(row => ({
            id: row.id, name: row.name, url: assignmentUrl(row.id),
            due: row.dueDisplay ? { display: row.dueDisplay, timeZone: result.timeZone } : null,
            submissionStatus: row.submissionStatus, grade: row.grade,
        })),
    };
}

export async function assignments(page, courseId) {
    if (courseId) {
        await assertCourseAllowed(courseId);
        return { courses: [await assignmentIndex(page, courseId)], unavailableCourses: [] };
    }
    const result = { courses: [], unavailableCourses: [] };
    const enrollment = await courses(page);
    for (const course of enrollment.courses) {
        try {
            const group = await assignmentIndex(page, course.id);
            if (group.assignments.length) {
                group.name ??= course.name;
                result.courses.push(group);
            }
        } catch (error) {
            if (error.code !== 'NOT_AVAILABLE') throw error;
            result.unavailableCourses.push({ id: course.id, name: course.name });
        }
    }
    return result;
}

export async function deadlines(page) {
    const result = await assignments(page);
    for (const course of result.courses) {
        course.assignments = course.assignments.filter(item => item.due);
    }
    result.courses = result.courses.filter(course => course.assignments.length);
    return result;
}

export async function assignment(page, id) {
    const url = assignmentUrl(id);
    await openPage(page, url, 'page-mod-assign-view');
    const detail = await page.evaluate(() => {
        const text = element => element?.innerText.trim() || null;
        const main = document.querySelector('#region-main, main');
        const header = document.querySelector('[data-region="activity-header"], .activity-header');
        const description = header?.querySelector('#intro') ?? main?.querySelector('#intro');
        const descriptionText = text(description);
        const dueLabels = /^(?:due(?: date)?|срок сдачи|срок выполнения|закрытие|закрыто):?$/i;
        const extensionLabels = /^(?:extension due date|продл[её]нный срок(?: сдачи)?):?$/i;
        const fields = (root, selector) => [...(root?.querySelectorAll(selector) ?? [])].flatMap(row => {
            const label = text(row.cells[0]);
            const value = text(row.cells[1]);
            return label && value ? [{ label, value }] : [];
        });
        const submission = main?.querySelector('.submissionstatustable');
        const submissionFields = fields(submission, 'tr');
        const feedbackFields = fields(main, '.feedbacktable tr');
        const dates = [...(header?.querySelectorAll('[data-region="activity-dates"] strong') ?? [])].flatMap(label => {
            const name = text(label);
            const value = text(label.parentElement)?.slice(name?.length ?? 0).trim();
            return name && value ? [{ label: name, value }] : [];
        });
        const title = text(header?.querySelector('h1, h2')) ?? text(document.querySelector('#page-header h1, .page-header-headings h1'));
        const links = [...document.querySelectorAll('a[href*="/pluginfile.php/"]')].map(a => ({ url: a.href, label: text(a) }));
        return {
            title, description: descriptionText, courseId: String(window.M?.cfg?.courseId ?? ''),
            timeZone: window.M?.cfg?.usertimezone || null,
            due: submissionFields.find(row => extensionLabels.test(row.label))?.value
                ?? dates.find(row => dueLabels.test(row.label))?.value
                ?? submissionFields.find(row => dueLabels.test(row.label))?.value ?? null,
            dates,
            submissionStatus: text(submission?.querySelector('.submissionstatussubmitted, .submissionstatusdraft, .submissionstatusnew, .submissionstatusreopened, .submissionstatus'))
                ?? submissionFields.find(row => /^(?:submission status|статус ответа|состояние ответа)$/i.test(row.label))?.value ?? null,
            gradingStatus: text(submission?.querySelector('.submissiongraded, .submissionnotgraded, .gradingstatus'))
                ?? submissionFields.find(row => /^(?:grading status|статус оценивания|состояние оценивания)$/i.test(row.label))?.value ?? null,
            submissionFields, feedbackFields, links,
        };
    });
    if (!idPattern.test(detail.courseId)) throw new MireaError('PORTAL_ERROR', 'Moodle did not identify the assignment course.');
    await assertCourseAllowed(detail.courseId);
    const files = new Map();
    for (const link of detail.links) {
        if (!/\/pluginfile\.php\/\d+\/mod_assign\/(?:introattachment|intro)\//.test(link.url)) continue;
        const file = attachment(link.url, link.label);
        if (file) files.set(file.id, file);
    }
    const courseIndex = await assignmentIndex(page, detail.courseId);
    const summary = courseIndex.assignments.find(row => row.id === id);
    const name = summary?.name ?? detail.title;
    if (!name) throw new MireaError('PORTAL_ERROR', 'Moodle did not identify the assignment name.');
    return {
        id, name, url, courseId: detail.courseId, courseName: courseIndex.name,
        description: detail.description, due: detail.due ? { display: detail.due, timeZone: detail.timeZone } : summary?.due ?? null,
        dates: detail.dates, submissionStatus: detail.submissionStatus ?? summary?.submissionStatus ?? null,
        gradingStatus: detail.gradingStatus, grade: summary?.grade ?? null,
        submissionFields: detail.submissionFields, feedbackFields: detail.feedbackFields, materials: [...files.values()],
    };
}
