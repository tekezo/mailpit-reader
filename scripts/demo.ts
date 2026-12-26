import { startDemoServer } from './demo/server.ts';

const server = await startDemoServer(8001);
console.log(
    `Demo Reader: ${server.url}\nMailpit URL for Settings: ${server.url}mailpit/`,
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
        void server.close().then(() => process.exit(0));
    });
}
