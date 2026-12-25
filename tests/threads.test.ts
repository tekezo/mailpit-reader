import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMessageTree, groupGmailThreads } from '../src/threads.ts';
import type {
    MailpitHeaders,
    MailpitMessage,
    MessageTreeNode,
} from '../src/types.ts';

function message(id: string, hour = 0, subject = 'Topic'): MailpitMessage {
    return {
        ID: id,
        MessageID: `<${id}@example.test>`,
        Subject: subject,
        Created: new Date(Date.UTC(2026, 0, 1, hour)).toISOString(),
    };
}

type TreeStructure = [string, TreeStructure[]];

function structure(nodes: MessageTreeNode[]): TreeStructure[] {
    return nodes.map(({ message, children }) => [
        message.ID,
        structure(children),
    ]);
}

test('orders roots and sibling replies by date, with nested replies', () => {
    const messages = [
        message('later', 4),
        message('second', 3),
        message('nested', 2),
        message('first', 1),
        message('root'),
    ];
    const headers = new Map<string, MailpitHeaders>([
        ['first', { 'In-Reply-To': ['<root@example.test>'] }],
        ['second', { 'In-Reply-To': ['<root@example.test>'] }],
        ['nested', { 'In-Reply-To': ['<first@example.test>'] }],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        [
            'root',
            [
                ['first', [['nested', []]]],
                ['second', []],
            ],
        ],
        ['later', []],
    ]);
    assert.equal(messages[0].ID, 'later', 'Does not reorder the input');
});

test('prefers In-Reply-To over References and matches header names regardless of case', () => {
    const messages = [
        message('root'),
        message('parent', 1),
        message('reply', 2),
    ];
    const headers = new Map<string, MailpitHeaders>([
        ['parent', { 'MESSAGE-ID': ['<actual-parent@example.test>'] }],
        [
            'reply',
            {
                'in-reply-to': ['<actual-parent@example.test>'],
                REFERENCES: ['<root@example.test>'],
            },
        ],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        ['root', []],
        ['parent', [['reply', []]]],
    ]);
});

test('falls back to the nearest surviving reference after a parent is deleted', () => {
    const messages = [
        message('root'),
        message('ancestor', 1),
        message('reply', 3),
    ];
    const headers = new Map<string, MailpitHeaders>([
        ['ancestor', { 'In-Reply-To': ['<root@example.test>'] }],
        [
            'reply',
            {
                'In-Reply-To': ['<deleted@example.test>'],
                References: [
                    '<root@example.test>',
                    '<ancestor@example.test> <deleted@example.test>',
                ],
            },
        ],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        ['root', [['ancestor', [['reply', []]]]]],
    ]);
});

test('keeps orphan messages and messages without headers visible', () => {
    const messages = [message('orphan'), message('no-headers', 1)];
    const headers = new Map<string, MailpitHeaders>([
        ['orphan', { 'In-Reply-To': ['<missing@example.test>'] }],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        ['orphan', []],
        ['no-headers', []],
    ]);
    assert.deepEqual(buildMessageTree([], new Map()), []);
});

test('keeps all messages visible when references form a cycle or point to themselves', () => {
    const messages = [message('a'), message('b', 1), message('self', 2)];
    const headers = new Map<string, MailpitHeaders>([
        ['a', { 'In-Reply-To': ['<b@example.test>'] }],
        ['b', { 'In-Reply-To': ['<a@example.test>'] }],
        ['self', { 'In-Reply-To': ['<self@example.test>'] }],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        ['b', [['a', []]]],
        ['self', []],
    ]);
});

test('does not lose messages with duplicate Message-IDs', () => {
    const messages = [
        message('root'),
        { ...message('duplicate', 1), MessageID: '<root@example.test>' },
        message('reply', 2),
    ];
    const headers = new Map<string, MailpitHeaders>([
        ['reply', { 'In-Reply-To': ['<root@example.test>'] }],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        ['root', [['reply', []]]],
        ['duplicate', []],
    ]);
});

test('does not restore parents outside a Gmail compatibility group', () => {
    const root = message('root');
    const reply = message('reply', 1, 'Different topic');
    const headers = new Map<string, MailpitHeaders>([
        ['reply', { 'In-Reply-To': ['<root@example.test>'] }],
    ]);
    const groups = groupGmailThreads([[root, reply]]);
    assert.deepEqual(
        groups.map((group) => structure(buildMessageTree(group, headers))),
        [[['reply', []]], [['root', []]]],
    );
});
