# Gradia's Zapier app

What a shop picks in Zapier to join the software it already uses to Gradia. The server side is in `src/lib/zapier`.

| In Zapier | What it does |
| --- | --- |
| Create Lead | Someone just asked for work. Handled like a website lead, and answered if Gradia is on. |
| Create or Update Customer | Adds a person, or fills in blanks. Never messages them. |
| Create or Update Job | One job stays one row. Gradia sends no reminder, thank-you or review request for it. |
| New Lead, New Booking | Sends what happens in Gradia to the other software. |

The owner connects by tapping Allow in Gradia. There's no key to copy.

## Check it

    npm install
    npm run check

## Publish it

The live one is private app 254580, version 1.0.0. It was built in Zapier's own editor to match `index.js`, so a change here has to be made there too.

To start over from this folder:

1. `npx zapier-platform login`, then `npx zapier-platform register "Gradia"` and `npx zapier-platform push`.
2. `npx zapier-platform env:set 1.0.0 GRADIA_URL=https://the-live-address CLIENT_ID=gradia-zapier`
3. In Vercel, for Production, set `ZAPIER_APP_ID` (the number in the app's redirect address) and `ZAPIER_APP_URL` (its invite link, later its public page). Neither is secret. Redeploy. Until both are set, Gradia shows nothing about Zapier.
4. Private, it works from an invite link. For the public directory Zapier reviews it, and wants an owner with a company email address, a live web address and a test account.
