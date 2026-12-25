import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    plugins: [
        {
            name: 'lucide-license',
            apply: 'build',
            async generateBundle() {
                const licenseUrl = new URL(
                    './LICENSE',
                    import.meta.resolve('lucide/package.json'),
                );
                this.emitFile({
                    type: 'asset',
                    fileName: 'licenses/lucide.txt',
                    source: await readFile(licenseUrl, 'utf8'),
                });
            },
        },
    ],
    server: {
        host: '127.0.0.1',
        port: 8000,
        strictPort: true,
    },
    preview: {
        host: '127.0.0.1',
        port: 8000,
        strictPort: true,
    },
});
