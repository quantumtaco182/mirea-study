import './test-config.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { firefox } from 'playwright-core';
import { origin } from './browser.mjs';
import { operation } from './commands.mjs';
import { upload } from './uploads.mjs';

let browser;
before(async () => { browser = await firefox.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
async function fixture(t, options = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'mirea-upload-'));
    const paths = ['Отчёт 1.txt', 'second.txt'].map(name => join(directory, name));
    for (const [i, path] of paths.entries()) await writeFile(path, `coursework ${i}`);
    const page = await browser.newPage();
    page.setDefaultTimeout(options.rejectUpload ? 700 : 3000);
    page.setDefaultNavigationTimeout(5000);
    t.after(async () => { await page.close(); await rm(directory, { recursive: true, force: true }); });
    const state = { draft: options.existing ?? ['old.txt'], saved: options.existing ?? ['old.txt'], uploaded: [], saves: 0, edits: 0, finalSubmits: 0 };
    const view = () => `<main class="submissionstatustable"><span class="submissionstatusdraft">Черновик</span>
${state.saved.map(name => `<a href="${origin}/pluginfile.php/7/assignsubmission_file/submission_files/4/${encodeURIComponent(name)}">${escape(name)}</a>`).join('')}
<form action="/final"><button>Submit assignment</button></form></main>`;
    const editor = () => `<main><form method="post" action="/mod/assign/view.php?id=11&amp;action=savesubmission">
<div id="fitem_id_files_filemanager"><div class="filemanager fm-loaded ${options.full ? 'fm-maxfiles' : ''}">
<div id="files">${state.draft.map(name => `<span class="fp-filename">${escape(name)}</span>`).join('')}</div>
<div class="fp-btn-add"><a href="#">Add</a></div></div></div>
<textarea name="onlinetext">Existing online text</textarea>
<input type="checkbox" name="statement">Authorship statement
<button name="submitbutton">Save changes</button></form>
<div class="file-picker" style="display:none"><div class="fp-repo"><img class="fp-repo-icon" src="/repository_upload/icon"><a href="#">Загрузить файл</a></div>
<div id="uploadform" hidden><input type="file" name="repo_upload_file"><button class="fp-upload-btn">Upload this file</button></div></div>
<script>
const picker = document.querySelector('.file-picker');
document.querySelector('.fp-btn-add a').onclick = event => { event.preventDefault(); picker.style.display = 'block'; };
document.querySelector('.fp-repo').onclick = event => { event.preventDefault(); document.querySelector('#uploadform').hidden = false; };
document.querySelector('.fp-upload-btn').onclick = async () => {
    const file = document.querySelector('input[type=file]').files[0];
    const response = await fetch('/fixture-upload', {method:'POST', body:JSON.stringify({name:file.name, content:await file.text()})});
    if (!response.ok) return;
    const label = document.createElement('span'); label.className = 'fp-filename'; label.textContent = file.name;
    document.querySelector('#files').append(label); picker.style.display = 'none';
};
</script></main>`;
    // All traffic, including form posts, is handled locally. No portal/profile access.
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === '/fixture-upload') {
            const file = JSON.parse(request.postData());
            state.uploaded.push(file);
            if (!options.rejectUpload) state.draft = [...state.draft, file.name];
            return route.fulfill({ status: options.rejectUpload ? 400 : 200, body: '{}' });
        }
        if (url.pathname === '/final') { state.finalSubmits++; return route.abort(); }
        if (url.pathname !== '/mod/assign/view.php') return route.abort();
        if (options.auth) return route.fulfill({ contentType: 'text/html', body: '<body class="notloggedin">Sign in</body>' });
        const action = url.searchParams.get('action');
        if (action === 'savesubmission') {
            state.saves++;
            const form = new URLSearchParams(request.postData());
            assert.equal(form.get('onlinetext'), 'Existing online text');
            assert.equal(form.has('statement'), false);
            if (!options.loseSaved) state.saved = [...state.draft];
            return route.fulfill({ status: 303, headers: { location: `${origin}/mod/assign/view.php?id=11` }, body: '' });
        }
        if (action === 'editsubmission') state.edits++;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><body id="page-mod-assign-${action === 'editsubmission' ? 'editsubmission' : 'view'}">
<script>window.M={cfg:{courseId:${options.courseId ?? 7}}};</script>
${action === 'editsubmission' ? (options.uneditable ? '<main>Locked</main>' : editor()) : view()}</body>` });
    });
    return { directory, paths, page, state };
}

test('upload appends multiple files with spaces/Unicode, preserves existing work, and verifies persisted links', async t => {
    const { page, paths, state } = await fixture(t);
    const result = await operation('upload', ['11', ...paths])(page);
    assert.deepEqual(state.uploaded, [{ name: 'Отчёт 1.txt', content: 'coursework 0' }, { name: 'second.txt', content: 'coursework 1' }]);
    assert.deepEqual(state.saved, ['old.txt', 'Отчёт 1.txt', 'second.txt']);
    assert.equal(state.saves, 1);
    assert.equal(state.finalSubmits, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
        id: '11', url: `${origin}/mod/assign/view.php?id=11`, dryRun: false,
        files: paths.map((path, i) => ({ filename: ['Отчёт 1.txt', 'second.txt'][i], path, bytes: 12 })),
        submissionStatus: 'Черновик',
    });
});

test('dry-run checks the editor without uploading or saving', async t => {
    const { page, paths, state } = await fixture(t);
    const result = await operation('upload', ['--dry-run', '11', ...paths])(page);
    assert.equal(result.dryRun, true);
    assert.deepEqual(state.saved, ['old.txt']);
    assert.deepEqual(state.uploaded, []);
    assert.equal(state.saves, 0);
});

for (const options of [
    { name: 'existing filename', existing: ['second.txt'], code: 'FILE_EXISTS' },
    { name: 'excluded course', courseId: 101, code: 'NOT_AVAILABLE' },
    { name: 'expired session', auth: true, code: 'AUTH_REQUIRED' },
    { name: 'locked or text-only submission', uneditable: true, code: 'NOT_AVAILABLE' },
    { name: 'file count limit', full: true, code: 'NOT_AVAILABLE' },
]) {
    test(`upload refuses ${options.name} without mutation`, async t => {
        const { page, paths, state } = await fixture(t, options);
        await assert.rejects(upload(page, '11', paths), { code: options.code });
        assert.deepEqual(state.uploaded, []);
        assert.equal(state.saves, 0);
        if (options.courseId) assert.equal(state.edits, 0);
    });
}

for (const options of [{ name: 'server rejects the upload', rejectUpload: true }, { name: 'save does not persist attachments', loseSaved: true }]) {
    test(`upload cannot report success when ${options.name}`, async t => {
        const { page, paths, state } = await fixture(t, options);
        await assert.rejects(upload(page, '11', paths.slice(0, 1)), { code: 'UPLOAD_FAILED' });
        assert.equal(state.finalSubmits, 0);
        assert.equal(state.uploaded.length, 1);
        assert.equal(state.saves, options.rejectUpload ? 0 : 1);
    });
}

test('all local files are checked before opening Moodle, including duplicate basenames', async t => {
    const { directory, page, paths, state } = await fixture(t);
    const empty = join(directory, 'empty');
    await writeFile(empty, '');
    const nested = join(directory, 'nested');
    await mkdir(nested);
    const duplicate = join(nested, 'second.txt');
    await writeFile(duplicate, 'different');
    for (const [files, code] of [
        [[paths[0], join(directory, 'missing')], 'INVALID_ARGUMENT'],
        [[directory], 'INVALID_ARGUMENT'], [[empty], 'INVALID_ARGUMENT'],
        [[paths[1], duplicate], 'FILE_EXISTS'],
    ]) await assert.rejects(upload(page, '11', files), { code });
    assert.equal(page.url(), 'about:blank');
    assert.equal(state.edits, 0);
});

test('upload command rejects missing files, bad IDs and misplaced options', () => {
    for (const args of [[], ['11'], ['0', 'file'], ['--dry-run', '11'], ['11', '--dry-run', 'file']]) {
        assert.throws(() => operation('upload', args), { code: 'INVALID_ARGUMENT' });
    }
});
