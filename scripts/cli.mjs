import { withBrowser } from './lib/browser.mjs';
import { failure, operation, usage } from './lib/commands.mjs';
import { withStage } from './lib/diagnostics.mjs';
import { interactive } from './lib/interactive.mjs';
import { loadEnvironment } from './lib/environment.mjs';

const [command, ...args] = process.argv.slice(2);
try {
    loadEnvironment();
    if (command === 'interactive' && !args.length) {
        process.exitCode = await withStage('interactive', () => interactive());
    } else {
        const data = command === '--help' && !args.length ? { usage }
            : await withStage('command', () => withBrowser(operation(command, args)));
        console.log(JSON.stringify({ ok: true, data }));
    }
} catch (error) {
    const result = failure(error);
    console.log(JSON.stringify(result));
    process.exitCode = result.error.code === 'AUTH_REQUIRED' || result.error.code === 'MFA_REQUIRED' ? 2 : 1;
}
