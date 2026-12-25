import {
    Check,
    ChevronDown,
    FileText,
    Trash2,
    createElement as createIcon,
} from 'lucide';
import {
    buildMessageTree,
    getThreadWarnings,
    groupGmailThreads,
    groupThreads,
} from './threads.ts';
import { filterThreads } from './search.ts';
import { filterMessagesByRecipient } from './recipients.ts';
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
const maxMessages = 500;
const status = query<HTMLParagraphElement>('#status');
const search = query<HTMLInputElement>('#search');
const recipient = query<HTMLInputElement>('#recipient');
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
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showToast(message: string): void {
    clearTimeout(toastTimer);
    const toast = query<HTMLElement>('#toast');
    toast.textContent = message;
    toastTimer = setTimeout(() => {
        toast.textContent = '';
        toastTimer = undefined;
    }, 3000);
}

let dismissingRecipientMenu: HTMLElement | null = null;

function captureMenuPointerDown(event: PointerEvent): void {
    const menu = document.querySelector<HTMLElement>(
        '.recipient-menu:popover-open',
    );
    dismissingRecipientMenu =
        menu && !event.composedPath().includes(menu) ? menu : null;
}

function captureMenuClick(event: MouseEvent): void {
    if (!dismissingRecipientMenu) {
        return;
    }
    const menu = dismissingRecipientMenu;
    dismissingRecipientMenu = null;
    event.preventDefault();
    event.stopPropagation();
    if (menu.matches(':popover-open')) {
        menu.hidePopover();
    }
}

document.addEventListener('pointerdown', captureMenuPointerDown, true);
document.addEventListener('click', captureMenuClick, true);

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
    previewObserver?.disconnect();
    previewQueue = [];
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
    query<HTMLElement>('#inbox-limit').hidden = true;
    inboxThreads = [];
    threads = [];
    recipient.value = '';
    updateRecipientView();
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

function bodyPreview(text: string): string {
    return (
        text
            .trim()
            .split(/\r\n?|\n/)
            .slice(0, 5)
            .join('\n') || 'No plain-text body.'
    );
}

let previewQueue: HTMLElement[] = [];
let activePreviews = 0;
const previewObserver =
    typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
              (entries) => {
                  for (const entry of entries) {
                      if (entry.isIntersecting) {
                          previewObserver?.unobserve(entry.target);
                          previewQueue.push(entry.target as HTMLElement);
                      }
                  }
                  void loadPreviews();
              },
              { rootMargin: '200px' },
          );

async function loadPreviews(): Promise<void> {
    while (activePreviews < 4 && previewQueue.length) {
        const preview = previewQueue.shift()!;
        if (!preview.isConnected) {
            continue;
        }
        activePreviews++;
        const currentConnection = connection;
        void (async () => {
            try {
                const text = await messageBody({
                    ID: preview.dataset.messageId!,
                });
                if (currentConnection === connection && preview.isConnected) {
                    preview.textContent = bodyPreview(text);
                }
            } catch {
                if (currentConnection === connection && preview.isConnected) {
                    preview.textContent =
                        'Could not load preview. Open message to retry.';
                }
            } finally {
                activePreviews--;
                void loadPreviews();
            }
        })();
    }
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
    const missing = threads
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
    recipient.disabled = true;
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
            updateRecipientView();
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
        recipient.disabled = false;
        settings.disabled = false;
        button.disabled = false;
    }
}

function addressIcon(address: string): HTMLSpanElement {
    // A local visual fingerprint; no external avatar service receives addresses.
    let hash = 2166136261;
    for (const character of address.trim().toLowerCase()) {
        hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619) >>> 0;
    }
    const icon = element('span', undefined, 'address-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.style.color = `hsl(${(hash >>> 16) % 360} 65% 38%)`;
    for (let row = 0; row < 5; row++) {
        for (let column = 0; column < 5; column++) {
            const bit = row * 3 + Math.min(column, 4 - column);
            const filled =
                ((hash >>> bit) & 1) !== 0 || (row === 2 && column === 2);
            icon.append(
                element(
                    'span',
                    undefined,
                    filled ? 'address-icon-cell filled' : 'address-icon-cell',
                ),
            );
        }
    }
    return icon;
}

function renderParticipants(message: MailpitMessage): HTMLSpanElement {
    const participants = element('span', undefined, 'message-participants');
    const fields: [string, (MailpitAddress | null | undefined)[]][] = [
        ['From', [message.From]],
        ['To', message.To ?? []],
        ['Cc', message.Cc ?? []],
    ];
    for (const [label, values] of fields) {
        const populated = values.filter((value) => addresses([value]));
        if (!populated.length) {
            continue;
        }
        const row = element('span', `${label}: `, 'message-address');
        populated.forEach((value, index) => {
            if (index) {
                row.append(element('span', ', '));
            }
            const address = value?.Address.trim().toLowerCase();
            if (!address) {
                row.append(element('span', addresses([value])));
                return;
            }
            const name = element('span', addresses([value]));
            const menu = element('span', undefined, 'recipient-menu');
            menu.setAttribute('popover', 'auto');
            const viewing = recipient.value === address;
            const action = element(
                'button',
                `${viewing ? 'Clear View as' : 'View as'} ${address}`,
            );
            action.type = 'button';
            action.setAttribute('aria-pressed', String(viewing));
            action.setAttribute(
                'aria-label',
                `${viewing ? 'Clear View as' : 'View as'} ${address}${viewing ? ' (Viewing)' : ''}`,
            );
            if (viewing) {
                action.append(
                    createIcon(Check, {
                        width: 14,
                        height: 14,
                        'aria-hidden': 'true',
                        focusable: 'false',
                    }),
                    element('span', 'Viewing', 'recipient-viewing-label'),
                );
            }
            action.addEventListener('click', (event) => {
                event.preventDefault();
                if (recipient.disabled) {
                    return;
                }
                menu.hidePopover();
                recipient.value = viewing ? '' : address;
                updateThreadMode();
            });
            const copy = element('button', 'Copy address');
            copy.type = 'button';
            copy.setAttribute('aria-label', `Copy address ${address}`);
            const feedback = element('span', undefined, 'copy-feedback');
            feedback.setAttribute('role', 'status');
            copy.addEventListener('click', async (event) => {
                event.preventDefault();
                try {
                    await navigator.clipboard.writeText(value!.Address.trim());
                    menu.hidePopover();
                    showToast('Address copied');
                } catch {
                    feedback.textContent = 'Could not copy the address.';
                }
            });
            menu.append(action, copy, feedback);
            const toggle = element(
                'button',
                undefined,
                'recipient-menu-toggle',
            );
            toggle.append(
                addressIcon(address),
                name,
                createIcon(ChevronDown, {
                    width: 14,
                    height: 14,
                    'aria-hidden': 'true',
                    focusable: 'false',
                }),
            );
            toggle.type = 'button';
            toggle.setAttribute('aria-label', `Actions for ${address}`);
            toggle.setAttribute('aria-haspopup', 'dialog');
            menu.setAttribute('role', 'dialog');
            menu.setAttribute('aria-label', `Actions for ${address}`);
            toggle.addEventListener('click', (event) => {
                event.preventDefault();
                feedback.textContent = '';
                menu.togglePopover();
                const bounds = toggle.getBoundingClientRect();
                menu.style.left = `${Math.max(8, Math.min(bounds.left, window.innerWidth - menu.getBoundingClientRect().width - 8))}px`;
                menu.style.top = `${Math.max(8, Math.min(bounds.bottom + 4, window.innerHeight - 60))}px`;
            });
            row.append(toggle, menu);
        });
        participants.append(row);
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

function renderThread(
    thread: MailThread,
    warningsByMessage = getThreadWarnings(threads.flat(), headersByMessage),
): HTMLLIElement {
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
    const removeThread = element('button', undefined, 'thread-delete');
    removeThread.append(
        createIcon(Trash2, {
            width: 16,
            height: 16,
            'aria-hidden': 'true',
            focusable: 'false',
        }),
        element('span', 'Delete thread'),
    );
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
        const warnings = warningsByMessage.get(message.ID) ?? [];
        if (warnings.length) {
            row.append(
                element(
                    'span',
                    'Thread header warning: ' + warnings.join(' '),
                    'thread-warning',
                ),
            );
        }
        const preview = element('span', undefined, 'message-preview');
        preview.dataset.messageId = message.ID;
        const cachedBody = bodiesByMessage.get(message.ID);
        preview.textContent =
            cachedBody === undefined
                ? 'Loading preview…'
                : bodyPreview(cachedBody);
        if (cachedBody === undefined) {
            previewObserver?.observe(preview);
        }
        const bodyRow = element('span', undefined, 'message-body-row');
        bodyRow.append(preview);
        row.append(bodyRow);
        summary.append(
            row,
            createIcon(ChevronDown, {
                width: 16,
                height: 16,
                'aria-hidden': 'true',
                focusable: 'false',
            }),
        );
        const details = element('div', undefined, 'message-detail');
        let expansion: Animation | undefined;
        function animateHeight(height: number): void {
            expansion?.cancel();
            if (
                typeof disclosure.animate === 'function' &&
                !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
            ) {
                expansion = disclosure.animate(
                    [
                        { height: `${height}px`, overflow: 'clip' },
                        {
                            height: `${disclosure.getBoundingClientRect().height}px`,
                            overflow: 'clip',
                        },
                    ],
                    { duration: 180, easing: 'ease-out' },
                );
            }
        }
        function setMessageOpen(open: boolean): void {
            const height = disclosure.getBoundingClientRect().height;
            expansion?.cancel();
            expansion = undefined;
            if (open && !content.dataset.loaded) {
                const cached = bodiesByMessage.get(message.ID);
                if (cached !== undefined) {
                    displayBody(cached);
                } else {
                    content.textContent = 'Loading message…';
                }
            }
            disclosure.open = open;
            if (open) {
                expandedMessageIds.add(message.ID);
            } else {
                expandedMessageIds.delete(message.ID);
            }
            animateHeight(height);
        }
        summary.addEventListener('click', (event) => {
            if (
                event.defaultPrevented ||
                event
                    .composedPath()
                    .some((node) =>
                        ['A', 'BUTTON'].includes((node as HTMLElement).tagName),
                    )
            ) {
                return;
            }
            event.preventDefault();
            setMessageOpen(!disclosure.open);
        });
        const content = element('div', undefined, 'message-content');
        content.addEventListener('click', (event) => {
            if (
                event.button !== 0 ||
                event
                    .composedPath()
                    .some((node) => (node as HTMLElement).tagName === 'A') ||
                window.getSelection()?.isCollapsed === false
            ) {
                return;
            }
            setMessageOpen(false);
        });
        const remove = element('button', undefined, 'message-delete');
        remove.append(
            createIcon(Trash2, {
                width: 18,
                height: 18,
                'aria-hidden': 'true',
                focusable: 'false',
            }),
        );
        remove.append(element('span', 'Delete'));
        remove.title = 'Delete';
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
        const actions = element('span', undefined, 'message-actions');
        const viewHeaders = element(
            'button',
            undefined,
            'message-header-button',
        );
        viewHeaders.type = 'button';
        viewHeaders.setAttribute(
            'aria-label',
            `View headers: ${subject(message)}`,
        );
        viewHeaders.title = 'View headers';
        viewHeaders.append(
            createIcon(FileText, {
                width: 18,
                height: 18,
                'aria-hidden': 'true',
                focusable: 'false',
            }),
        );
        viewHeaders.append(element('span', 'Headers'));
        const headerDialog = element('dialog', undefined, 'header-dialog');
        headerDialog.setAttribute('aria-label', `Headers: ${subject(message)}`);
        const headers = renderHeaders(message);
        headers.open = true;
        const closeHeaders = element('button', 'Close');
        closeHeaders.type = 'button';
        closeHeaders.addEventListener('click', () => headerDialog.close());
        headerDialog.append(
            element('h2', 'Message headers'),
            headers,
            closeHeaders,
        );
        viewHeaders.addEventListener('click', () => headerDialog.showModal());
        actions.append(viewHeaders, remove);
        bodyRow.append(actions);
        details.append(content);
        disclosure.append(summary, details);
        card.append(disclosure, headerDialog);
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

        function displayBody(text: string): void {
            content.dataset.loaded = 'true';
            preview.textContent = bodyPreview(text);
            content.replaceChildren(
                text.trim()
                    ? linkedText(text.trim())
                    : element(
                          'p',
                          'This message has no plain-text body. Open Mailpit to view HTML or attachments.',
                      ),
            );
        }

        let loadingBody = false;
        async function showBody() {
            if (!disclosure.isConnected) {
                return;
            }
            if (!disclosure.open) {
                expandedMessageIds.delete(message.ID);
                return;
            }
            expandedMessageIds.add(message.ID);
            if (content.dataset.loaded || loadingBody) {
                return;
            }
            const cached = bodiesByMessage.get(message.ID);
            if (cached !== undefined) {
                displayBody(cached);
                return;
            }
            loadingBody = true;
            content.textContent = 'Loading message…';
            const currentConnection = connection;
            try {
                const text = await messageBody(message);
                if (
                    connection !== currentConnection ||
                    !disclosure.isConnected
                ) {
                    return;
                }
                const height = disclosure.getBoundingClientRect().height;
                displayBody(text);
                if (disclosure.open) {
                    animateHeight(height);
                }
            } catch {
                if (
                    connection === currentConnection &&
                    disclosure.isConnected
                ) {
                    content.textContent =
                        'Could not load the message. Close and reopen it to try again.';
                }
            } finally {
                loadingBody = false;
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
    previewObserver?.disconnect();
    previewQueue = [];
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
                : recipient.value
                  ? 'No messages for this recipient.'
                  : 'No messages in the inbox.';
    const items = document.createDocumentFragment();
    const warnings = getThreadWarnings(threads.flat(), headersByMessage);
    for (const thread of visible) {
        items.append(renderThread(thread, warnings));
    }
    list.replaceChildren(items);
}

function updateRecipientView(): void {
    query<HTMLElement>('#recipient-view').hidden = !recipient.value;
    query<HTMLElement>('#recipient-address').textContent = recipient.value;
}

function updateThreadMode() {
    updateRecipientView();
    const selectedThreads = recipient.value
        ? groupThreads(
              filterMessagesByRecipient(inboxThreads.flat(), recipient.value),
              headersByMessage,
              { visibleReferencesOnly: true },
          )
        : inboxThreads;
    threads = gmailMode.checked
        ? groupGmailThreads(selectedThreads)
        : selectedThreads;
    searchThreads();
}

async function loadInbox() {
    inboxLoad?.abort();
    const controller = new AbortController();
    inboxLoad = controller;
    const { signal } = controller;
    const nextHeaders = new Map(headersByMessage);
    search.disabled = true;
    recipient.disabled = true;
    status.textContent = 'Loading inbox…';
    try {
        const messages = new Map<string, MailpitMessage>();
        let start = 0;
        let limited = false;
        while (start < maxMessages) {
            const page = await api<MailpitPage>(
                `messages?limit=${Math.min(100, maxMessages - start)}&start=${start}`,
                false,
                signal,
            );
            if (signal.aborted) {
                return;
            }
            limited ||= page.total > maxMessages;
            const batch = (page.messages ?? []).slice(
                0,
                Math.min(100, maxMessages - start),
            );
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
        query<HTMLElement>('#inbox-limit').hidden = !limited;
        inboxThreads = groupThreads([...messages.values()], headersByMessage);
        updateRecipientView();
        loadError = false;
    } catch {
        if (!signal.aborted) {
            loadError = true;
        }
    } finally {
        if (inboxLoad === controller) {
            inboxLoad = undefined;
            search.disabled = false;
            recipient.disabled = false;
            updateThreadMode();
        }
    }
}

search.addEventListener('input', searchThreads);
recipient.addEventListener('change', updateThreadMode);
query<HTMLButtonElement>('#clear-recipient').addEventListener('click', () => {
    if (recipient.disabled) {
        return;
    }
    recipient.value = '';
    updateThreadMode();
});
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
