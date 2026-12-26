import type { MailpitHeaders, MailpitMessage } from '../../src/types.ts';

export interface DemoMessage extends MailpitMessage {
    headers: MailpitHeaders;
    Text: string;
}

const alice = { Name: 'Alice Morgan', Address: 'alice@example.test' };
const bob = { Name: 'Bob Chen', Address: 'bob@example.test' };
const carol = { Name: 'Carol Silva', Address: 'carol@example.test' };
const team = { Name: 'Product team', Address: 'team@example.test' };

function message(
    id: string,
    hour: number,
    subject: string,
    from: typeof alice,
    to: (typeof alice)[],
    text: string,
    references: string[] = [],
    cc: (typeof alice)[] = [],
): DemoMessage {
    const msgId = `<${id}@demo.example.test>`;
    return {
        ID: id,
        MessageID: msgId,
        Subject: subject,
        Created: `2026-04-16T${String(hour).padStart(2, '0')}:00:00Z`,
        From: from,
        To: to,
        Cc: cc,
        Text: text,
        headers: {
            'Message-ID': [msgId],
            From: [from.Address],
            To: to.map((address) => address.Address),
            Subject: [subject],
            ...(references.length
                ? {
                      'In-Reply-To': [
                          `<${references.at(-1)}@demo.example.test>`,
                      ],
                      References: [
                          references
                              .map((id) => `<${id}@demo.example.test>`)
                              .join(' '),
                      ],
                  }
                : {}),
        },
    };
}

// Entirely fictional. Reserved example.test addresses never identify real mailboxes.
export const demoMessages: DemoMessage[] = [
    message(
        'launch-plan',
        9,
        'Spring launch · final review',
        carol,
        [alice],
        'Hi Alice,\n\nThe launch checklist is ready for a final review.\nPlease check the updated timeline and welcome email.\nWe are aiming for Thursday morning.\n\nThanks,\nCarol',
        [],
        [team],
    ),
    message(
        'launch-private',
        10,
        'Re: Spring launch · final review',
        alice,
        [bob],
        'Hi Bob,\n\nCould you double-check the rollout window?\nThis note is only addressed to you.\nIt is hidden when viewing as Alice.\n\nAlice',
        ['launch-plan'],
    ),
    message(
        'launch-ready',
        11,
        'Re: Spring launch · final review',
        bob,
        [alice],
        'Hi Alice,\n\nThe rollout window looks good.\nMonitoring and the rollback checklist are ready.\nWe can proceed after the final review.\n\nBob',
        ['launch-plan', 'launch-private'],
        [team],
    ),
    message(
        'workshop',
        8,
        'Design workshop · agenda',
        alice,
        [bob, carol],
        'Hello everyone,\n\nHere is the agenda for our design workshop.\n1. Review the onboarding journey\n2. Sketch the empty states\n3. Agree on next steps\n\nAlice',
    ),
    message(
        'workshop-reply',
        9,
        'Re: Design workshop · agenda',
        carol,
        [alice],
        'Hi Alice,\n\nThe agenda looks great.\nI will bring a few accessibility examples.\nLet us reserve ten minutes for questions.\n\nCarol',
        ['workshop'],
    ),
    message(
        'digest',
        7,
        'Weekly project digest',
        team,
        [alice, bob],
        'This week at a glance\n\nThe prototype is ready for feedback.\nTwo usability sessions are scheduled.\nThe release notes are in progress.\n\nHave a great week!',
    ),
];
