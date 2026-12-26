import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { optimizeImage } from '../scripts/optimize-image.ts';

test('optimizes once and tolerates only skip-if-larger', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'reader-optimize-'));
    try {
        const file = join(directory, 'image with spaces.png');
        await writeFile(file, 'placeholder');
        const calls: [string, string[]][] = [];
        const result = await optimizeImage(file, async (command, args) => {
            calls.push([command, args]);
            await writeFile(file, 'small');
        });
        assert.equal(calls.length, 1);
        for (const call of calls) {
            assert.deepEqual(call, [
                'pngquant',
                ['--skip-if-larger', file, '--ext', '.png', '--force'],
            ]);
        }
        assert.deepEqual(result, { before: 11, after: 5 });
        let skips = 0;
        const skipped = await optimizeImage(file, async () => {
            skips++;
            throw Object.assign(new Error('Skipped'), { code: 98 });
        });
        assert.equal(skips, 1);
        assert.deepEqual(skipped, { before: 5, after: 5 });
        let failures = 0;
        await assert.rejects(
            optimizeImage(file, async () => {
                failures++;
                throw Object.assign(new Error('Broken tool'), { code: 1 });
            }),
            /Broken tool/,
        );
        assert.equal(failures, 1);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
