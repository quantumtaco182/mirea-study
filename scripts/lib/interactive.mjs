import { createInterface } from 'node:readline';
import { withBrowser } from './browser.mjs';
import { failure, operation } from './commands.mjs';
import { withStage } from './diagnostics.mjs';

export async function interactive() {
    const terminal = !!process.stdin.isTTY && !!process.stderr.isTTY;
    const input = createInterface({
        input: process.stdin, output: process.stderr, terminal,
        prompt: 'mirea> ', historySize: 0, crlfDelay: Infinity,
    });
    // Attach before launching Firefox: piped lines and EOF may arrive during startup.
    const lines = input[Symbol.asyncIterator]();
    let stopping = false;
    let exitCode = 0;
    let outputFailure;
    const stop = code => {
        stopping = true;
        exitCode = code;
        input.close();
    };
    const interrupt = () => stop(130);
    const terminate = () => stop(143);
    const hangup = () => stop(129);
    const outputError = error => {
        outputFailure = error;
        stop(1);
    };
    input.on('SIGINT', interrupt);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    process.on('SIGHUP', hangup);
    process.stdout.on('error', outputError);
    try {
        await withBrowser(async page => {
            if (terminal && !stopping) {
                process.stderr.write('MIREA interactive mode. Use --help, exit, or quit. Credentials belong only in Zenity.\n');
                input.prompt();
            }
            for await (const line of lines) {
                if (stopping) break;
                const text = line.trim();
                if (!text) {
                    if (terminal) input.prompt();
                    continue;
                }
                const [command, ...args] = text.split(/\s+/);
                if ((command === 'exit' || command === 'quit') && !args.length) break;
                let result;
                try {
                    const data = await withStage('command', () => operation(command, args)(page));
                    result = { ok: true, data };
                } catch (error) {
                    result = failure(error);
                }
                const error = await new Promise(resolve => {
                    process.stdout.write(JSON.stringify(result) + '\n', resolve);
                });
                if (error) {
                    outputError(error);
                    break;
                }
                if (stopping) break;
                if (terminal) input.prompt();
            }
        }, { handleSignals: false });
        if (outputFailure) process.stderr.write('MIREA could not write command output.\n');
        return exitCode;
    } finally {
        input.close();
        input.off('SIGINT', interrupt);
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', terminate);
        process.off('SIGHUP', hangup);
        process.stdout.off('error', outputError);
    }
}
