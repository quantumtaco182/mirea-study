import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MireaError } from './browser.mjs';

const exec = promisify(execFile);

export async function getCredentials() {
    let raw;
    try {
        ({ stdout: raw } = await exec('zenity', [
            '--password', '--username',
            '--title=MIREA sign-in',
            '--timeout=120',
        ], { encoding: 'buffer', maxBuffer: 64 * 1024 }));
    } catch (error) {
        if (error.code === 'ENOENT') {
            throw new MireaError('SETUP_REQUIRED', 'Install Zenity to enter your MIREA credentials.');
        }
        throw new MireaError('CREDENTIALS_UNAVAILABLE', 'The sign-in dialog was cancelled, timed out, or could not open.');
    }
    try {
        // Zenity writes username|password followed by a newline. Preserve
        // separators and whitespace inside the password.
        const separator = raw.indexOf(0x7c);
        const end = raw.at(-1) === 0x0a ? raw.length - 1 : raw.length;
        const username = separator === -1 ? '' : raw.toString('utf8', 0, separator).trim();
        const password = raw.toString('utf8', separator + 1, end);
        if (!username || !password) {
            throw new MireaError('CREDENTIALS_INVALID', 'Enter both your MIREA username and password.');
        }
        return { username, password };
    } finally {
        raw.fill(0);
    }
}
