import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, resolve } from 'node:path';
import { idPattern, MireaError, openPage, origin } from './browser.mjs';
import { assertCourseAllowed } from './course-blacklist.mjs';

export async function upload(page, id, paths, { dryRun = false } = {}) {
    if (!idPattern.test(id) || !paths.length) {
        throw new MireaError('INVALID_ARGUMENT', 'Upload requires an assignment module ID and local files.');
    }
    const files = [];
    const names = new Set();
    for (const value of paths) {
        const path = resolve(value);
        const filename = basename(path);
        if (names.has(filename)) throw new MireaError('FILE_EXISTS', 'Upload filenames must be distinct. Nothing was uploaded.');
        names.add(filename);
        let info;
        try {
            info = await stat(path);
            await access(path, constants.R_OK);
        } catch {
            throw new MireaError('INVALID_ARGUMENT', 'An upload file does not exist or is not readable.');
        }
        if (!info.isFile() || !info.size) {
            throw new MireaError('INVALID_ARGUMENT', 'Upload paths must be nonempty regular files.');
        }
        files.push({ filename, path, bytes: info.size });
    }

    const url = `${origin}/mod/assign/view.php?id=${id}`;
    await openPage(page, url, 'page-mod-assign-view');
    const courseId = await page.evaluate(() => String(window.M?.cfg?.courseId ?? ''));
    if (!idPattern.test(courseId)) throw new MireaError('PORTAL_ERROR', 'Moodle did not identify the assignment course.');
    await assertCourseAllowed(courseId);
    await openPage(page, `${url}&action=editsubmission`, 'page-mod-assign-editsubmission');
    const manager = page.locator('#fitem_id_files_filemanager .filemanager');
    const save = page.locator('form input[name="submitbutton"], form button[name="submitbutton"]');
    if (await manager.count() !== 1 || await save.count() !== 1) {
        throw new MireaError('NOT_AVAILABLE', 'Moodle did not expose an editable file submission.');
    }
    await page.locator('#fitem_id_files_filemanager .filemanager.fm-loaded').waitFor({ state: 'visible' });
    const existing = await manager.locator('.fp-filename').allTextContents();
    if (files.some(file => existing.some(name => name.trim() === file.filename))) {
        throw new MireaError('FILE_EXISTS', 'A submission file has the same name. Nothing was uploaded or overwritten.');
    }
    if (await manager.locator('.fp-btn-add a').isVisible() === false
        || await manager.evaluate(element => element.classList.contains('fm-maxfiles'))) {
        throw new MireaError('NOT_AVAILABLE', 'Moodle does not allow more files in this submission.');
    }
    if (dryRun) return { id, url, dryRun: true, files, submissionStatus: null };

    // Only operate on Moodle's own controls. Never overwrite, delete, accept a
    // submission statement, or click the separate final-submit action.
    try {
        for (const file of files) {
            if (await manager.evaluate(element => element.classList.contains('fm-maxfiles'))) {
                throw new MireaError('UPLOAD_FAILED', 'The submission file limit was reached before all files were uploaded.');
            }
            await manager.locator('.fp-btn-add a').click();
            const picker = page.locator('.file-picker:visible');
            await picker.locator('.fp-repo').filter({ has: page.locator('.fp-repo-icon[src*="repository_upload"]') }).click();
            await picker.locator('input[type="file"][name="repo_upload_file"]').setInputFiles(file.path);
            await picker.locator('.fp-upload-btn').click();
            await picker.waitFor({ state: 'hidden' });
            await manager.locator('.fp-filename').filter({ hasText: file.filename }).first().waitFor({ state: 'visible' });
        }
        await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
            save.click(),
        ]);
        // Reload the public view: draft-manager entries alone do not prove save.
        await openPage(page, url, 'page-mod-assign-view');
        const saved = await page.locator('.submissionstatustable a[href*="/assignsubmission_file/submission_files/"]').evaluateAll(links =>
            links.map(link => {
                try { return decodeURIComponent(new URL(link.href).pathname.split('/').at(-1)); }
                catch { return null; }
            }));
        if ([...existing.map(name => name.trim()), ...names].some(name => !saved.includes(name))) {
            throw new MireaError('UPLOAD_FAILED', 'Moodle did not confirm every new and existing submission file after saving.');
        }
        const submissionStatus = await page.evaluate(() => document.querySelector('.submissionstatustable .submissionstatussubmitted, .submissionstatustable .submissionstatusdraft, .submissionstatustable .submissionstatusnew, .submissionstatustable .submissionstatusreopened, .submissionstatustable .submissionstatus')?.textContent?.trim() || null);
        return { id, url, dryRun: false, files, submissionStatus: submissionStatus?.trim() || null };
    } catch (error) {
        if (error instanceof MireaError) throw error;
        throw new MireaError('UPLOAD_FAILED', 'Upload/save could not be confirmed. Draft or saved files may remain; inspect the assignment before retrying.');
    }
}
