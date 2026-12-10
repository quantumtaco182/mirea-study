import './test-config.mjs';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { firefox } from 'playwright-core';
import { assignment, assignments, deadlines } from './assignments.mjs';
import { course, courses, grades } from './courses.mjs';
import { origin } from './browser.mjs';
import { parseMaterialId } from './materials.mjs';

let browser;
before(async () => { browser = await firefox.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const html = (bodyId, content) => `<!doctype html><body id="${bodyId}">
<script>window.M = {cfg: {courseId: 7}};</script>${content}</body>`;
const index = html('page-mod-assign-index', `<div id="page-header"><h1>Course</h1></div>
<main><table><tbody><tr><td><a href="${origin}/mod/assign/view.php?id=11">Assignment</a></td>
<td>-</td><td>-</td><td>-</td></tr></tbody></table></main>`);

// Every request is fulfilled by local HTML fixtures. Extraction runs in
// Firefox without contacting Moodle or accessing a user's browser profile.
async function fixturePage(t, fixtures) {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.route('**/*', async route => {
        const target = new URL(route.request().url());
        const content = fixtures[target.pathname + target.search] ?? fixtures[target.pathname];
        if (content === undefined) return route.abort();
        await route.fulfill({
            status: typeof content === 'string' ? 200 : content.status,
            contentType: 'text/html; charset=utf-8',
            body: typeof content === 'string' ? content : content.html,
        });
    });
    return page;
}

test('assignment description excludes metadata and preserves the introduction', async t => {
    const cases = [
        { name: 'introduction in main', intro: '<div id="intro">Решить задачу. Файл приложен.</div>', expected: 'Решить задачу. Файл приложен.' },
        { name: 'introduction in header', headerIntro: '<div id="intro">Условие в заголовке</div>', expected: 'Условие в заголовке' },
        { name: 'no introduction', expected: null },
    ];
    for (const entry of cases) {
        await t.test(entry.name, async t => {
            const detail = html('page-mod-assign-view', `<main id="region-main">
<div class="activity-header"><h2>Assignment</h2>
<div data-region="activity-information">Выполнено: Получить оценку
<div data-region="activity-dates"><p><strong>Срок сдачи:</strong> 20 декабря 2026</p></div></div>
${entry.headerIntro ?? ''}</div>${entry.intro ?? ''}</main>`);
            const page = await fixturePage(t, { '/mod/assign/view.php': detail, '/mod/assign/index.php': index });
            const result = await assignment(page, '11');
            assert.equal(result.description, entry.expected);
            assert.deepEqual(result.dates, [{ label: 'Срок сдачи:', value: '20 декабря 2026' }]);
            assert.equal(result.due.display, '20 декабря 2026');
        });
    }
});

test('course names exclude accessibility labels but retain real type words', async t => {
    const content = html('page-course-view', `<div id="page-header"><h1>Course</h1></div><main id="region-main">
<a href="${origin}/mod/resource/view.php?id=21"><span class="instancename">План <b>лекций</b> <span class="accesshide">Файл</span></span></a>
<a href="${origin}/mod/folder/view.php?id=22"><span class="instancename">Файл и Задание <span class="sr-only">Папка</span></span></a>
<a href="${origin}/mod/assign/view.php?id=23">Настоящее Задание <span class="visually-hidden">Задание</span></a>
<a href="${origin}/mod/resource/view.php?id=24"><span class="instancename">Файл <span>Задание</span></span></a>
<a href="${origin}/pluginfile.php/123/mod_resource/content/0/notes.pdf">Notes</a>
</main>`);
    const page = await fixturePage(t, { '/course/view.php': content });
    const result = await course(page, '7');
    assert.deepEqual(result.activities.map(item => item.name), [
        'План лекций', 'Файл и Задание', 'Настоящее Задание', 'Файл Задание',
    ]);
    assert.deepEqual(result.activities.map(item => item.downloadId ?? null), [
        'resource:21', 'folder:22', null, 'resource:24',
    ]);
    assert.equal(parseMaterialId(result.activities[0].downloadId).type, 'resource');
    assert.equal(parseMaterialId(result.activities[1].downloadId).type, 'folder');
    assert.deepEqual(result.materials.map(item => item.name), ['Notes']);
    assert.equal(parseMaterialId(result.materials[0].id).url.pathname, '/pluginfile.php/123/mod_resource/content/0/notes.pdf');
});

const gradeOverview = (ids = [7]) => html('page-grade-report-overview-index', `<main>
<table id="overview-grade"><tbody>${ids.map(id => `<tr><td>
<a href="${origin}/course/user.php?mode=grade&amp;id=${id}&amp;user=99">Course ${id}</a>
</td><td>0,0</td></tr>`).join('')}</tbody></table></main>`);
const gradeRow = (name, value, range = '0–120') => `<tr>
<td class="column-range">${range}</td>
<th class="column-itemname" colspan="2"><span>ВЫЧИСЛЯЕМАЯ ОЦЕНКА</span>
<span class="gradeitemheader">${name}</span></th><td class="column-grade">${value}</td></tr>`;
const gradeReport = rows => html('page-grade-report-user-index', `<main>
<table class="user-grade"><thead><tr><th class="column-range">Диапазон</th>
<th class="column-itemname" colspan="2">Элемент оценивания</th><th class="column-grade">Оценка</th>
</tr></thead><tbody>${rows}</tbody></table></main>`);

test('grades return published BRS points, not overview totals or task sums', async t => {
    for (const entry of [
        { name: 'decimal comma', value: '18,7', points: 18.7 },
        { name: 'zero is a score', value: '0,0', points: 0 },
        { name: 'decimal point', value: '13.6', points: 13.6 },
        { name: 'grouped number', value: '1\u00a0234,5', points: 1234.5 },
        { name: 'unpublished score', value: '-', points: null },
    ]) {
        await t.test(entry.name, async t => {
            const page = await fixturePage(t, {
                '/grade/report/overview/index.php': gradeOverview(),
                '/grade/report/user/index.php?id=7': gradeReport(
                    gradeRow('Текущий контроль', '8,7') + gradeRow('Посещаемость', '10,0')
                    + gradeRow('Сумма баллов', entry.value, '0–130')
                    + gradeRow('Итоговая оценка за курс', '0,0')),
            });
            const result = await grades(page);
            assert.deepEqual(result, {
                grades: [{
                    courseId: '7', courseName: 'Course 7',
                    url: `${origin}/grade/report/user/index.php?id=7`,
                    brs: { points: entry.points },
                }],
                unavailableCourses: [],
            });
        });
    }
});

test('grades retain separate teaching and BRS courses without a fallback', async t => {
    const page = await fixturePage(t, {
        '/grade/report/overview/index.php': gradeOverview([7, 8]),
        '/grade/report/user/index.php?id=7': gradeReport(gradeRow('Итоговая оценка за курс', '40,0')),
        '/grade/report/user/index.php?id=8': gradeReport(gradeRow('Сумма баллов', '14,3')),
    });
    const result = await grades(page);
    assert.deepEqual(result.grades.map(row => [row.courseId, row.brs?.points ?? null]), [['7', null], ['8', 14.3]]);
    assert.deepEqual(result.unavailableCourses, []);
});

test('grades report inaccessible courses without losing accessible BRS points', async t => {
    const page = await fixturePage(t, {
        '/grade/report/overview/index.php': gradeOverview([7, 8]),
        '/grade/report/user/index.php?id=7': { status: 403, html: html('page-error', '<main>Unavailable</main>') },
        '/grade/report/user/index.php?id=8': gradeReport(gradeRow('Сумма баллов', '25,4')),
    });
    const result = await grades(page);
    assert.deepEqual(result.unavailableCourses, [{ id: '7', name: 'Course 7' }]);
    assert.equal(result.grades[0].brs, null);
    assert.equal(result.grades[1].brs.points, 25.4);
});

test('grades reject ambiguous or malformed BRS reports and expired sessions', async t => {
    for (const entry of [
        { name: 'duplicate totals', detail: gradeReport(gradeRow('Сумма баллов', '10') + gradeRow('Сумма баллов', '20')), code: 'PORTAL_ERROR' },
        { name: 'percentage instead of points', detail: gradeReport(gradeRow('Сумма баллов', '18,7 %')), code: 'PORTAL_ERROR' },
        { name: 'missing report table', detail: html('page-grade-report-user-index', '<main>Changed layout</main>'), code: 'PORTAL_ERROR' },
        { name: 'missing grade cell', detail: gradeReport('<tr><th class="column-itemname"><span class="gradeitemheader">Сумма баллов</span></th></tr>'), code: 'PORTAL_ERROR' },
        { name: 'session expired', detail: '<body class="notloggedin"><main>Sign in</main></body>', code: 'AUTH_REQUIRED' },
    ]) {
        await t.test(entry.name, async t => {
            const page = await fixturePage(t, {
                '/grade/report/overview/index.php': gradeOverview(),
                '/grade/report/user/index.php?id=7': entry.detail,
            });
            await assert.rejects(grades(page), { code: entry.code });
        });
    }
});

const enrollmentPage = entries => {
    const response = JSON.stringify([{ data: { courses: entries, nextoffset: entries.length } }]);
    return html('page-my-index', `<script>
M.cfg.sesskey = 'fixture';
window.fetch = async () => ({status: 200, ok: true, headers: {get: () => 'application/json'},
json: async () => (${response})});
</script>`);
};
const assignmentIndexPage = (name, rows) => html('page-mod-assign-index', `
<div id="page-header"><h1>${name}</h1></div><main><table><tbody>
${rows.map(([id, due = '-', grade = '-']) => `<tr><td>
<a href="${origin}/mod/assign/view.php?id=${id}">Task ${id}</a></td><td>${due}</td>
<td>Отправлено для оценивания</td><td>${grade}</td></tr>`).join('')}
</tbody></table></main>`);
const groupedFixtures = () => ({
    '/my/courses.php': enrollmentPage([
        { id: 7, fullname: 'Repeated course', shortname: 'Technical 7' },
        { id: 8, fullname: 'Repeated course', shortname: 'Technical 8' },
        { id: 9, fullname: 'Empty' },
        { id: 10, fullname: 'Unavailable' },
    ]),
    '/mod/assign/index.php?id=7': assignmentIndexPage('Repeated course', [[11], [12, '20 декабря 2026', '0,0']]),
    '/mod/assign/index.php?id=8': assignmentIndexPage('Repeated course', [[21]]),
    '/mod/assign/index.php?id=9': assignmentIndexPage('Empty', []),
    '/mod/assign/index.php?id=10': { status: 403, html: html('page-error', '<main>Unavailable</main>') },
});
const indexedTask = (id, due = null, grade = null) => ({
    id, name: `Task ${id}`, url: `${origin}/mod/assign/view.php?id=${id}`,
    due: due ? { display: due, timeZone: null } : null,
    submissionStatus: 'Отправлено для оценивания', grade,
});

test('courses retain names and source links without redundant metadata', async t => {
    const page = await fixturePage(t, groupedFixtures());
    assert.deepEqual(await courses(page), {
        courses: [
            { id: '7', name: 'Repeated course', url: `${origin}/course/view.php?id=7` },
            { id: '8', name: 'Repeated course', url: `${origin}/course/view.php?id=8` },
            { id: '9', name: 'Empty', url: `${origin}/course/view.php?id=9` },
            { id: '10', name: 'Unavailable', url: `${origin}/course/view.php?id=10` },
        ],
    });
});

test('assignments group by course ID and preserve task order, nulls, zero grades, and coverage gaps', async t => {
    const page = await fixturePage(t, groupedFixtures());
    assert.deepEqual(await assignments(page), {
        courses: [
            { id: '7', name: 'Repeated course', assignments: [indexedTask('11'), indexedTask('12', '20 декабря 2026', '0,0')] },
            { id: '8', name: 'Repeated course', assignments: [indexedTask('21')] },
        ],
        unavailableCourses: [{ id: '10', name: 'Unavailable' }],
    });
});

test('deadlines keep only dated tasks and nonempty course groups without losing coverage gaps', async t => {
    const page = await fixturePage(t, groupedFixtures());
    assert.deepEqual(await deadlines(page), {
        courses: [{ id: '7', name: 'Repeated course', assignments: [indexedTask('12', '20 декабря 2026', '0,0')] }],
        unavailableCourses: [{ id: '10', name: 'Unavailable' }],
    });
});

test('scoped assignments retain an explicitly requested empty course', async t => {
    const page = await fixturePage(t, groupedFixtures());
    assert.deepEqual(await assignments(page, '9'), {
        courses: [{ id: '9', name: 'Empty', assignments: [] }], unavailableCourses: [],
    });
});

test('assignment details retain course identity and index fallbacks after grouping', async t => {
    const fixtures = groupedFixtures();
    fixtures['/mod/assign/view.php?id=12'] = html('page-mod-assign-view', '<main><div class="activity-header"><h2>Task 12</h2></div></main>');
    const page = await fixturePage(t, fixtures);
    const result = await assignment(page, '12');
    assert.equal(result.courseId, '7');
    assert.equal(result.courseName, 'Repeated course');
    assert.deepEqual(result.due, { display: '20 декабря 2026', timeZone: null });
    assert.equal(result.grade, '0,0');
    assert.equal(result.submissionStatus, 'Отправлено для оценивания');
});

for (const operation of [assignments, deadlines]) {
    test(`${operation.name} return empty groups when no courses are enrolled`, async t => {
        const page = await fixturePage(t, { '/my/courses.php': enrollmentPage([]) });
        assert.deepEqual(await operation(page), { courses: [], unavailableCourses: [] });
    });
}

const excludedCourses = [
    { id: 101, fullname: 'Administrative course' },
    { id: 102, fullname: 'Optional competition' },
    { id: 103, fullname: 'Student orientation' },
    { id: 104, fullname: 'Platform introduction' },
];

test('courses exclude all blacklisted IDs even after renaming, without substring filtering', async t => {
    const page = await fixturePage(t, {
        '/my/courses.php': enrollmentPage([
            ...excludedCourses.map(entry => ({ ...entry, fullname: 'Renamed administrative course' })),
            { id: 7, fullname: 'Optional competition programming' },
        ]),
    });
    assert.deepEqual(await courses(page), {
        courses: [{ id: '7', name: 'Optional competition programming', url: `${origin}/course/view.php?id=7` }],
    });
});

for (const operation of [assignments, deadlines]) {
    test(`${operation.name} omit blacklisted courses and their coverage gaps`, async t => {
        const page = await fixturePage(t, {
            '/my/courses.php': enrollmentPage([...excludedCourses, { id: 7, fullname: 'Academic course' }]),
            '/mod/assign/index.php?id=7': assignmentIndexPage('Academic course', [[11, '20 декабря 2026']]),
        });
        assert.deepEqual(await operation(page), {
            courses: [{ id: '7', name: 'Academic course', assignments: [indexedTask('11', '20 декабря 2026')] }],
            unavailableCourses: [],
        });
    });
}

test('grades omit blacklisted courses without requesting their reports', async t => {
    const page = await fixturePage(t, {
        '/grade/report/overview/index.php': gradeOverview([...excludedCourses.map(entry => entry.id), 7]),
        '/grade/report/user/index.php?id=7': gradeReport(gradeRow('Сумма баллов', '18,7')),
    });
    assert.deepEqual(await grades(page), {
        grades: [{
            courseId: '7', courseName: 'Course 7',
            url: `${origin}/grade/report/user/index.php?id=7`, brs: { points: 18.7 },
        }],
        unavailableCourses: [],
    });
});

test('explicit course and scoped assignment requests cannot return excluded course data', async t => {
    const page = await fixturePage(t, {});
    for (const entry of excludedCourses) {
        await t.test(String(entry.id), async () => {
            await assert.rejects(course(page, String(entry.id)), { code: 'NOT_AVAILABLE' });
            await assert.rejects(assignments(page, String(entry.id)), { code: 'NOT_AVAILABLE' });
        });
    }
});

test('assignment details from an excluded course cannot leak into output', async t => {
    const page = await fixturePage(t, {
        '/mod/assign/view.php?id=11': html('page-mod-assign-view', `<script>M.cfg.courseId = 101;</script>
<main><div class="activity-header"><h2>Administrative assignment</h2></div></main>`),
    });
    await assert.rejects(assignment(page, '11'), { code: 'NOT_AVAILABLE' });
});
