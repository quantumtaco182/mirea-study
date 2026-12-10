import { MireaError } from './browser.mjs';

export async function withStage(stage, work) {
    try {
        return await work();
    } catch (cause) {
        const error = cause instanceof MireaError ? cause : new MireaError(
            'PORTAL_ERROR', 'The MIREA operation failed. Raw browser diagnostics were not printed.',
        );
        error.diagnostics ??= cause instanceof MireaError ? { stage } : {
            stage,
            category: cause?.name === 'TimeoutError' ? 'TIMEOUT'
                : cause?.name === 'SyntaxError' ? 'INVALID_RESPONSE' : 'UNEXPECTED_ERROR',
        };
        throw error;
    }
}
