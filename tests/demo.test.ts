import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemoServer } from '../scripts/demo/server.ts';
import { demoMessages } from '../scripts/demo/messages.ts';
import {
    buildMessageTree,
    getThreadWarnings,
    groupThreads,
} from '../src/threads.ts';
import { filterMessagesByRecipient } from '../src/recipients.ts';

test('demo API paginates, serves headers and bodies, and deletes only in-memory fixtures', async () => {
    const server = await startDemoServer();
    try {
        const api = server.url + 'mailpit/api/v1/';
        const page = await fetch(api + 'messages?limit=2&start=1').then(
            (response) => response.json(),
        );
        assert.equal(page.total, 6);
        assert.deepEqual(
            page.messages.map((message: { ID: string }) => message.ID),
            ['launch-private', 'launch-plan'],
        );
        const headers = await fetch(api + 'message/launch-ready/headers').then(
            (response) => response.json(),
        );
        assert.deepEqual(headers['In-Reply-To'], [
            '<launch-private@demo.example.test>',
        ]);
        const body = await fetch(api + 'message/launch-ready').then(
            (response) => response.json(),
        );
        assert.match(body.Text, /rollout window/);
        assert.equal(
            (await fetch(api + 'message/launch-ready', { method: 'DELETE' }))
                .status,
            200,
        );
        assert.equal((await fetch(api + 'message/launch-ready')).status, 404);
        assert.equal(
            (await fetch(api + 'message/unknown/headers')).status,
            404,
        );
        assert.equal(
            (await fetch(api + 'message/launch-plan', { method: 'POST' }))
                .status,
            405,
        );
        assert.equal(demoMessages.length, 6);
    } finally {
        await server.close();
    }
    const fresh = await startDemoServer();
    try {
        const restored = await fetch(
            fresh.url + 'mailpit/api/v1/messages',
        ).then((response) => response.json());
        assert.equal(restored.total, 6);
    } finally {
        await fresh.close();
    }
});

test('demo threads are consistent and recipient mode hides the private intermediate reply', () => {
    const headers = new Map(
        demoMessages.map((message) => [message.ID, message.headers]),
    );
    assert.equal(getThreadWarnings(demoMessages, headers).size, 0);
    assert.equal(groupThreads(demoMessages, headers).length, 3);
    const visible = filterMessagesByRecipient(
        demoMessages,
        'alice@example.test',
    );
    assert.equal(visible.length, 4);
    assert.equal(
        visible.some((message) => message.ID === 'launch-private'),
        false,
    );
    const thread = groupThreads(visible, headers, {
        visibleReferencesOnly: true,
    }).find((thread) =>
        thread.some((message) => message.ID === 'launch-ready'),
    )!;
    const tree = buildMessageTree(thread, headers);
    assert.equal(tree[0].message.ID, 'launch-plan');
    assert.equal(tree[0].children[0].message.ID, 'launch-ready');
});
