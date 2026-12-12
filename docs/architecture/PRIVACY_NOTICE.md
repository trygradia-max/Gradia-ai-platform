# Public privacy notice

December 11, 2026. `/privacy` is public, prerendered and covers the Gradia app only.

**Founder and legal review is still required before broad release.** The page is
an accurate product notice, not reviewed legal terms.

## Where to edit

`src/lib/privacy-notice.ts` holds all of the text. `PRIVACY_CONTACT` at the top is
the only place for the company name and contact. Change `PRIVACY_UPDATED` with any edit.

## Values for Meta's app settings

- Privacy policy URL: `https://<host>/privacy`
- Data deletion instructions URL: `https://<host>/privacy#deletion`

The page must be deployed and reachable without sign-in from outside first. The
release network restrictions and Vercel deployment protection can both block Meta.

## Where the company details came from

| Value | Source | Still to confirm |
| --- | --- | --- |
| Gradia.ai LLC | Marketing repository legal pages; consulting site home page | The consulting legal pages print "Gradia.aiLLC". Use the registered spelling |
| trygradia@gmail.com | Both published privacy policies | Whether a dedicated privacy address should replace it |

No postal address is shown because none was verified for this purpose.

## For review

1. Retention periods are the provisional defaults in `GRADIA_MEMORY.md`. No job
   enforces the 30-day audio, 12-month content or 90-day rejected-candidate period.
   The page says clean-up is incomplete.
2. Deletion is a manual email request. There is no in-app delete for accounts or
   customer records, and no response time is promised. Someone must answer it.
3. The phone receptionist's default greeting does not mention recording or AI. The
   page says the shop is responsible for that notice. Review before voice is turned on.
4. "Gradia does not train its own AI models" matches the locked no-fine-tuning
   rule. Provider contracts and data-processing terms were not reviewed.
5. `trygradia.com/privacy` currently redirects to the consulting policy, which does
   not cover the app. An older marketing-repository policy does mention the platform
   and differs from this page. Publish only one policy for the app.

## Tests

`eval/privacy-notice.test.tsx` fails if a new outside API host is not named, if the
export, import-retention or Meta sign-in limits change, if the provisional defaults
change, or if a certification or absolute security claim appears.
