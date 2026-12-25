import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { defineConfig } from 'vite';

let buildCommit = 'unknown';

export default defineConfig({
    base: './',
    plugins: [
        {
            name: 'build-commit',
            configResolved(config) {
                if (config.command === 'serve') {
                    buildCommit = 'dev';
                    return;
                }
                try {
                    buildCommit = execFileSync(
                        'git',
                        ['--no-optional-locks', 'rev-parse', 'HEAD'],
                        {
                            cwd: config.root,
                            encoding: 'utf8',
                            stdio: ['ignore', 'pipe', 'ignore'],
                        },
                    )
                        .trim()
                        .slice(0, 7);
                } catch {
                    const sha = process.env.GITHUB_SHA;
                    buildCommit =
                        sha && /^[\da-f]{40}$/i.test(sha)
                            ? sha.slice(0, 7)
                            : 'unknown';
                }
            },
            transformIndexHtml(html) {
                return html.replaceAll('%BUILD_COMMIT%', buildCommit);
            },
        },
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
import { execFileSync } from 'node:child_process';
