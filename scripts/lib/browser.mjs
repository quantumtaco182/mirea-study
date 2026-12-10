import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const origin = 'https://online-edu.mirea.ru';
export const ssoOrigin = 'https://sso.mirea.ru';
export const dashboard = `${origin}/my/`;
export const idPattern = /^[1-9]\d*$/;

export class MireaError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

export function isMoodleUrl(url) {
    return url.origin === origin && !url.username && !url.password;
}

export function isSignIn(url) {
    return url.origin === ssoOrigin || (isMoodleUrl(url) && /^\/(?:login|auth)(?:\/|$)/.test(url.pathname));
}

export async function openPage(page, url, bodyId) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
    const current = new URL(page.url());
    if (isSignIn(current) || await page.locator('body.notloggedin, body.userguest').count()) {
        throw new MireaError('AUTH_REQUIRED', 'The Moodle session has expired. Run login, then retry.');
    }
    if (!isMoodleUrl(current) || response?.status() === 404 || response?.status() === 403
        || await page.locator('#region-main .errormessage, #region-main [data-rel="fatalerror"]').count()) {
        throw new MireaError('NOT_AVAILABLE', 'Moodle did not make the requested page available.');
    }
    if ((response && !response.ok()) || (bodyId && !(await page.locator(`body#${bodyId}`).count()))) {
        throw new MireaError('PORTAL_ERROR', 'Moodle did not return the expected page.');
    }
}

async function persistMoodleSession(context) {
    const host = new URL(origin).hostname;
    const session = (await context.cookies(origin)).find(cookie =>
        cookie.name === 'MoodleSession' && cookie.domain === host && cookie.path === '/'
        && cookie.secure && cookie.expires === -1 && cookie.value);
    if (!session) return;

    // Firefox discards session-only cookies on normal shutdown. Keep this one
    // in its existing profile; Moodle still enforces server-side expiration.
    await context.addCookies([{ ...session, expires: Math.floor(Date.now() / 1000) + 86_400 }]);
}

export async function withBrowser(work, { handleSignals = true } = {}) {
    // Playwright debug channels may log the parameters of locator.fill().
    for (const name of ['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']) delete process.env[name];
    const { firefox } = await import('playwright-core');
    try {
        await access(firefox.executablePath());
    } catch {
        throw new MireaError('SETUP_REQUIRED', 'Install Firefox with npx playwright-core install firefox in the skill directory.');
    }
    const profile = process.env.MIREA_PROFILE || join(homedir(), '.local/share/mirea-study/browser');
    let context;
    try {
        context = await firefox.launchPersistentContext(profile, {
            headless: true,
            handleSIGINT: handleSignals, handleSIGTERM: handleSignals, handleSIGHUP: handleSignals,
        });
    } catch {
        throw new MireaError('BROWSER_UNAVAILABLE', 'Could not open the headless browser. Close concurrent MIREA sessions and retry.');
    }
    try {
        context.setDefaultTimeout(10_000);
        context.setDefaultNavigationTimeout(45_000);
        const result = await work(context.pages()[0] ?? await context.newPage());
        await persistMoodleSession(context);
        return result;
    } finally {
        await context.close();
    }
}
