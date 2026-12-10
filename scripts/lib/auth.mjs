import { dashboard, isMoodleUrl, isSignIn, MireaError, ssoOrigin } from './browser.mjs';
import { getCredentials } from './credentials.mjs';
import { requestOTP } from './two-factor.mjs';

const realm = '/realms/mirea';
const requiredActionPath = `${realm}/login-actions/required-action`;
const messengerSkip = 'input[type="submit"][name="skip"][value="Пропустить"]';
const passwordField = 'input#password[name="password"][type="password"]';
const otpField = 'input#otp[name="otp"]';
const emailCodeField = 'input#emailCode[name="emailCode"]';
const loginLink = 'a[href^="/auth/oidc/"], a[href^="https://online-edu.mirea.ru/auth/oidc/"]';

async function signedIn(page) {
    const url = new URL(page.url());
    return isMoodleUrl(url) && url.pathname === '/my/'
        && await page.locator('body#page-my-index:not(.notloggedin):not(.userguest)').count() === 1;
}

export async function status(page) {
    const response = await page.goto(dashboard, { waitUntil: 'domcontentloaded' });
    if (await signedIn(page)) return { authenticated: true };
    if (isSignIn(new URL(page.url())) || await page.locator('body.notloggedin, body.userguest').count()) {
        throw new MireaError('AUTH_REQUIRED', 'No authenticated Moodle session. Run login.');
    }
    throw new MireaError('PORTAL_ERROR', `Could not verify the Moodle dashboard (HTTP ${response?.status() ?? 'unknown'}).`);
}

async function nextStep(page, beforeSubmit = null) {
    try {
        const step = await page.waitForFunction(({ origin, ssoOrigin, realm, requiredActionPath, passwordField, otpField, emailCodeField, beforeSubmit }) => {
            if (location.origin === origin && location.pathname === '/my/'
                && document.body?.matches('#page-my-index:not(.notloggedin):not(.userguest)')) return 'done';
            if (location.origin !== ssoOrigin || !location.pathname.startsWith(`${realm}/`)
                || location.href === beforeSubmit || document.readyState === 'loading') return null;
            const visible = selector => [...document.querySelectorAll(selector)]
                .some(element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
            if (visible(emailCodeField)) return 'email-code';
            if (visible(otpField)) return 'otp';
            if (location.pathname === requiredActionPath) return 'required-action';
            if (!beforeSubmit && visible(passwordField)) return 'password';
            if (beforeSubmit && visible(passwordField)
                && (location.pathname.includes('/login-actions/') || visible('[aria-invalid="true"]'))) return 'rejected';
            if (visible('#kc-select-credential-form, #kc-totp-settings-form, #authenticateWebAuthnButton')) return 'challenge';
            return null;
        }, { origin: new URL(dashboard).origin, ssoOrigin, realm, requiredActionPath, passwordField, otpField, emailCodeField, beforeSubmit }, { timeout: 20_000 });
        try { return await step.jsonValue(); } finally { await step.dispose(); }
    } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        throw new MireaError('AUTH_FAILED', 'MIREA did not complete sign-in or returned an unrecognized challenge.');
    }
}

const submitButton = 'button[type="submit"], button:not([type]), input:is([type="submit"], [type="image"]):not([name="cancel-aia"])';

async function verifiedForm(page, field, actionPath) {
    const form = page.locator('form', { has: page.locator(field) });
    const allowImplicitSubmit = field === emailCodeField;
    const valid = await form.evaluate((element, { field, actionPath, ssoOrigin, realm, submitButton, allowImplicitSubmit }) => {
        const input = element.querySelector(field);
        const buttons = [...element.querySelectorAll(submitButton)];
        const action = new URL(element.action);
        const submitIsSafe = buttons.length === 1 && buttons[0].form === element
            && !buttons[0].hasAttribute('formaction') && !buttons[0].hasAttribute('formmethod');
        const implicitSubmit = allowImplicitSubmit && buttons.length === 0;
        return location.origin === ssoOrigin && location.pathname.startsWith(`${realm}/`)
            && input?.form === element && element.method === 'post'
            && action.origin === ssoOrigin && action.pathname === actionPath
            && !action.username && !action.password
            && (submitIsSafe || implicitSubmit);
    }, { field, actionPath, ssoOrigin, realm, submitButton, allowImplicitSubmit });
    if (!valid) throw new MireaError('AUTH_FAILED', 'The SSO form does not match the expected MIREA HTTPS POST target.');
    return form;
}

async function submit(page, field, actionPath) {
    const form = await verifiedForm(page, field, actionPath);
    await form.locator(submitButton).click({ noWaitAfter: true });
}

async function finishLogin(page) {
    const isDashboard = url => isMoodleUrl(url) && url.pathname === '/my/';
    const isRequiredAction = url => url.origin === ssoOrigin && url.pathname === requiredActionPath;
    try {
        await page.waitForURL(url => isDashboard(url) || isRequiredAction(url), { timeout: 20_000 });
        if (isDashboard(new URL(page.url()))) return;

        const skip = page.locator(`${messengerSkip}:visible`);
        await skip.waitFor();
        const verified = await skip.evaluate((button, { ssoOrigin, requiredActionPath }) => {
            const form = button.form;
            if (!form || location.origin !== ssoOrigin || location.pathname !== requiredActionPath) return false;
            const action = new URL(button.hasAttribute('formaction') ? button.formAction : form.action);
            const method = button.hasAttribute('formmethod') ? button.formMethod : form.method;
            return method === 'post' && action.origin === ssoOrigin && action.pathname === requiredActionPath
                && !action.username && !action.password;
        }, { ssoOrigin, requiredActionPath });
        if (!verified) throw new MireaError('MFA_REQUIRED', 'The messenger setup skip control did not match the expected MIREA form.');
        await skip.click({ noWaitAfter: true });
        await page.waitForURL(isDashboard, { timeout: 20_000 });
    } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        throw new MireaError('MFA_REQUIRED', 'MIREA did not finish verification or presented an unrecognized setup prompt.');
    }
}

export async function login(page) {
    try {
        return await status(page);
    } catch (error) {
        if (error.code !== 'AUTH_REQUIRED') throw error;
    }
    const url = new URL(page.url());
    if (isMoodleUrl(url)) {
        const link = page.locator(loginLink);
        if (await link.count() !== 1) throw new MireaError('AUTH_FAILED', 'The MIREA sign-in link was not found.');
        await link.click({ noWaitAfter: true });
    }
    let step = await nextStep(page);
    if (step === 'password') {
        const action = `${realm}/login-actions/authenticate`;
        await verifiedForm(page, passwordField, action);
        const { username, password } = await getCredentials();
        const form = await verifiedForm(page, passwordField, action);
        await form.locator('input#username[name="username"]').fill(username);
        const remember = form.locator('input#rememberMe[name="rememberMe"]');
        if (await remember.isVisible()) await remember.check();
        await (await verifiedForm(page, passwordField, action)).locator(passwordField).fill(password);
        const beforeSubmit = page.url();
        await submit(page, passwordField, action);
        step = await nextStep(page, beforeSubmit);
    }
    if (step === 'otp' || step === 'email-code') {
        const field = step === 'email-code' ? emailCodeField : otpField;
        const action = `${realm}/login-actions/authenticate`;
        await verifiedForm(page, field, action);
        const code = await requestOTP();
        const form = await verifiedForm(page, field, action);
        const codeInput = form.locator(field);
        const hasButton = await form.locator(submitButton).count() === 1;
        await codeInput.fill(code);
        if (hasButton) {
            await submit(page, field, action);
        } else if (await codeInput.isVisible()) {
            // The MIREA email-code screen has one text field and no submit button.
            try { await codeInput.press('Enter', { timeout: 3_000 }); }
            catch (error) { if (error.name !== 'TimeoutError') throw error; }
        }
        await finishLogin(page);
    } else if (step === 'required-action') {
        await finishLogin(page);
    } else if (step === 'challenge') {
        throw new MireaError('MFA_REQUIRED', 'MIREA requires an authentication method this CLI cannot complete.');
    } else if (step === 'rejected') {
        throw new MireaError('AUTH_FAILED', 'MIREA rejected the supplied credentials.');
    }
    if (!(await signedIn(page))) throw new MireaError('AUTH_FAILED', 'The authenticated Moodle dashboard was not reached.');
    return { authenticated: true };
}
