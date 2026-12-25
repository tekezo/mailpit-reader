import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildMessageTree,
    getThreadWarnings,
    groupGmailThreads,
} from '../src/threads.ts';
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

test('does not infer another message’s parent from a References ancestor list', () => {
    const messages = [message('a'), message('b', 1), message('c', 2)];
    const headers = new Map<string, MailpitHeaders>([
        ['c', { References: ['<a@example.test> <b@example.test>'] }],
    ]);
    assert.deepEqual(structure(buildMessageTree(messages, headers)), [
        ['a', []],
        ['b', [['c', []]]],
    ]);
});

test('warns on conflicting direct parents even when neither parent is visible', () => {
    const warnings = getThreadWarnings(
        [message('reply')],
        new Map([
            [
                'reply',
                {
                    'in-reply-to': ['<b@example.test>'],
                    REFERENCES: ['<a@example.test>'],
                },
            ],
        ]),
    );
    assert.match(warnings.get('reply')![0], /does not match/);
});

test('checks ancestor inheritance only against a visible unambiguous parent', () => {
    const headers = new Map<string, MailpitHeaders>([
        ['parent', { References: ['<ancestor@example.test>'] }],
        [
            'reply',
            {
                'In-Reply-To': ['<parent@example.test>'],
                References: ['<wrong@example.test> <parent@example.test>'],
            },
        ],
    ]);
    assert.match(
        getThreadWarnings([message('parent'), message('reply')], headers).get(
            'reply',
        )![0],
        /ancestor list/,
    );
    class VisibleHeaders extends Map<string, MailpitHeaders> {
        override get(id: string) {
            assert.notEqual(id, 'parent');
            return super.get(id);
        }
    }
    assert.equal(
        getThreadWarnings([message('reply')], new VisibleHeaders(headers)).size,
        0,
    );
    assert.equal(
        getThreadWarnings(
            [
                message('parent'),
                { ...message('duplicate'), MessageID: '<parent@example.test>' },
                message('reply'),
            ],
            headers,
        ).size,
        0,
    );
});

test('accepts a correct ancestor list including hidden IDs and the parent In-Reply-To fallback', () => {
    const parentCases: MailpitHeaders[] = [
        { References: ['<ancestor@example.test>'] },
        { 'In-Reply-To': ['<ancestor@example.test>'] },
    ];
    for (const parentHeaders of parentCases) {
        const headers = new Map<string, MailpitHeaders>([
            ['parent', parentHeaders],
            [
                'reply',
                {
                    'In-Reply-To': ['<parent@example.test>'],
                    References: [
                        '<ancestor@example.test> <parent@example.test>',
                    ],
                },
            ],
        ]);
        assert.equal(
            getThreadWarnings([message('parent'), message('reply')], headers)
                .size,
            0,
        );
    }
});

test('does not report omissions or multiple reply parents as contradictory', () => {
    const cases: MailpitHeaders[] = [
        {},
        { 'In-Reply-To': ['<missing@example.test>'] },
        { References: ['<missing@example.test>'] },
        {
            'In-Reply-To': ['<a@example.test> <b@example.test>'],
            References: ['<other@example.test>'],
        },
    ];
    for (const headers of cases) {
        assert.equal(
            getThreadWarnings([message('reply')], new Map([['reply', headers]]))
                .size,
            0,
        );
    }
});

test('warns on self references and duplicate ancestors without changing the headers', () => {
    const headers = new Map<string, MailpitHeaders>([
        [
            'reply',
            {
                'In-Reply-To': ['<reply@example.test>'],
                References: [
                    '<a@example.test> <a@example.test> <reply@example.test>',
                ],
            },
        ],
    ]);
    const before = JSON.stringify([...headers]);
    const warnings = getThreadWarnings([message('reply')], headers).get(
        'reply',
    )!;
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /itself/);
    assert.match(warnings[1], /duplicate/);
    assert.equal(JSON.stringify([...headers]), before);
});
