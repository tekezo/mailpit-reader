import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { filterThreads } from '../src/search.ts';
import { filterMessagesByRecipient, getRecipients } from '../src/recipients.ts';
import type { MailpitMessage } from '../src/types.ts';
import {
    buildMessageTree,
    getThreadWarnings,
    groupGmailThreads,
    groupThreads,
} from '../src/threads.ts';

const messages: MailpitMessage[] = [
    {
        ID: 'a',
        Created: '2026-01-01T00:00:00Z',
        Subject: 'First topic',
        From: { Name: 'Alice', Address: 'alice@example.test' },
    },
    {
        ID: 'b',
        Created: '2026-01-01T01:00:00Z',
        Subject: 'Re: First topic',
        Cc: [{ Address: 'copy@example.test' }],
    },
    { ID: 'c', Subject: 'Other topic', Created: '2026-01-01T02:00:00Z' },
];

test('finds unopened message bodies and retains the entire matching thread', () => {
    const threads = [[messages[0], messages[1]], [messages[2]]];
    assert.deepEqual(
        filterThreads(
            threads,
            '  SECRET BODY  ',
            new Map([['b', 'A secret body phrase.']]),
        ),
        [threads[0]],
    );
    assert.deepEqual(filterThreads(threads, 'missing', new Map()), []);
    assert.equal(filterThreads(threads, '  ', new Map()), threads);
});

test('continues matching subjects, sender names, and recipient addresses', () => {
    const threads = [[messages[0], messages[1]], [messages[2]]];
    for (const query of ['first topic', 'ALICE', 'copy@example.test']) {
        assert.deepEqual(filterThreads(threads, query, new Map()), [
            threads[0],
        ]);
    }
});

interface TestElement {
    tagName: string;
    className?: string;
    open: boolean;
    value: string;
    checked: boolean;
    disabled?: boolean;
    hidden?: boolean;
    textContent: string;
    href?: string;
    dataset: Record<string, string>;
    children: TestElement[];
    listeners: Record<string, (event?: { preventDefault(): void }) => void>;
    addEventListener(
        type: string,
        listener: (event?: { preventDefault(): void }) => void,
    ): void;
    setAttribute(): void;
    showModal(): void;
    close(): void;
    hidePopover(): void;
    togglePopover(): void;
    style: Record<string, string>;
    getBoundingClientRect(): { left: number; bottom: number };
    append(...children: TestElement[]): void;
    replaceChildren(...children: TestElement[]): void;
}

interface TestResponse {
    ok: boolean;
    json(): Promise<unknown>;
}

interface PendingRequest {
    url: string;
    options: RequestInit;
    resolve(response: TestResponse): void;
    reject(reason: Error): void;
}

function reader(storage = new Map<string, string>()) {
    const requests: PendingRequest[] = [];
    const nodes = new Map<string, TestElement>();
    const timers = new Map<number, () => Promise<void>>();
    let timerId = 0;
    const element = (tag = ''): TestElement => ({
        tagName: tag.toUpperCase(),
        open: false,
        value: '',
        checked: false,
        textContent: '',
        dataset: {},
        style: {},
        hidePopover() {
            this.open = false;
        },
        togglePopover() {
            this.open = !this.open;
        },
        getBoundingClientRect() {
            return { left: 10, bottom: 20 };
        },
        children: [],
        listeners: {},
        addEventListener(type, listener) {
            this.listeners[type] = listener;
        },
        setAttribute() {},
        showModal() {
            this.open = true;
        },
        close() {
            this.open = false;
        },
        append(...children) {
            this.children.push(...children);
        },
        replaceChildren(...children) {
            this.children = children;
        },
    });
    const context = vm.createContext({
        navigator: { clipboard: { writeText: async () => {} } },
        URL,
        FileText: [],
        Trash2: [],
        Check: [],
        ChevronDown: [],
        createIcon: () => element('svg'),
        Intl,
        AbortController,
        filterThreads,
        filterMessagesByRecipient,
        getRecipients,
        getThreadWarnings,
        buildMessageTree,
        groupGmailThreads,
        groupThreads,
        window: {
            confirm: () => true,
            getSelection: () => null,
            innerWidth: 1000,
            innerHeight: 800,
        },
        document: {
            addEventListener() {},
            querySelector(selector: string) {
                let node = nodes.get(selector);
                if (!node) {
                    node = element();
                    nodes.set(selector, node);
                }
                return node;
            },
            createElement: element,
            createDocumentFragment: element,
        },
        localStorage: {
            getItem: (key: string) => storage.get(key),
            setItem: (key: string, value: string) => storage.set(key, value),
        },
        setTimeout(callback: () => Promise<void>) {
            timers.set(++timerId, callback);
            return timerId;
        },
        clearTimeout(id: number) {
            timers.delete(id);
        },
        fetch(url: URL, options: RequestInit) {
            return new Promise<TestResponse>((resolve, reject) =>
                requests.push({ url: String(url), options, resolve, reject }),
            );
        },
    });
    const source = readFileSync(
        new URL('../src/reader.ts', import.meta.url),
        'utf8',
    );
    const compiled = ts.transpileModule(source, {
        compilerOptions: {
            target: ts.ScriptTarget.ES2023,
            module: ts.ModuleKind.ESNext,
        },
    }).outputText;
    vm.runInContext(compiled.slice(compiled.indexOf('const list =')), context);
    const run = <T = unknown>(source: string): T =>
        vm.runInContext(source, context) as T;
    if (!run('connection')) {
        run("connection = connectionFor('https://first.test/');");
    }
    return {
        run,
        requests,
        nodes: {
            get(selector: string): TestElement {
                const node = nodes.get(selector);
                assert.ok(node, `Missing test element: ${selector}`);
                return node;
            },
        },
        timers,
    };
}

const response = (Text: string): TestResponse => ({
    ok: true,
    json: async () => ({ Text }),
});

const recipientFixture = `
    const fixtureMessages = [
        { ID: 'root', MessageID: '<root@example.test>', Subject: 'Topic', Created: '2026-01-01T00:00:00Z', To: [{Address:'alice@example.test'}] },
        { ID: 'hidden', MessageID: '<hidden@example.test>', Subject: 'Re: Topic', Created: '2026-01-01T01:00:00Z', To: [{Address:'bob@example.test'}] },
        { ID: 'reply', MessageID: '<reply@example.test>', Subject: 'Updated topic', Created: '2026-01-01T02:00:00Z', Cc: [{Address:'alice@example.test'}] }
    ];
    headersByMessage.set('hidden', {'In-Reply-To':['<root@example.test>']});
    headersByMessage.set('reply', {'In-Reply-To':['<hidden@example.test>'], References:['<root@example.test> <hidden@example.test>']});
    inboxThreads = groupThreads(fixtureMessages, headersByMessage);
    updateRecipientView();
    updateThreadMode();
`;

test('switches recipient views and applies Gmail mode only to visible messages', () => {
    const { run, nodes } = reader();
    run(recipientFixture);
    nodes.get('#recipient').value = 'alice@example.test';
    nodes.get('#recipient').listeners.change();
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ),
        ['root', 'reply'],
    );
    nodes.get('#gmail-mode').checked = true;
    nodes.get('#gmail-mode').listeners.change();
    assert.equal(run('threads.length'), 2);
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ).sort(),
        ['reply', 'root'],
    );
    nodes.get('#recipient').value = '';
    nodes.get('#recipient').listeners.change();
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ).sort(),
        ['hidden', 'reply', 'root'],
    );
});

test('does not use hidden parents when rebuilding the actual recipient view', () => {
    const { run, nodes } = reader();
    run(recipientFixture);
    run(
        "headersByMessage.set('reply', {'In-Reply-To':['<hidden@example.test>']})",
    );
    nodes.get('#recipient').value = 'alice@example.test';
    nodes.get('#recipient').listeners.change();
    assert.equal(run('threads.length'), 2);
});

test('limits body fetching and search results to the selected recipient', async () => {
    const { run, nodes, requests, timers } = reader();
    run(recipientFixture);
    run("bodiesByMessage.set('hidden', 'private-only')");
    nodes.get('#search').value = 'private-only';
    nodes.get('#recipient').value = 'alice@example.test';
    nodes.get('#recipient').listeners.change();
    const pending = [...timers.values()][0]();
    assert.deepEqual(
        requests.map((request) => request.url),
        [
            'https://first.test/api/v1/message/root',
            'https://first.test/api/v1/message/reply',
        ],
    );
    for (const request of requests) {
        request.resolve(response('Visible message body'));
    }
    await pending;
    assert.equal(
        nodes.get('#status').textContent,
        'No threads match your search.',
    );
    assert.equal(nodes.get('#threads').children[0].children.length, 0);
});

test('deletes only the displayed thread messages and keeps an empty recipient view selected', async () => {
    const { run, nodes, requests } = reader();
    run(recipientFixture);
    nodes.get('#recipient').value = 'alice@example.test';
    nodes.get('#recipient').listeners.change();
    const deleting = run<Promise<void>>(
        "deleteMessages(threads[0], {disabled:false}, 'Delete?')",
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.body, '{"IDs":["root"]}');
    requests[0].resolve({ ok: true, json: async () => ({}) });
    for (let i = 0; i < 8; i++) {
        await Promise.resolve();
    }
    assert.equal(requests.length, 2);
    assert.equal(requests[1].options.body, '{"IDs":["reply"]}');
    requests[1].resolve({ ok: true, json: async () => ({}) });
    await deleting;
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('inboxThreads.flat()'),
            (message) => message.ID,
        ),
        ['hidden'],
    );
    assert.equal(nodes.get('#recipient').value, 'alice@example.test');
    assert.equal(
        nodes.get('#status').textContent,
        'No messages for this recipient.',
    );
    nodes.get('#recipient').value = '';
    nodes.get('#recipient').listeners.change();
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ),
        ['hidden'],
    );
});

function renderedText(node: TestElement): string {
    return (
        node.textContent +
        Array.from(
            node.children.filter(
                (child) =>
                    !child.children[0]?.textContent.match(
                        /^(View as|Clear View as) /,
                    ),
            ),
            renderedText,
        ).join('')
    );
}

test('shows addresses in the summary without repeating them in the opened message', () => {
    const { run } = reader();
    const thread = run<TestElement>(`renderThread([{
        ID: 'a', Subject: 'Participants', Created: '2026-01-01T00:00:00Z',
        From: { Name: 'Alice', Address: 'alice@example.test' },
        To: [{ Name: 'Bob', Address: 'bob@example.test' }, { Address: 'other@example.test' }],
        Cc: [{ Name: 'Carol', Address: 'carol@example.test' }]
    }])`);
    const message = thread.children[1].children[0].children[0].children[0];
    const participants = message.children[0].children[0].children[1];
    assert.equal(message.open, false);
    assert.deepEqual(Array.from(participants.children, renderedText), [
        'From: Alice <alice@example.test>',
        'To: Bob <bob@example.test>, other@example.test',
        'Cc: Carol <carol@example.test>',
    ]);
    assert.deepEqual(
        Array.from(message.children[1].children, (child) => child.tagName),
        ['DIV'],
    );
    const bodyRow = message.children[0].children[0].children[3];
    const actions = bodyRow.children[1];
    assert.deepEqual(
        Array.from(actions.children, (child) => child.tagName),
        ['BUTTON', 'BUTTON'],
    );
    assert.equal(actions.children[0].children[0].tagName, 'SVG');
    assert.equal(actions.children[1].children[0].tagName, 'SVG');
    assert.equal(actions.children[0].children[1].textContent, 'Headers');
    assert.equal(actions.children[1].children[1].textContent, 'Delete');
    const headerDialog = thread.children[1].children[0].children[0].children[1];
    assert.equal(headerDialog.open, false);
    actions.children[0].listeners.click();
    assert.equal(headerDialog.open, true);
    assert.equal(headerDialog.children[1].open, true);
    headerDialog.children[2].listeners.click();
    assert.equal(headerDialog.open, false);
});

test('activates recipient views from individual To and Cc addresses without opening messages', () => {
    const { run, nodes } = reader();
    run(recipientFixture);
    const participants = run<TestElement>(`renderParticipants({
        ID: 'a', Created: '2026-01-01T00:00:00Z',
        From: { Address: 'sender@example.test' },
        To: [{ Address: 'bob@example.test' }, { Name: 'Alice', Address: ' Alice@Example.Test ' }],
        Cc: [{ Address: 'bob@example.test' }]
    })`);
    assert.equal(participants.children[0].children[0].tagName, 'BUTTON');
    const aliceMenu = participants.children[1].children[4];
    const alice = aliceMenu.children[0];
    assert.equal(alice.tagName, 'BUTTON');
    assert.equal(alice.textContent, 'View as alice@example.test');
    assert.equal(
        participants.children[1].children[3].children[1].textContent,
        'Alice < Alice@Example.Test >',
    );
    assert.equal(
        participants.children[1].children[3].children[2].tagName,
        'SVG',
    );
    let prevented = 0;
    const event = {
        preventDefault: () => {
            prevented++;
        },
    };
    participants.children[1].children[3].listeners.click(event);
    assert.equal(nodes.get('#recipient').value, '');
    assert.equal(aliceMenu.open, true);
    alice.listeners.click(event);
    assert.equal(nodes.get('#recipient').value, 'alice@example.test');
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ),
        ['root', 'reply'],
    );
    participants.children[2].children[1].children[0].listeners.click(event);
    assert.equal(nodes.get('#recipient').value, 'bob@example.test');
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ),
        ['hidden'],
    );
    nodes.get('#recipient').disabled = true;
    alice.listeners.click(event);
    assert.equal(nodes.get('#recipient').value, 'bob@example.test');
    assert.equal(prevented, 4);
    nodes.get('#recipient').disabled = false;
    nodes.get('#clear-recipient').listeners.click();
    assert.equal(nodes.get('#recipient').value, '');
    assert.equal(run('threads.flat().length'), 3);
    assert.equal(run("document.querySelector('#recipient-view').hidden"), true);
});

test('omits empty address rows from the summary', () => {
    const { run } = reader();
    const participants = run<TestElement>(`renderParticipants({
        ID: 'a', Created: '2026-01-01T00:00:00Z',
        From: { Address: 'alice@example.test' }, To: [], Cc: null
    })`);
    assert.deepEqual(Array.from(participants.children, renderedText), [
        'From: alice@example.test',
    ]);
    const empty = run<TestElement>(
        "renderParticipants({ ID: 'empty', Created: '2026-01-01T00:00:00Z' })",
    );
    assert.equal(empty.children.length, 0);
});

test('keeps headers collapsed and displays repeated values and HTML-like content as plain text', () => {
    const { run, requests } = reader();
    run(`headersByMessage.set('a', {
        'Message-ID': ['<a@example.test>'],
        Received: ['by first.example.test', 'by second.example.test'],
        Subject: ['<script>alert("header")</script>']
    })`);
    const headers = run<TestElement>("renderHeaders({ ID: 'a' })");
    assert.equal(headers.tagName, 'DETAILS');
    assert.equal(headers.open, false);
    assert.equal(headers.children[0].textContent, 'Headers');
    assert.equal(headers.children[1].tagName, 'PRE');
    assert.equal(
        headers.children[1].textContent,
        'Message-ID: <a@example.test>\nReceived: by first.example.test\nReceived: by second.example.test\nSubject: <script>alert("header")</script>',
    );
    assert.equal(
        requests.length,
        0,
        'Reuses the headers already loaded for threading',
    );
});

test('shows a collapsed empty-state disclosure when no headers are available', () => {
    const { run } = reader();
    const headers = run<TestElement>("renderHeaders({ ID: 'missing' })");
    assert.equal(headers.open, false);
    assert.equal(headers.children[1].textContent, 'No headers available.');
});

test('offers the Mailpit web URL as the initial setting', () => {
    const { nodes, requests } = reader();
    assert.equal(nodes.get('#mailpit-url').value, 'http://localhost:8025/');
    assert.equal(nodes.get('#connection-settings').open, true);
    assert.equal(requests.length, 0);
});

test('derives the API URL from the Mailpit URL while preserving a path prefix', () => {
    const { run } = reader();
    for (const [value, mailpit, api] of [
        [
            'http://localhost:8025',
            'http://localhost:8025/',
            'http://localhost:8025/api/v1/',
        ],
        [
            ' https://mail.example.test/mailpit ',
            'https://mail.example.test/mailpit/',
            'https://mail.example.test/mailpit/api/v1/',
        ],
    ]) {
        assert.equal(
            run(`connectionFor(${JSON.stringify(value)}).mailpitUrl.href`),
            mailpit,
        );
        assert.equal(
            run(`connectionFor(${JSON.stringify(value)}).apiUrl.href`),
            api,
        );
    }
});

test('saves and restores the Mailpit URL, and uses it for Open Mailpit', () => {
    const storage = new Map();
    const { nodes, requests } = reader(storage);
    nodes.get('#mailpit-url').value = 'https://mail.example.test/mailpit';
    nodes.get('#connection-form').listeners.submit({ preventDefault() {} });
    assert.equal(
        storage.get('mailpit-reader.mailpit-url'),
        'https://mail.example.test/mailpit/',
    );
    assert.equal(storage.has('mailpit-reader.api-url'), false);
    assert.equal(
        nodes.get('#open-mailpit').href,
        'https://mail.example.test/mailpit/',
    );
    assert.equal(
        requests[0].url,
        'https://mail.example.test/mailpit/api/v1/messages?limit=100&start=0',
    );
    nodes.get('#settings').listeners.click();
    assert.equal(
        nodes.get('#mailpit-url').value,
        'https://mail.example.test/mailpit/',
    );
    const reloaded = reader(storage);
    assert.equal(reloaded.requests[0].url, requests[0].url);
    assert.equal(
        reloaded.nodes.get('#open-mailpit').href,
        nodes.get('#open-mailpit').href,
    );
});

test('does not read the old API URL preference', () => {
    const { nodes, requests } = reader(
        new Map([
            ['mailpit-reader.api-url', 'https://old.example.test/api/v1/'],
        ]),
    );
    assert.equal(requests.length, 0);
    assert.equal(nodes.get('#mailpit-url').value, 'http://localhost:8025/');
    assert.equal(nodes.get('#connection-settings').open, true);
});

test('rejects invalid Mailpit URLs without saving or connecting', () => {
    const storage = new Map();
    const { nodes, requests } = reader(storage);
    for (const value of [
        'file:///tmp/mailpit',
        'https://user:pass@mail.example.test/',
        'https://mail.example.test/?query=1',
        'https://mail.example.test/#fragment',
        'invalid',
    ]) {
        nodes.get('#mailpit-url').value = value;
        nodes.get('#connection-form').listeners.submit({ preventDefault() {} });
        assert.match(
            nodes.get('#settings-error').textContent,
            /valid HTTP or HTTPS Mailpit URL/,
        );
    }
    assert.equal(storage.size, 0);
    assert.equal(requests.length, 0);
    assert.equal(nodes.get('#connection-settings').open, true);
});

test('shares body requests between search and display, then reuses cached text', async () => {
    const { run, requests } = reader();
    const first = run<Promise<string>>("messageBody({ ID: 'a' })");
    const second = run("messageBody({ ID: 'a' })");
    assert.equal(requests.length, 1);
    requests[0].resolve(response('Searchable text'));
    assert.equal(await first, 'Searchable text');
    assert.equal(await second, 'Searchable text');
    assert.equal(await run("messageBody({ ID: 'a' })"), 'Searchable text');
    assert.equal(requests.length, 1);
});

test('retries failed body requests', async () => {
    const { run, requests } = reader();
    const first = run<Promise<string>>("messageBody({ ID: 'a' })");
    requests[0].reject(new Error('Offline'));
    await assert.rejects(first, /Offline/);
    const retry = run("messageBody({ ID: 'a' })");
    assert.equal(requests.length, 2);
    requests[1].resolve(response('Recovered'));
    assert.equal(await retry, 'Recovered');
});

test('discards old body responses after changing the connection', async () => {
    const { run, requests } = reader();
    const old = run("messageBody({ ID: 'a' })");
    run("connect(connectionFor('https://second.test/'))");
    assert.equal(requests[0].options.signal?.aborted, true);
    requests[0].resolve(response('Old server text'));
    await old;
    assert.equal(run('bodiesByMessage.size'), 0);
});

test('debounces input and stops scheduling body requests after clearing the search', async () => {
    const { run, requests, nodes, timers } = reader();
    run(
        "inboxThreads = Array.from({length: 8}, (_, id) => [{ID: String(id), Subject: 'Topic'}]); threads = inboxThreads;",
    );
    nodes.get('#search').value = 'body';
    run('searchThreads()');
    run('searchThreads()');
    assert.equal(timers.size, 1);
    const pending = [...timers.values()][0]();
    assert.equal(requests.length, 6, 'Limits body requests to six at a time');
    nodes.get('#search').value = '';
    run('searchThreads()');
    for (const request of requests) {
        request.resolve(response('body text'));
    }
    await pending;
    assert.equal(
        requests.length,
        6,
        'Does not fetch the next batch for a cancelled search',
    );
    assert.equal(run('bodySearch'), undefined);
    assert.doesNotMatch(nodes.get('#status').textContent ?? '', /Searching/);
});

test('shows body matches and reports incomplete search results on a partial failure', async () => {
    const { run, requests, nodes, timers } = reader();
    run(
        "inboxThreads = [[{ID:'a', Subject:'Topic'}], [{ID:'b', Subject:'Other'}]]; threads = inboxThreads;",
    );
    nodes.get('#search').value = 'body-only';
    run('searchThreads()');
    assert.match(nodes.get('#status').textContent, /Searching message bodies/);
    const pending = [...timers.values()][0]();
    requests[0].resolve(response('A body-only match'));
    requests[1].reject(new Error('Offline'));
    await pending;
    assert.match(
        nodes.get('#status').textContent,
        /^1 thread.*could not be searched/,
    );
    assert.equal(nodes.get('#threads').children[0].children.length, 1);
});

test('consumes an outside dismissal click before it can toggle a message', () => {
    const { run } = reader();
    run(`
        const menu = document.querySelector('.recipient-menu:popover-open');
        menu.open = true;
        menu.matches = () => menu.open;
        let prevented = false;
        let stopped = false;
        const click = {
            preventDefault() { prevented = true; },
            stopPropagation() { stopped = true; }
        };
        // Capture pointerdown before native popover light dismissal runs.
        captureMenuPointerDown({ composedPath: () => [] });
        menu.open = false;
        captureMenuClick(click);
    `);
    assert.equal(run('prevented'), true);
    assert.equal(run('stopped'), true);
    run('prevented = false; stopped = false; captureMenuClick(click);');
    assert.equal(run('prevented'), false);
    assert.equal(run('stopped'), false);
    run(`
        menu.open = true;
        captureMenuPointerDown({ composedPath: () => [menu] });
        captureMenuClick(click);
    `);
    assert.equal(run('prevented'), false);
    assert.equal(run('stopped'), false);
    assert.equal(run('menu.open'), true);
});

test('copies the bare recipient address and reports clipboard failures', async () => {
    const { run, nodes } = reader();
    run(`
        let copiedAddress = '';
        navigator.clipboard.writeText = async (text) => { copiedAddress = text; };
        const copyParticipants = renderParticipants({
            ID: 'copy', Created: '2026-01-01T00:00:00Z',
            To: [{ Name: 'Alice', Address: ' Alice@Example.Test ' }]
        });
        const copyMenu = copyParticipants.children[0].children[1];
        const copyAction = copyMenu.children[1];
        copyMenu.open = true;
    `);
    assert.equal(run('copyAction.textContent'), 'Copy address');
    await run('copyAction.listeners.click({ preventDefault() {} })');
    assert.equal(run('copiedAddress'), 'Alice@Example.Test');
    assert.equal(run('copyMenu.open'), false);
    assert.equal(nodes.get('#toast').textContent, 'Address copied');
    run("document.querySelector('#toast').textContent = '';");
    assert.equal(nodes.get('#recipient').value, '');
    run(
        "copyMenu.open = true; navigator.clipboard.writeText = async () => { throw new Error('denied'); };",
    );
    await run('copyAction.listeners.click({ preventDefault() {} })');
    assert.equal(
        run('copyMenu.children[2].textContent'),
        'Could not copy the address.',
    );
    assert.equal(run('copyMenu.open'), true);
    assert.equal(nodes.get('#toast').textContent, '');
    assert.equal(nodes.get('#recipient').value, '');
});

test('offers View as and copy actions for From addresses too', async () => {
    const { run, nodes } = reader();
    run(recipientFixture);
    run(`
        let copiedSender = '';
        navigator.clipboard.writeText = async (text) => { copiedSender = text; };
        const senderParticipants = renderParticipants({
            ID: 'sender', Created: '2026-01-01T00:00:00Z',
            From: { Name: 'Bob', Address: 'bob@example.test' }
        });
        const senderMenu = senderParticipants.children[0].children[1];
    `);
    assert.equal(
        run('senderMenu.children[0].textContent'),
        'View as bob@example.test',
    );
    assert.equal(run('senderMenu.children[1].textContent'), 'Copy address');
    await run('senderMenu.children[1].listeners.click({preventDefault() {}})');
    assert.equal(run('copiedSender'), 'bob@example.test');
    run('senderMenu.children[0].listeners.click({preventDefault() {}})');
    assert.equal(nodes.get('#recipient').value, 'bob@example.test');
    assert.deepEqual(
        Array.from(
            run<MailpitMessage[]>('threads.flat()'),
            (message) => message.ID,
        ),
        ['hidden'],
    );
});

test('hides the copy toast automatically and restarts its timeout on another copy', async () => {
    const { run, nodes, timers } = reader();
    run("showToast('Address copied')");
    assert.equal(nodes.get('#toast').textContent, 'Address copied');
    const firstTimer = run<number>('toastTimer');
    run("showToast('Address copied')");
    assert.equal(timers.has(firstTimer), false);
    assert.equal(nodes.get('#toast').textContent, 'Address copied');
    await timers.get(run<number>('toastTimer'))!();
    assert.equal(nodes.get('#toast').textContent, '');
    assert.equal(run('toastTimer'), undefined);
});

test('marks only the current View as address in address menus', () => {
    const { run, nodes } = reader();
    run(recipientFixture);
    nodes.get('#recipient').value = 'alice@example.test';
    run(`
        updateThreadMode();
        const selectedParticipants = renderParticipants({
            ID: 'selected', Created: '2026-01-01T00:00:00Z',
            To: [{Address: 'Alice@Example.Test'}, {Address: 'bob@example.test'}]
        });
        const selectedAction = selectedParticipants.children[0].children[1].children[0];
        const otherAction = selectedParticipants.children[0].children[4].children[0];
    `);
    assert.equal(run('selectedAction.children[0].tagName'), 'SVG');
    assert.equal(run('selectedAction.children[1].textContent'), 'Viewing');
    assert.equal(run('otherAction.children.length'), 0);
    assert.equal(
        run('selectedAction.textContent'),
        'Clear View as alice@example.test',
    );
    assert.equal(run('otherAction.textContent'), 'View as bob@example.test');
    run('selectedAction.listeners.click({preventDefault() {}})');
    assert.equal(nodes.get('#recipient').value, '');
    assert.equal(run('threads.flat().length'), 3);
    assert.equal(run("document.querySelector('#recipient-view').hidden"), true);
    const action = run<TestElement>(`renderParticipants({
        ID: 'cleared', Created: '2026-01-01T00:00:00Z',
        To: [{Address: 'alice@example.test'}]
    }).children[0].children[1].children[0]`);
    assert.equal(action.children.length, 0);
});

test('stops loading at 500 messages and excludes older cached headers', async () => {
    const { run, requests, nodes } = reader();
    run(`
        const cappedMessages = Array.from({length: 501}, (_, i) => ({
            ID: String(i), MessageID: '<' + i + '@example.test>',
            Created: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString()
        }));
        for (const message of cappedMessages) headersByMessage.set(message.ID, {});
    `);
    const loading = run<Promise<void>>('loadInbox()');
    for (let page = 0; page < 5; page++) {
        assert.equal(requests.length, page + 1);
        assert.ok(
            requests[page].url.endsWith(
                `messages?limit=100&start=${page * 100}`,
            ),
        );
        requests[page].resolve({
            ok: true,
            json: async () => ({
                total: 501,
                messages: run<MailpitMessage[]>(
                    `cappedMessages.slice(${page * 100}, ${(page + 1) * 100})`,
                ),
            }),
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await loading;
    assert.equal(requests.length, 5);
    assert.equal(run('inboxThreads.flat().length'), 500);
    assert.equal(run("headersByMessage.has('500')"), false);
    assert.equal(nodes.get('#inbox-limit').hidden, false);
    const reloading = run<Promise<void>>('loadInbox()');
    requests[5].resolve({
        ok: true,
        json: async () => ({
            total: 1,
            messages: run('cappedMessages.slice(0, 1)'),
        }),
    });
    await reloading;
    assert.equal(run('inboxThreads.flat().length'), 1);
    assert.equal(nodes.get('#inbox-limit').hidden, true);
});

test('shows threading warnings in the collapsed message summary', () => {
    const { run } = reader();
    const warning = run<TestElement>(`
        headersByMessage.set('warning', {
            'In-Reply-To': ['<parent@example.test>'],
            References: ['<other@example.test>']
        });
        const warningMessage = {ID: 'warning', Created: '2026-01-01T00:00:00Z'};
        renderThread([warningMessage], getThreadWarnings([warningMessage], headersByMessage))
            .children[1].children[0].children[0].children[0].children[0].children[0].children[3]
    `);
    assert.match(warning.textContent, /Thread header warning:.*does not match/);
});

test('gives addresses stable symmetric identicons without using their display names', () => {
    const { run } = reader();
    const first = run<TestElement>("addressIcon('Alice@Example.Test')");
    const same = run<TestElement>("addressIcon(' alice@example.test ')");
    const other = run<TestElement>("addressIcon('bob@example.test')");
    const fingerprint = (icon: TestElement) => ({
        color: icon.style.color,
        cells: Array.from(icon.children, (cell) => cell.className),
    });
    assert.deepEqual(fingerprint(first), fingerprint(same));
    assert.notDeepEqual(fingerprint(first), fingerprint(other));
    assert.equal(first.children.length, 25);
    for (let row = 0; row < 5; row++) {
        for (let column = 0; column < 5; column++) {
            assert.equal(
                first.children[row * 5 + column].className,
                first.children[row * 5 + 4 - column].className,
            );
        }
    }
    for (const field of ['From', 'To', 'Cc']) {
        const participant = run<TestElement>(`renderParticipants({
            ID: 'icon', Created: '2026-01-01T00:00:00Z',
            [${JSON.stringify(field)}]: ${field === 'From' ? "{Address:'alice@example.test',Name:'Different name'}" : "[{Address:'alice@example.test'}]"}
        }).children[0].children[0].children[0]`);
        assert.deepEqual(fingerprint(participant), fingerprint(first));
    }
});

test('renders a plain-text preview of at most five source lines from the body cache', () => {
    const { run } = reader();
    assert.equal(run("bodyPreview('  \\r\\n  ' )"), 'No plain-text body.');
    run(
        `bodiesByMessage.set('preview', ${JSON.stringify('first\r\nsecond\r\n<script>third</script>\r\nfourth\r\nfifth\r\nsixth')})`,
    );
    const preview = run<TestElement>(`renderThread([{
        ID: 'preview', Created: '2026-01-01T00:00:00Z'
    }]).children[1].children[0].children[0].children[0].children[0].children[0].children[3].children[0]`);
    assert.equal(
        preview.textContent,
        'first\nsecond\n<script>third</script>\nfourth\nfifth',
    );
    assert.equal(preview.children.length, 0);
});

test('loads previews four at a time, reuses requests, and skips removed messages', async () => {
    const { run, requests } = reader();
    run(`
        const previews = Array.from({length: 6}, (_, index) => {
            const preview = document.createElement('span');
            preview.isConnected = true;
            preview.dataset.messageId = 'preview-' + index;
            return preview;
        });
        previewQueue = [...previews];
        loadPreviews();
    `);
    assert.equal(requests.length, 4);
    const shared = run<Promise<string>>("messageBody({ID:'preview-0'})");
    assert.equal(requests.length, 4);
    run('previews[4].isConnected = false');
    requests[0].resolve(response('one\ntwo\nthree\nfour'));
    await shared;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(run('previews[0].textContent'), 'one\ntwo\nthree\nfour');
    assert.equal(requests.length, 5);
    assert.ok(requests[4].url.endsWith('/message/preview-5'));
    run('previews[1].isConnected = false');
    requests[1].resolve(response('detached'));
    requests[2].reject(new Error('failed'));
    requests[3].resolve(response(''));
    requests[4].resolve(response('last'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(run('previews[1].textContent'), '');
    assert.match(
        run<string>('previews[2].textContent'),
        /Could not load preview/,
    );
    assert.equal(run('previews[3].textContent'), 'No plain-text body.');
    assert.equal(run('activePreviews'), 0);
});

test('closes the opened body on ordinary clicks while preserving links and text selection', () => {
    const { run } = reader();
    run(`
        const bodyThread = renderThread([{ID:'click-body', Created:'2026-01-01T00:00:00Z'}]);
        const bodyDisclosure = bodyThread.children[1].children[0].children[0].children[0];
        const bodyContent = bodyDisclosure.children[1].children[0];
        bodyDisclosure.open = true;
        expandedMessageIds.add('click-body');
        const bodyClick = {button:0, composedPath:() => [{tagName:'PRE'}, bodyContent]};
        bodyContent.listeners.click({...bodyClick, composedPath:() => [{tagName:'SPAN'}, {tagName:'A'}, bodyContent]});
    `);
    assert.equal(run('bodyDisclosure.open'), true);
    assert.equal(run("expandedMessageIds.has('click-body')"), true);
    run(`
        window.getSelection = () => ({isCollapsed:false});
        bodyContent.listeners.click(bodyClick);
    `);
    assert.equal(run('bodyDisclosure.open'), true);
    run(`
        window.getSelection = () => null;
        bodyContent.listeners.click({...bodyClick,button:1});
    `);
    assert.equal(run('bodyDisclosure.open'), true);
    run('bodyContent.listeners.click(bodyClick)');
    assert.equal(run('bodyDisclosure.open'), false);
    assert.equal(run("expandedMessageIds.has('click-body')"), false);
});

test('animates message height on opening and closing and respects reduced motion', () => {
    const { run } = reader();
    run(`
        const animatedThread = renderThread([{ID:'animated', Created:'2026-01-01T00:00:00Z'}]);
        const animatedDisclosure = animatedThread.children[1].children[0].children[0].children[0];
        const animatedSummary = animatedDisclosure.children[0];
        const animatedBody = animatedDisclosure.children[1].children[0];
        const animations = [];
        let cancelledAnimations = 0;
        animatedDisclosure.getBoundingClientRect = () => ({height:animatedDisclosure.open ? 500 : 120});
        animatedDisclosure.animate = (frames, options) => {
            animations.push({frames, options});
            return {cancel() { cancelledAnimations++; }};
        };
        window.matchMedia = () => ({matches:false});
        const animationClick = {button:0, composedPath:()=>[], preventDefault() {}};
        animatedSummary.listeners.click(animationClick);
    `);
    assert.equal(run('animatedDisclosure.open'), true);
    assert.equal(run('animations[0].frames[0].height'), '120px');
    assert.equal(run('animations[0].frames[1].height'), '500px');
    assert.equal(run('animations[0].options.duration'), 180);
    run('animatedBody.listeners.click(animationClick)');
    assert.equal(run('animatedDisclosure.open'), false);
    assert.equal(run('cancelledAnimations'), 1);
    assert.equal(run('animations[1].frames[0].height'), '500px');
    assert.equal(run('animations[1].frames[1].height'), '120px');
    run(`
        window.matchMedia = () => ({matches:true});
        animatedSummary.listeners.click(animationClick);
    `);
    assert.equal(run('animatedDisclosure.open'), true);
    assert.equal(run('animations.length'), 2);
});

test('measures cached body height before starting the opening animation', async () => {
    const { run, requests } = reader();
    run(`
        linkedText = (text) => { const pre = document.createElement('pre'); pre.textContent = text; return pre; };
        bodiesByMessage.set('cached-animation', 'Full cached body');
        const cachedThread = renderThread([{ID:'cached-animation',Created:'2026-01-01T00:00:00Z'}]);
        const cachedDisclosure = cachedThread.children[1].children[0].children[0].children[0];
        const cachedContent = cachedDisclosure.children[1].children[0];
        cachedDisclosure.isConnected = true;
        cachedDisclosure.getBoundingClientRect = () => ({height:cachedDisclosure.open ? (cachedContent.dataset.loaded ? 500 : 130) : 120});
        let cachedFrames;
        cachedDisclosure.animate = (frames) => { cachedFrames = frames; return {cancel() {}}; };
        cachedDisclosure.children[0].listeners.click({composedPath:()=>[],preventDefault() {}});
    `);
    assert.equal(run('cachedFrames[1].height'), '500px');
    assert.equal(
        run('cachedContent.children[0].textContent'),
        'Full cached body',
    );
    await run('cachedDisclosure.listeners.toggle()');
    assert.equal(requests.length, 0);
    assert.equal(
        run('cachedContent.children[0].textContent'),
        'Full cached body',
    );
});

test('retargets the animation when an uncached body arrives', async () => {
    const { run, requests } = reader();
    run(`
        linkedText = (text) => { const pre = document.createElement('pre'); pre.textContent = text; return pre; };
        const pendingThread = renderThread([{ID:'pending-animation',Created:'2026-01-01T00:00:00Z'}]);
        const pendingDisclosure = pendingThread.children[1].children[0].children[0].children[0];
        const pendingContent = pendingDisclosure.children[1].children[0];
        pendingDisclosure.isConnected = true;
        pendingDisclosure.getBoundingClientRect = () => ({height:pendingDisclosure.open ? (pendingContent.dataset.loaded ? 500 : 130) : 120});
        const pendingAnimations = [];
        pendingDisclosure.animate = (frames) => { pendingAnimations.push(frames); return {cancel() {}}; };
        pendingDisclosure.children[0].listeners.click({composedPath:()=>[],preventDefault() {}});
    `);
    const loading = run<Promise<void>>('pendingDisclosure.listeners.toggle()');
    requests[0].resolve(response('Newly loaded full body'));
    await loading;
    assert.equal(run('pendingAnimations.length'), 2);
    assert.equal(run('pendingAnimations[1][0].height'), '130px');
    assert.equal(run('pendingAnimations[1][1].height'), '500px');
    assert.equal(
        run('pendingContent.children[0].textContent'),
        'Newly loaded full body',
    );
});
