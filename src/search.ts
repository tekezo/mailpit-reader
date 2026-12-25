import type { MailThread } from './types.ts';

export function filterThreads(
    threads: MailThread[],
    value: string,
    bodiesByMessage: ReadonlyMap<string, string>,
): MailThread[] {
    const query = value.trim().toLowerCase();
    if (!query) {
        return threads;
    }
    return threads.filter((thread) =>
        thread.some((message) => {
            const addresses = [
                message.From,
                ...(message.To ?? []),
                ...(message.Cc ?? []),
                ...(message.Bcc ?? []),
            ].flatMap((address) =>
                address ? [address.Name ?? '', address.Address] : [],
            );
            return [
                message.Subject || '(No subject)',
                ...addresses,
                bodiesByMessage.get(message.ID) ?? '',
            ]
                .join(' ')
                .toLowerCase()
                .includes(query);
        }),
    );
}
