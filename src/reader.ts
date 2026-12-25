import {
    buildMessageTree,
    groupGmailThreads,
    groupThreads,
} from './threads.ts';
import { filterThreads } from './search.ts';
import type {
    Connection,
    MailpitAddress,
    MailpitDetail,
    MailpitHeaders,
    MailpitMessage,
    MailpitPage,
    MailThread,
} from './types.ts';

const list = query<HTMLOListElement>('#threads');
const status = query<HTMLParagraphElement>('#status');
const search = query<HTMLInputElement>('#search');
const settings = query<HTMLButtonElement>('#settings');
const settingsDialog = query<HTMLDialogElement>('#connection-settings');
const settingsForm = query<HTMLFormElement>('#connection-form');
const mailpitUrlInput = query<HTMLInputElement>('#mailpit-url');
const settingsError = query<HTMLParagraphElement>('#settings-error');
const cancelSettings = query<HTMLButtonElement>('#cancel-settings');
const openMailpit = query<HTMLAnchorElement>('#open-mailpit');
const mailpitUrlPreference = 'mailpit-reader.mailpit-url';
const defaultMailpitUrl = 'http://localhost:8025/';
const gmailMode = query<HTMLInputElement>('#gmail-mode');
const gmailModePreference = 'mailpit-reader.gmail-mode';
const deleteStatus = query<HTMLParagraphElement>('#delete-status');
const headersByMessage = new Map<string, MailpitHeaders>();
const bodiesByMessage = new Map<string, string>();
const bodyRequestsByMessage = new Map<string, Promise<string>>();
const expandedMessageIds = new Set<string>();
const dateFormat = new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
});
let inboxThreads: MailThread[] = [];
let threads: MailThread[] = [];
let loadError = false;
let connection: Connection | undefined;
let inboxLoad: AbortController | undefined;
let deletingMessages = false;
let bodyController = new AbortController();
let bodySearch: AbortController | undefined;
let bodySearchTimer: ReturnType<typeof setTimeout> | undefined;
let bodySearchError = false;

function query<T extends HTMLElement>(selector: string): T {
    const node = document.querySelector<T>(selector);
    if (!node) {
        throw new Error(`Missing element: ${selector}`);
    }
    return node;
}

function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) {
        node.textContent = text;
    }
    if (className) {
        node.className = className;
    }
    return node;
}

function api<T>(
    path: string,
    allowMissing?: false,
    signal?: AbortSignal,
): Promise<T>;
function api<T>(
    path: string,
    allowMissing: true,
    signal?: AbortSignal,
): Promise<T | null>;
async function api<T>(
    path: string,
    allowMissing = false,
    signal?: AbortSignal,
): Promise<T | null> {
    if (!connection) {
        throw new Error('Set the Mailpit URL before requesting messages.');
    }
    const response = await fetch(new URL(path, connection.apiUrl), {
        cache: 'no-store',
        signal,
    });
    if (allowMissing && response.status === 404) {
        return null;
    }
    if (!response.ok) {
        throw new Error('Mailpit HTTP ' + response.status);
    }
    return response.json() as Promise<T>;
}

function httpUrl(value: string): URL {
    const url = new URL(value);
    if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
    ) {
        throw new Error(
            'Enter an HTTP or HTTPS URL without credentials, query parameters, or a fragment.',
        );
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/';
    return url;
}

function connectionFor(value: string): Connection {
    const mailpitUrl = httpUrl(value.trim());
    const apiUrl = new URL('api/v1/', mailpitUrl);
    return { apiUrl, mailpitUrl };
}

function openSettings() {
    mailpitUrlInput.value = connection?.mailpitUrl.href ?? defaultMailpitUrl;
    cancelSettings.hidden = !connection;
    settingsError.textContent = '';
    settingsDialog.showModal();
}

function connect(next: Connection): void {
    clearTimeout(bodySearchTimer);
    bodySearch?.abort();
    bodySearch = undefined;
    bodySearchError = false;
    bodyController.abort();
    bodyController = new AbortController();
    bodyRequestsByMessage.clear();
    connection = next;
    openMailpit.href = connection.mailpitUrl.href;
    openMailpit.hidden = false;
    inboxThreads = [];
    threads = [];
    headersByMessage.clear();
    bodiesByMessage.clear();
    expandedMessageIds.clear();
    deleteStatus.textContent = '';
    list.replaceChildren();
    loadInbox();
}

async function messageBody(
    message: Pick<MailpitMessage, 'ID'>,
): Promise<string> {
    const cached = bodiesByMessage.get(message.ID);
    if (cached !== undefined) {
        return cached;
    }
    const pending = bodyRequestsByMessage.get(message.ID);
    if (pending) {
        return pending;
    }
    const request = api<MailpitDetail>(
        'message/' + encodeURIComponent(message.ID),
        false,
        bodyController.signal,
    )
        .then((detail) => {
            const text = detail.Text ?? '';
            if (bodyRequestsByMessage.get(message.ID) === request) {
                bodiesByMessage.set(message.ID, text);
            }
            return text;
        })
        .finally(() => {
            if (bodyRequestsByMessage.get(message.ID) === request) {
                bodyRequestsByMessage.delete(message.ID);
            }
        });
    bodyRequestsByMessage.set(message.ID, request);
    return request;
}

function searchThreads() {
    clearTimeout(bodySearchTimer);
    bodySearch?.abort();
    bodySearch = undefined;
    bodySearchError = false;
    if (connection && !inboxLoad && search.value.trim()) {
        const controller = new AbortController();
        bodySearch = controller;
        bodySearchTimer = setTimeout(() => searchBodies(controller), 200);
    }
    renderList();
}

async function searchBodies(controller: AbortController): Promise<void> {
    const missing = inboxThreads
        .flat()
        .filter((message) => !bodiesByMessage.has(message.ID));
    let failed = false;
    for (let index = 0; index < missing.length; index += 6) {
        if (controller.signal.aborted) {
            return;
        }
        const results = await Promise.allSettled(
            missing.slice(index, index + 6).map(messageBody),
        );
        if (controller.signal.aborted) {
            return;
        }
        if (results.some((result) => result.status === 'rejected')) {
            failed = true;
        }
        renderList();
    }
    if (controller.signal.aborted) {
        return;
    }
    bodySearch = undefined;
    bodySearchError = failed;
    renderList();
}

function initializeConnection() {
    settings.disabled = false;
    try {
        const stored = localStorage.getItem(mailpitUrlPreference);
        if (stored) {
            connect(connectionFor(stored));
            return;
        }
    } catch {
        // Missing or invalid browser settings require a URL for this session.
    }
    status.textContent = 'Set the Mailpit URL to load messages.';
    openSettings();
}

function addresses(
    values: (MailpitAddress | null | undefined)[] | null = [],
): string {
    return (values ?? [])
        .flatMap((address) =>
            address
                ? [
                      address.Name
                          ? `${address.Name} <${address.Address}>`
                          : address.Address,
                  ]
                : [],
        )
        .join(', ');
}

function subject(message: MailpitMessage): string {
    return message.Subject || '(No subject)';
}

function countLabel(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function dateOf(message: MailpitMessage | undefined): string {
    if (!message) {
        return '';
    }
    const date = new Date(message.Created);
    return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
}

function linkedText(text: string): HTMLPreElement {
    const body = element('pre');
    let offset = 0;
    for (const match of text.matchAll(
        /https?:\/\/[^\s<>"'「」『』【】（）、。]+/gi,
    )) {
        let value = match[0].replace(/[.,;:!?]+$/, '');
        for (const [opening, closing] of [
            ['(', ')'],
            ['[', ']'],
            ['{', '}'],
        ]) {
            while (
                value.endsWith(closing) &&
                value.split(closing).length > value.split(opening).length
            ) {
                value = value.slice(0, -1);
            }
        }
        let url;
        try {
            url = new URL(value);
        } catch {
            continue;
        }
        const link = element('a', value);
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        body.append(text.slice(offset, match.index), link);
        offset = match.index + value.length;
    }
    body.append(text.slice(offset));
    return body;
}

async function deleteMessages(
    targets: MailpitMessage[],
    button: HTMLButtonElement,
    confirmation: string,
): Promise<void> {
    if (
        !connection ||
        inboxLoad ||
        deletingMessages ||
        !window.confirm(confirmation)
    ) {
        return;
    }

    deletingMessages = true;
    settings.disabled = true;
    button.disabled = true;
    deleteStatus.textContent = 'Deleting messages…';
    const deleted = new Set<string>();
    try {
        for (const message of targets) {
            try {
                if (!/^[A-Za-z0-9_-]+$/.test(message.ID ?? '')) {
                    continue;
                }
                const options: RequestInit = {
                    method: 'DELETE',
                    redirect: 'error',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ IDs: [message.ID] }),
                };
                const target = new URL('messages', connection.apiUrl);
                const response = await fetch(target, options);
                if (response.ok) {
                    deleted.add(message.ID);
                }
            } catch {
                // A failed request must not prevent attempts to delete the remaining messages.
            }
        }

        if (deleted.size) {
            for (const id of deleted) {
                headersByMessage.delete(id);
                bodiesByMessage.delete(id);
                bodyRequestsByMessage.delete(id);
                expandedMessageIds.delete(id);
            }
            const remaining = inboxThreads
                .flat()
                .filter((item) => !deleted.has(item.ID));
            inboxThreads = groupThreads(remaining, headersByMessage);
            updateThreadMode();
        }
        deleteStatus.textContent =
            deleted.size === targets.length
                ? `Deleted ${countLabel(deleted.size, 'message')}.`
                : deleted.size
                  ? `Deleted ${countLabel(deleted.size, 'message')}. Could not delete ${countLabel(targets.length - deleted.size, 'message')}.`
                  : 'Could not delete the selected messages.';
    } finally {
        deletingMessages = false;
        settings.disabled = false;
        button.disabled = false;
    }
}

function renderParticipants(message: MailpitMessage): HTMLSpanElement {
    const participants = element('span', undefined, 'message-participants');
    const fields: [string, string][] = [
        ['From', addresses([message.From])],
        ['To', addresses(message.To)],
        ['Cc', addresses(message.Cc)],
    ];
    for (const [label, value] of fields) {
        if (value) {
            participants.append(
                element('span', `${label}: ${value}`, 'message-address'),
            );
        }
    }
    return participants;
}

function renderHeaders(
    message: Pick<MailpitMessage, 'ID'>,
): HTMLDetailsElement {
    const disclosure = element('details', undefined, 'message-headers');
    disclosure.append(element('summary', 'Headers'));
    const headers = headersByMessage.get(message.ID) ?? {};
    const text = Object.entries(headers)
        .flatMap(([name, values]) => values.map((value) => `${name}: ${value}`))
        .join('\n');
    disclosure.append(
        text ? element('pre', text) : element('p', 'No headers available.'),
    );
    return disclosure;
}

function renderThread(thread: MailThread): HTMLLIElement {
    const item = element('li', undefined, 'thread');
    const heading = element('h2', subject(thread[0]));
    const info = element('div', undefined, 'thread-info');
    info.append(
        heading,
        element(
            'p',
            `${countLabel(thread.length, 'message')} · ${dateOf(thread.at(-1))}`,
            'thread-meta',
        ),
    );
    const removeThread = element('button', 'Delete thread', 'thread-delete');
    removeThread.type = 'button';
    removeThread.addEventListener('click', () => {
        deleteMessages(
            thread,
            removeThread,
            `Delete ${countLabel(thread.length, 'message')} in this thread from Mailpit?`,
        );
    });
    const header = element('div', undefined, 'thread-heading');
    header.append(info, removeThread);
    const messages = element('ul', undefined, 'messages');
    messages.setAttribute('aria-label', 'Messages and replies');
    item.append(header, messages);

    const pending = buildMessageTree(thread, headersByMessage)
        .map((node) => ({ node, container: messages }))
        .reverse();
    while (pending.length) {
        const { node, container } = pending.pop()!;
        const { message } = node;
        const branch = element('li', undefined, 'message-branch');
        const card = element('article', undefined, 'message');
        const disclosure = element('details');
        disclosure.dataset.messageId = message.ID;
        const summary = element('summary', undefined, 'message-summary');
        const row = element('span', undefined, 'message-row');
        row.append(
            element('span', subject(message), 'message-subject'),
            renderParticipants(message),
            element('time', dateOf(message)),
        );
        summary.append(row);
        const details = element('div', undefined, 'message-detail');
        const content = element('div', undefined, 'message-content');
        const remove = element('button', 'Delete message', 'message-delete');
        remove.type = 'button';
        remove.setAttribute(
            'aria-label',
            `Delete message: ${subject(message)}`,
        );
        remove.addEventListener('click', () =>
            deleteMessages(
                [message],
                remove,
                'Delete this message from Mailpit?',
            ),
        );
        details.append(renderHeaders(message), content, remove);
        disclosure.append(summary, details);
        card.append(disclosure);
        branch.append(card);
        container.append(branch);
        if (node.children.length) {
            const replies = element('ul', undefined, 'message-replies');
            replies.setAttribute(
                'aria-label',
                `Replies to ${subject(message)}`,
            );
            branch.append(replies);
            for (const child of [...node.children].reverse()) {
                pending.push({ node: child, container: replies });
            }
        }

        async function showBody() {
            if (!disclosure.isConnected) {
                return;
            }
            if (!disclosure.open) {
                expandedMessageIds.delete(message.ID);
                return;
            }
            expandedMessageIds.add(message.ID);
            if (content.dataset.loaded) {
                return;
            }
            content.dataset.loaded = 'true';
            content.textContent = 'Loading message…';
            const currentConnection = connection;
            try {
                const text = await messageBody(message);
                if (connection !== currentConnection) {
                    return;
                }
                content.replaceChildren(
                    text
                        ? linkedText(text)
                        : element(
                              'p',
                              'This message has no plain-text body. Open Mailpit to view HTML or attachments.',
                          ),
                );
            } catch {
                delete content.dataset.loaded;
                content.textContent =
                    'Could not load the message. Close and reopen it to try again.';
            }
        }

        disclosure.addEventListener('toggle', showBody);
        if (expandedMessageIds.has(message.ID)) {
            disclosure.open = true;
        }
    }
    return item;
}

function renderList() {
    const query = search.value.trim();
    const visible = filterThreads(threads, query, bodiesByMessage);

    status.textContent = loadError
        ? 'Could not load the inbox. Check the Mailpit URL and CORS settings.'
        : bodySearch
          ? `${countLabel(visible.length, 'thread')} · Searching message bodies…`
          : bodySearchError
            ? `${countLabel(visible.length, 'thread')} · Some message bodies could not be searched. Edit the search to retry.`
            : visible.length
              ? countLabel(visible.length, 'thread')
              : query
                ? 'No threads match your search.'
                : 'No messages in the inbox.';
    const items = document.createDocumentFragment();
    for (const thread of visible) {
        items.append(renderThread(thread));
    }
    list.replaceChildren(items);
}

function updateThreadMode() {
    threads = gmailMode.checked
        ? groupGmailThreads(inboxThreads)
        : inboxThreads;
    renderList();
}

async function loadInbox() {
    inboxLoad?.abort();
    const controller = new AbortController();
    inboxLoad = controller;
    const { signal } = controller;
    const nextHeaders = new Map(headersByMessage);
    search.disabled = true;
    status.textContent = 'Loading inbox…';
    try {
        const messages = new Map<string, MailpitMessage>();
        let start = 0;
        while (true) {
            const page = await api<MailpitPage>(
                'messages?limit=100&start=' + start,
                false,
                signal,
            );
            if (signal.aborted) {
                return;
            }
            const batch = page.messages ?? [];
            if (!batch.length) {
                break;
            }
            for (const message of batch) {
                messages.set(message.ID, message);
            }
            start += batch.length;
            if (start >= page.total) {
                break;
            }
        }

        for (const id of nextHeaders.keys()) {
            if (!messages.has(id)) {
                nextHeaders.delete(id);
            }
        }
        for (const id of bodiesByMessage.keys()) {
            if (!messages.has(id)) {
                bodiesByMessage.delete(id);
            }
        }
        for (const id of expandedMessageIds) {
            if (!messages.has(id)) {
                expandedMessageIds.delete(id);
            }
        }
        const newIds = [...messages.keys()].filter(
            (id) => !nextHeaders.has(id),
        );
        for (let index = 0; index < newIds.length; index += 8) {
            await Promise.all(
                newIds.slice(index, index + 8).map(async (id) => {
                    const headers = await api<MailpitHeaders>(
                        'message/' + encodeURIComponent(id) + '/headers',
                        true,
                        signal,
                    );
                    if (headers) {
                        nextHeaders.set(id, headers);
                    } else {
                        messages.delete(id);
                    }
                }),
            );
            if (signal.aborted) {
                return;
            }
        }

        headersByMessage.clear();
        for (const [id, headers] of nextHeaders) {
            headersByMessage.set(id, headers);
        }
        inboxThreads = groupThreads([...messages.values()], headersByMessage);
        loadError = false;
        threads = gmailMode.checked
            ? groupGmailThreads(inboxThreads)
            : inboxThreads;
    } catch {
        if (!signal.aborted) {
            loadError = true;
        }
    } finally {
        if (inboxLoad === controller) {
            inboxLoad = undefined;
            search.disabled = false;
            searchThreads();
        }
    }
}

search.addEventListener('input', searchThreads);
try {
    gmailMode.checked = localStorage.getItem(gmailModePreference) === 'true';
} catch {
    // The mode can still be changed when browser storage is unavailable.
}
gmailMode.addEventListener('change', () => {
    try {
        localStorage.setItem(gmailModePreference, String(gmailMode.checked));
    } catch {
        // Keep the current page usable when the preference cannot be saved.
    }
    updateThreadMode();
});
settings.addEventListener('click', openSettings);
cancelSettings.addEventListener('click', () => settingsDialog.close());
settingsDialog.addEventListener('cancel', (event) => {
    if (!connection) {
        event.preventDefault();
    }
});
settingsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    let next;
    try {
        next = connectionFor(mailpitUrlInput.value);
    } catch {
        settingsError.textContent =
            'Enter a valid HTTP or HTTPS Mailpit URL without credentials, query parameters, or a fragment.';
        return;
    }
    try {
        localStorage.setItem(mailpitUrlPreference, next.mailpitUrl.href);
    } catch {
        // Use the settings for this session if browser storage is unavailable.
    }
    settingsDialog.close();
    connect(next);
});
initializeConnection();
