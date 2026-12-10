import { loadEnvFile } from 'node:process';
import { MireaError } from './browser.mjs';

export function loadEnvironment(path = new URL('../../.env', import.meta.url)) {
    try {
        // Node preserves existing environment values, including empty strings.
        loadEnvFile(path);
    } catch (error) {
        if (error.code === 'ENOENT') return;
        throw new MireaError('SETUP_REQUIRED', 'Could not read the skill .env file. Check that it is a readable file.');
    }
}
