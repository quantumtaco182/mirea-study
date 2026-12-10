import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MireaError } from './browser.mjs';

const exec = promisify(execFile);

export async function requestOTP() {
    let stdout;
    try {
        ({ stdout } = await exec('zenity', [
            '--entry', '--hide-text',
            '--title=MIREA authentication',
            '--text=Enter your one-time 2FA code',
            '--timeout=120',
        ]));
    } catch (error) {
        if (error.code === 'ENOENT') {
            throw new MireaError('SETUP_REQUIRED', 'Install Zenity to enter the MIREA two-factor code.');
        }
        throw new MireaError('MFA_REQUIRED', 'The 2FA dialog was cancelled, timed out, or could not open.');
    }
    const code = stdout.trim();
    if (!/^\d{6}$/.test(code)) {
        throw new MireaError('MFA_REQUIRED', 'The 2FA code must contain exactly six digits.');
    }
    return code;
}
