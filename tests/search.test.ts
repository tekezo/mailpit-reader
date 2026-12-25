import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { filterThreads } from '../src/search.ts';
import type { MailpitMessage } from '../src/types.ts';
import {
    buildMessageTree,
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
    open: boolean;
    value: string;
    checked: boolean;
    disabled?: boolean;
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
        URL,
        Intl,
        AbortController,
        filterThreads,
        buildMessageTree,
        groupGmailThreads,
        groupThreads,
        document: {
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
    assert.deepEqual(
        Array.from(participants.children, (child) => child.textContent),
        [
            'From: Alice <alice@example.test>',
            'To: Bob <bob@example.test>, other@example.test',
            'Cc: Carol <carol@example.test>',
        ],
    );
    assert.deepEqual(
        Array.from(message.children[1].children, (child) => child.tagName),
        ['DETAILS', 'DIV', 'BUTTON'],
    );
});

test('omits empty address rows from the summary', () => {
    const { run } = reader();
    const participants = run<TestElement>(`renderParticipants({
        ID: 'a', Created: '2026-01-01T00:00:00Z',
        From: { Address: 'alice@example.test' }, To: [], Cc: null
    })`);
    assert.deepEqual(
        Array.from(participants.children, (child) => child.textContent),
        ['From: alice@example.test'],
    );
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
