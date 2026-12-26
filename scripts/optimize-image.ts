import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function requirePngquant(): Promise<void> {
    try {
        await execute('pngquant', ['--version']);
    } catch (error) {
        throw new Error('Screenshot optimization requires pngquant on PATH.', {
            cause: error,
        });
    }
}

export async function optimizeImage(
    file: string,
    run: (command: string, args: string[]) => Promise<unknown> = execute,
): Promise<{ before: number; after: number }> {
    const before = (await stat(file)).size;
    // Keep the original when quantization would increase its size.
    try {
        await run('pngquant', [
            '--skip-if-larger',
            file,
            '--ext',
            '.png',
            '--force',
        ]);
    } catch (error) {
        // pngquant reports a skipped, non-smaller result with exit code 98.
        if (!(
            error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === 98
        )) {
            throw error;
        }
    }
    return { before, after: (await stat(file)).size };
}
