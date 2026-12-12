# Meta Lead Ads: connection, intake and go-live

December 11, 2026. Covers Facebook and Instagram lead forms only. It replaces
nothing in `docs/meta-go-live.md`, which is historical direct-message content.

## What the code does

1. The owner opens Settings → Facebook (`/settings#meta`) and signs in with
   Facebook. State is a random nonce plus the shop id, in an HttpOnly cookie.
2. Signing in binds nothing. The encrypted user token sits in a ten-minute
   HttpOnly cookie for that shop while the owner picks one page and confirms it.
3. Gradia claims the page (`meta_lead_page_bindings`, one page = one shop),
   subscribes it to `leadgen`, then asks Meta whether the subscription took.
   Anything short of a confirmed answer undoes the new claim.
4. `POST /api/intake/meta-lead-ads` verifies the signature on the raw body,
   resolves the shop from the page, and stores the notification (identifiers only).
5. It then reads that lead's contact details and stores them as a second
   submission on the same workflow. If that fails the lead stays in intake
   review with "Get contact details", and Settings says the page needs attention.
6. The owner links an existing customer or accepts the lead as one new customer
   and one lead. Nothing is sent and no consent is recorded.

`src/lib/meta-graph.ts` is the only module that calls Meta. It has no campaign,
ad, post or messaging call. A consent checkbox on a Meta form is kept as message
text; it never becomes permission to contact.

A delivery that mixes connected and unconnected pages records the connected ones.
A delivery with no connected page is refused with 404, as before.

## Settings names

| Name | Needed | Purpose |
| --- | --- | --- |
| `META_APP_ID` | Yes | App id. Without it the channel reads unavailable |
| `META_APP_SECRET` | Yes | Webhook signature, code exchange, app proof |
| `META_WEBHOOK_VERIFY_TOKEN` | Yes | A random value you choose, typed into Meta too |
| `META_LOGIN_CONFIG_ID` | Only with Facebook Login for Business | Replaces the scope list |
| `META_GRAPH_API_BASE` | No | Per-provider freeze or fixture override |

`.env.example` was not edited: agents are not allowed to change it.

## Values to enter at Meta

- Webhook callback: `https://<host>/api/intake/meta-lead-ads`, object **Page**, field `leadgen`.
- Login redirect: `https://<host>/api/meta-lead-ads/auth/callback`, exact match.
- Permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`,
  `pages_manage_ads`, `ads_management`, `leads_retrieval`. `pages_manage_ads` and
  `ads_management` are on Meta's required list; Gradia makes no call that uses them to change an ad.

## Egress

Receiving a lead needs no outbound access. Signing in, subscribing a page and
reading contact details do: they use the global fetch, so the deployment-wide
proxy freeze blocks them. The narrow exception is adding `graph.facebook.com` to
`NO_PROXY`. Leave `HTTP_PROXY`, `HTTPS_PROXY`, `NODE_USE_ENV_PROXY` and every
other provider's `*_API_BASE` alone.

`NO_PROXY` is currently one entry shared by Production and Preview. Split it
first so the exception exists only on Preview. **Preview uses the production
database**, so a Preview test still writes real rows: use a shop created for
testing, or a separate database. Vercel deployment protection can also stop Meta
from reaching a Preview address; check that before blaming the webhook.

## Order for go-live

1. Apply `20261211120000_public_intake_form_tests.sql` and
   `20261211130000_meta_lead_page_connection.sql` before deploying the code. If
   the code arrives first, Meta reads "limited" and lead details are not read;
   receiving is unaffected.
2. Have the founder review `/privacy` (`PRIVACY_NOTICE.md`), then create the Meta app. Enter
   `https://<host>/privacy` as its privacy policy and `https://<host>/privacy#deletion` as its
   data deletion instructions once that deployment is reachable without sign-in.
3. Set the three required names on Preview, add the Preview-only egress exception, redeploy.
4. Verify the webhook in Meta's dashboard. Its **Test** button sends a made-up
   page id, so a 404 for that sample is the correct answer.
5. Connect one test page you control.
6. Send a lead from Meta's lead ads testing tool. It does not need a published ad.
   Meta says the tool cannot be used while the app is in developer mode.
7. Pass: the lead appears in intake review with contact details, Settings reads
   "Receiving leads", a second delivery adds nothing, and no message is sent.
8. Only then propose the Production exception.

Other businesses' pages need Meta's app review and business verification.

## Undo

Disconnect the page in Settings. Received leads stay. If Meta doesn't confirm,
also remove Gradia in the page's own Facebook settings. Removing the names or the
`NO_PROXY` entry closes the channel; no migration rollback is needed.

## Not verified

No Meta app existed when this was written, so nothing here has run against Meta.
In particular, Meta's sample reply for `subscribed_apps` omits `subscribed_fields`.
Gradia asks for that field by name and refuses the connection if it is missing.
Confirm this on the first test page.

Sources: developers.facebook.com → Lead Ads → Webhooks, Retrieving Leads, Testing
and Troubleshooting; Page `subscribed_apps` reference (read December 11, 2026).
