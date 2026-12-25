import assert from 'node:assert/strict';
import test from 'node:test';
import { filterMessagesByRecipient, getRecipients } from '../src/recipients.ts';
import { buildMessageTree, groupThreads } from '../src/threads.ts';
import type {
    MailpitHeaders,
    MailpitMessage,
    MailThread,
} from '../src/types.ts';

function message(
    id: string,
    fields: Partial<MailpitMessage> = {},
): MailpitMessage {
    return {
        ID: id,
        MessageID: `<${id}@example.test>`,
        Subject: 'Topic',
        Created: '2026-01-01T00:00:00Z',
        ...fields,
    };
}

function ids(threads: MailThread[]): string[][] {
    return threads
        .map((thread) => thread.map((message) => message.ID).sort())
        .sort((left, right) => left.join().localeCompare(right.join()));
}

test('collects unique To/Cc addresses without including senders or Bcc', () => {
    const messages = [
        message('a', {
            From: { Address: 'sender@example.test' },
            To: [{ Address: ' Alice@Example.test ' }],
            Cc: [{ Address: 'bob@example.test' }],
            Bcc: [{ Address: 'hidden@example.test' }],
        }),
        message('b', {
            Cc: [{ Address: 'alice@example.test' }, { Address: '' }],
        }),
        message('c', { To: null, Cc: null }),
    ];
    assert.deepEqual(getRecipients(messages), [
        'alice@example.test',
        'bob@example.test',
    ]);
});

test('matches exact recipient addresses in either To or Cc, ignoring case', () => {
    const messages = [
        message('to', { To: [{ Address: 'Alice@Example.test' }] }),
        message('cc', { Cc: [{ Address: 'alice@example.test' }] }),
        message('sender', { From: { Address: 'alice@example.test' } }),
        message('bcc', { Bcc: [{ Address: 'alice@example.test' }] }),
        message('partial', {
            To: [
                {
                    Address: 'other-alice@example.test',
                    Name: 'alice@example.test',
                },
            ],
        }),
    ];
    assert.deepEqual(
        filterMessagesByRecipient(messages, ' ALICE@example.test ').map(
            (message) => message.ID,
        ),
        ['to', 'cc'],
    );
    assert.deepEqual(filterMessagesByRecipient(messages, 'alice@'), []);
    assert.equal(filterMessagesByRecipient(messages, ''), messages);
});

test('does not traverse an invisible In-Reply-To parent to a visible ancestor', () => {
    const messages = [
        message('root', { To: [{ Address: 'alice@example.test' }] }),
        message('hidden', { To: [{ Address: 'bob@example.test' }] }),
        message('reply', { Cc: [{ Address: 'alice@example.test' }] }),
    ];
    const headers = new Map<string, MailpitHeaders>([
        ['hidden', { 'In-Reply-To': ['<root@example.test>'] }],
        ['reply', { 'In-Reply-To': ['<hidden@example.test>'] }],
    ]);
    assert.equal(groupThreads(messages, headers).length, 1);
    const visible = filterMessagesByRecipient(messages, 'alice@example.test');
    assert.deepEqual(
        ids(groupThreads(visible, headers, { visibleReferencesOnly: true })),
        [['reply'], ['root']],
    );
});

test('does not merge visible replies through a shared invisible reference', () => {
    const messages = [message('first'), message('second')];
    for (const name of ['In-Reply-To', 'References']) {
        const headers = new Map<string, MailpitHeaders>([
            ['first', { [name]: ['<hidden@example.test>'] }],
            ['second', { [name]: ['<hidden@example.test>'] }],
        ]);
        assert.deepEqual(
            ids(
                groupThreads(messages, headers, {
                    visibleReferencesOnly: true,
                }),
            ),
            [['first'], ['second']],
        );
    }
});

test('uses a visible ancestor from References without consulting hidden headers', () => {
    const messages = [
        message('root', { To: [{ Address: 'alice@example.test' }] }),
        message('hidden', { To: [{ Address: 'bob@example.test' }] }),
        message('reply', { Cc: [{ Address: 'alice@example.test' }] }),
    ];
    class VisibleHeaders extends Map<string, MailpitHeaders> {
        override get(id: string): MailpitHeaders | undefined {
            assert.notEqual(
                id,
                'hidden',
                'Must not read headers from an invisible message',
            );
            return super.get(id);
        }
    }
    const headers = new VisibleHeaders([
        [
            'reply',
            {
                'In-Reply-To': ['<hidden@example.test>'],
                References: ['<root@example.test> <hidden@example.test>'],
            },
        ],
    ]);
    const visible = filterMessagesByRecipient(messages, 'alice@example.test');
    const groups = groupThreads(visible, headers, {
        visibleReferencesOnly: true,
    });
    assert.deepEqual(ids(groups), [['reply', 'root']]);
    const tree = buildMessageTree(groups[0], headers);
    assert.equal(tree[0].message.ID, 'root');
    assert.equal(tree[0].children[0].message.ID, 'reply');
    assert.deepEqual(
        headers.get('reply')?.References,
        ['<root@example.test> <hidden@example.test>'],
        'Retains the received header for inspection',
    );
});

test('does not group messages solely because their subject is the same', () => {
    assert.equal(
        groupThreads([message('first'), message('second')], new Map(), {
            visibleReferencesOnly: true,
        }).length,
        2,
    );
});
