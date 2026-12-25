import type {
    MailpitHeaders,
    MailpitMessage,
    MailThread,
    MessageTreeNode,
} from './types.ts';

function headerIds(headers: MailpitHeaders, name: string): string[] {
    const value =
        Object.entries(headers).find(
            ([key]) => key.toLowerCase() === name,
        )?.[1] ?? [];
    return Array.from(
        value.join(' ').matchAll(/<([^<>\s]+)>/g),
        (match) => match[1],
    );
}

/** Inspect only supplied messages; hidden parents must not influence diagnostics. */
export function getThreadWarnings(
    messages: readonly MailpitMessage[],
    headersByMessage: ReadonlyMap<string, MailpitHeaders>,
): Map<string, string[]> {
    const ids = new Map<string, MailpitMessage[]>();
    const ownIdOf = (message: MailpitMessage) =>
        headerIds(headersByMessage.get(message.ID) ?? {}, 'message-id')[0] ??
        message.MessageID?.trim().replace(/^<|>$/g, '');
    for (const message of messages) {
        const id = ownIdOf(message);
        if (id) {
            ids.set(id, [...(ids.get(id) ?? []), message]);
        }
    }
    const result = new Map<string, string[]>();
    for (const message of messages) {
        const headers = headersByMessage.get(message.ID) ?? {};
        const replyTo = headerIds(headers, 'in-reply-to');
        const references = headerIds(headers, 'references');
        const ownId = ownIdOf(message);
        const warnings: string[] = [];
        if (ownId && [...replyTo, ...references].includes(ownId)) {
            warnings.push(
                'In-Reply-To or References refers to this message itself.',
            );
        }
        if (new Set(references).size !== references.length) {
            warnings.push('References contains duplicate Message-IDs.');
        }
        // Multiple parents are permitted; their References construction is undefined.
        if (replyTo.length === 1 && references.length) {
            if (references.at(-1) !== replyTo[0]) {
                warnings.push(
                    'In-Reply-To does not match the last Message-ID in References.',
                );
            } else {
                const parents = ids.get(replyTo[0]) ?? [];
                if (parents.length === 1 && parents[0] !== message) {
                    const parentHeaders =
                        headersByMessage.get(parents[0].ID) ?? {};
                    const parentReferences = headerIds(
                        parentHeaders,
                        'references',
                    );
                    const parentReplyTo = headerIds(
                        parentHeaders,
                        'in-reply-to',
                    );
                    const expected = [
                        ...(parentReferences.length
                            ? parentReferences
                            : parentReplyTo.length === 1
                              ? parentReplyTo
                              : []),
                        replyTo[0],
                    ];
                    if (
                        references.length !== expected.length ||
                        references.some((id, index) => id !== expected[index])
                    ) {
                        warnings.push(
                            'References does not preserve the visible parent’s ancestor list.',
                        );
                    }
                }
            }
        }
        if (warnings.length) {
            result.set(message.ID, warnings);
        }
    }
    return result;
}

const byDate = (left: MailpitMessage, right: MailpitMessage) =>
    Date.parse(left.Created) - Date.parse(right.Created);
const newestThreadFirst = (left: MailThread, right: MailThread) =>
    byDate(right.at(-1)!, left.at(-1)!);

export function buildMessageTree(
    messages: readonly MailpitMessage[],
    headersByMessage: ReadonlyMap<string, MailpitHeaders>,
): MessageTreeNode[] {
    const nodes: MessageTreeNode[] = [...messages]
        .sort(byDate)
        .map((message) => ({ message, children: [] }));
    const byMessageId = new Map<string, MessageTreeNode>();
    const parentByNode = new Map<MessageTreeNode, MessageTreeNode>();

    for (const node of nodes) {
        const headers = headersByMessage.get(node.message.ID) ?? {};
        const id =
            headerIds(headers, 'message-id')[0] ??
            node.message.MessageID?.trim().replace(/^<|>$/g, '');
        if (id && !byMessageId.has(id)) {
            byMessageId.set(id, node);
        }
    }

    for (const node of nodes) {
        const headers = headersByMessage.get(node.message.ID) ?? {};
        const candidates = [
            ...headerIds(headers, 'in-reply-to').reverse(),
            ...headerIds(headers, 'references').reverse(),
        ];
        for (const id of candidates) {
            const parent = byMessageId.get(id);
            if (!parent || parent === node) {
                continue;
            }
            let ancestor: MessageTreeNode | undefined = parent;
            while (ancestor && ancestor !== node) {
                ancestor = parentByNode.get(ancestor);
            }
            if (ancestor === node) {
                continue;
            }
            parentByNode.set(node, parent);
            parent.children.push(node);
            break;
        }
    }

    return nodes.filter((node) => !parentByNode.has(node));
}

export function groupThreads(
    messages: readonly MailpitMessage[],
    headersByMessage: ReadonlyMap<string, MailpitHeaders>,
    { visibleReferencesOnly = false }: { visibleReferencesOnly?: boolean } = {},
): MailThread[] {
    const visibleMessageIds = new Set<string>();
    if (visibleReferencesOnly) {
        for (const message of messages) {
            const headers = headersByMessage.get(message.ID) ?? {};
            const ownId =
                headerIds(headers, 'message-id')[0] ??
                message.MessageID?.trim().replace(/^<|>$/g, '');
            if (ownId) {
                visibleMessageIds.add(ownId);
            }
        }
    }
    // The complete inbox can use virtual nodes; recipient views only link visible IDs.
    const parents = new Map<string, string>();
    const parentOf = (node: string): string => parents.get(node) ?? node;

    function root(node: string): string {
        if (!parents.has(node)) {
            parents.set(node, node);
        }
        let ancestor = node;
        while (parentOf(ancestor) !== ancestor) {
            ancestor = parentOf(ancestor);
        }
        while (node !== ancestor) {
            const previous = parentOf(node);
            parents.set(node, ancestor);
            node = previous;
        }
        return ancestor;
    }

    for (const message of messages) {
        const headers = headersByMessage.get(message.ID) ?? {};
        const ownId =
            headerIds(headers, 'message-id')[0] ??
            message.MessageID?.trim().replace(/^<|>$/g, '');
        const references = [
            ...headerIds(headers, 'in-reply-to'),
            ...headerIds(headers, 'references'),
        ];
        if (ownId) {
            references.push(ownId);
        }
        const messageNode = root('mail:' + message.ID);
        for (const id of references) {
            if (visibleReferencesOnly && !visibleMessageIds.has(id)) {
                continue;
            }
            parents.set(root('id:' + id), messageNode);
        }
    }

    const threads = new Map<string, MailThread>();
    for (const message of [...messages].sort(byDate)) {
        const key = root('mail:' + message.ID);
        let thread = threads.get(key);
        if (!thread) {
            thread = [];
            threads.set(key, thread);
        }
        thread.push(message);
    }
    return [...threads.values()].sort(newestThreadFirst);
}

export function groupGmailThreads(
    threads: readonly MailThread[],
): MailThread[] {
    const result: MailThread[] = [];

    for (const thread of threads) {
        const bySubject = new Map<string, MailThread>();
        for (const message of thread) {
            const subject = (message.Subject ?? '')
                .trim()
                .replace(/^(?:re\s*:\s*)+/i, '')
                .replace(/\s+/g, ' ');
            let group = bySubject.get(subject);
            if (!group || group.length === 100) {
                group = [];
                bySubject.set(subject, group);
                result.push(group);
            }
            group.push(message);
        }
    }

    return result.sort(newestThreadFirst);
}
