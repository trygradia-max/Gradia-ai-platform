# The conversation agent

Added December 22, 2026, at the founder's request. **Off** until its live quality test
passes. Switch: `GRADIA_CONVERSATION_AGENT=true` (exact value).

## What it does

A customer who is already talking to the shop texts or emails back. Gradia reads what it
knows, works out the next step, and puts one card in Approvals: the next message, or a
booking when they chose an open time. Before this, a follow-up such as "How about Friday?"
was stored and nobody drafted an answer.

"Already talking" means an open lead, a sent or accepted quote, an upcoming booking, or a
message from the shop in the last 30 days. Anyone else keeps the existing first-inquiry path.

## Who decides what

| Part | Decided by |
| --- | --- |
| Which facts it sees: history with no age limit, vehicle, past jobs, quote, booking, menu, openings | Code (`context.ts`) |
| The next step: ask the service, ask the vehicle, price and times, pick a time, answer only | Rules (`chooseStep`) |
| The words, and one of reply, book, ask the owner, or say nothing | Model (`write.ts`) |
| Recipient, price, time, booking details, consent, sending | Code. The model has no field for them |

A reply is held if it states a price or clock time that isn't in the facts, claims a
booking, or includes a link or contact detail. A booking can only use an opening that was
offered. Changes, complaints, discounts, requests for a person and unknown answers get
fixed wording and a card marked "Needs you".

One card per person: a newer message replaces a draft the owner hasn't touched. A draft
the owner edited is never replaced.

## Limits

It never sends or books. Approval, STOP, do not contact, quiet hours and the calendar check
are unchanged. Automatic sending for safe replies is a separate later step and needs the
shop's explicit choice.

## Turning it on

1. `ANTHROPIC_API_KEY=… npm run eval -- eval/conversation-agent.eval.test.ts`. Every case must pass.
2. Set the switch on the deployment and redeploy.
