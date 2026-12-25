import type { MailpitMessage } from './types.ts';

function recipientsOf(message: MailpitMessage): string[] {
    return [...(message.To ?? []), ...(message.Cc ?? [])]
        .map(({ Address }) => Address.trim().toLowerCase())
        .filter(Boolean);
}

export function getRecipients(messages: readonly MailpitMessage[]): string[] {
    return [...new Set(messages.flatMap(recipientsOf))].sort((left, right) =>
        left.localeCompare(right),
    );
}

export function filterMessagesByRecipient(
    messages: MailpitMessage[],
    value: string,
): MailpitMessage[] {
    const address = value.trim().toLowerCase();
    if (!address) {
        return messages;
    }
    return messages.filter((message) =>
        recipientsOf(message).includes(address),
    );
}
