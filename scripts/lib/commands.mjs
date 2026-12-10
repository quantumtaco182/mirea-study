import { idPattern, MireaError } from './browser.mjs';
import { login, status } from './auth.mjs';
import { course, courses, grades } from './courses.mjs';
import { assignment, assignments, deadlines } from './assignments.mjs';
import { download, parseMaterialId } from './materials.mjs';
import { upload } from './uploads.mjs';

export const usage = 'mirea.fish courses | course <id> | assignments [--course <id>] | assignment <id> | deadlines | grades | download <id> | upload [--dry-run] <id> <file>... | status | login | interactive | --help';
const noArgs = new Map([
    ['courses', courses], ['deadlines', deadlines], ['grades', grades], ['status', status],
]);

export function operation(command, args) {
    if (command === '--help' && !args.length) return () => ({ usage });
    if (noArgs.has(command) && !args.length) return noArgs.get(command);
    if (command === 'login' && !args.length) return login;
    if ((command === 'course' || command === 'assignment') && args.length === 1 && idPattern.test(args[0])) {
        return page => (command === 'course' ? course : assignment)(page, args[0]);
    }
    if (command === 'assignments') {
        if (!args.length) return assignments;
        if (args.length === 2 && args[0] === '--course' && idPattern.test(args[1])) {
            return page => assignments(page, args[1]);
        }
    }
    if (command === 'download' && args.length === 1) {
        const material = parseMaterialId(args[0]);
        if (material) return page => download(page, args[0], material);
    }
    if (command === 'upload') {
        const dryRun = args[0] === '--dry-run';
        const [id, ...paths] = dryRun ? args.slice(1) : args;
        if (idPattern.test(id ?? '') && paths.length && paths.every(path => path && !path.startsWith('--'))) {
            return page => upload(page, id, paths, { dryRun });
        }
    }
    throw new MireaError('INVALID_ARGUMENT', usage);
}

export function failure(error) {
    const { code, message, diagnostics } = error instanceof MireaError ? error : {
        code: 'PORTAL_ERROR', message: 'The MIREA operation failed. Raw browser diagnostics were not printed.',
    };
    return { ok: false, error: { code, message, diagnostics } };
}
