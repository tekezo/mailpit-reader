export interface MailpitAddress {
    Name?: string;
    Address: string;
}

export interface MailpitMessage {
    ID: string;
    MessageID?: string;
    Subject?: string;
    Created: string;
    From?: MailpitAddress | null;
    To?: MailpitAddress[] | null;
    Cc?: MailpitAddress[] | null;
    Bcc?: MailpitAddress[] | null;
}

export type MailpitHeaders = Record<string, string[]>;
export type MailThread = MailpitMessage[];

export interface MessageTreeNode {
    message: MailpitMessage;
    children: MessageTreeNode[];
}

export interface MailpitPage {
    messages?: MailpitMessage[];
    total: number;
}

export interface MailpitDetail {
    Text?: string | null;
}

export interface Connection {
    mailpitUrl: URL;
    apiUrl: URL;
}
