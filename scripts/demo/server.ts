import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';
import { demoMessages } from './messages.ts';

const dist = resolve(fileURLToPath(new URL('../../dist/', import.meta.url)));
const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.html': 'text/html',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain',
};

export async function startDemoServer(port = 0) {
    const messages = new Map(
        demoMessages.map((message) => [message.ID, message]),
    );
    const server = createServer(async (request, response) => {
        response.setHeader('Cache-Control', 'no-store');
        const url = new URL(request.url ?? '/', 'http://localhost');
        const send = (status: number, value: unknown) => {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(value));
        };
        if (url.pathname.startsWith('/mailpit/api/v1/')) {
            const route = url.pathname.slice('/mailpit/api/v1/'.length);
            if (route === 'messages' && request.method === 'GET') {
                const limit = Math.min(
                    500,
                    Math.max(1, Number(url.searchParams.get('limit')) || 100),
                );
                const start = Math.max(
                    0,
                    Number(url.searchParams.get('start')) || 0,
                );
                const list = [...messages.values()].sort((a, b) =>
                    b.Created.localeCompare(a.Created),
                );
                send(200, {
                    total: list.length,
                    messages: list
                        .slice(start, start + limit)
                        .map(({ headers, Text, ...message }) => ({
                            ...message,
                            Size: Text.length + JSON.stringify(headers).length,
                        })),
                });
                return;
            }
            const match = /^message\/([^/]+)(\/headers)?$/.exec(route);
            const message = match ? messages.get(match[1]) : undefined;
            if (!message) {
                send(404, { error: 'Not found' });
                return;
            }
            if (request.method === 'DELETE' && !match![2]) {
                messages.delete(message.ID);
                send(200, {});
                return;
            }
            if (request.method === 'GET') {
                send(200, match![2] ? message.headers : { Text: message.Text });
                return;
            }
            send(405, { error: 'Method not allowed' });
            return;
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            send(405, { error: 'Method not allowed' });
            return;
        }
        if (url.pathname === '/mailpit/') {
            response.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
            });
            response.end(
                '<h1>Demo Mailpit API</h1><p>Fictional messages only. This is not a real Mailpit instance.</p><a href="/">Return to Reader</a>',
            );
            return;
        }
        try {
            const file = resolve(
                dist,
                '.' +
                    decodeURIComponent(
                        url.pathname === '/' ? '/index.html' : url.pathname,
                    ),
            );
            if (!file.startsWith(dist + sep)) {
                send(404, {});
                return;
            }
            const content = await readFile(file);
            const extension = file.slice(file.lastIndexOf('.'));
            response.writeHead(200, {
                'Content-Type': mime[extension] ?? 'application/octet-stream',
            });
            response.end(request.method === 'HEAD' ? undefined : content);
        } catch {
            send(404, { error: 'Not found. Run make build first.' });
        }
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('Missing demo server address');
    }
    return {
        url: `http://127.0.0.1:${address.port}/`,
        async close() {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
            );
        },
    };
}
