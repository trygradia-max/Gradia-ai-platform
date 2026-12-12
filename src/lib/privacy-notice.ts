/**
 * The public privacy notice for the Gradia app (`/privacy`).
 *
 * FOUNDER: company name, contact and date are edited here and nowhere else.
 * This is a product notice, not legal advice. Founder and legal review is still
 * required before broad release (docs/architecture/PRIVACY_NOTICE.md).
 *
 * Every statement describes what the code does or what a governing document
 * decided. Change the behavior first, then the sentence. Vendor names appear
 * here on purpose: a privacy notice must say who receives the data. The rest of
 * the owner UI still never names a vendor.
 */
export const PRIVACY_CONTACT = {
  /** As published on Gradia's own sites. Confirm the exact registered spelling. */
  company: "Gradia.ai LLC",
  /** The contact both published Gradia privacy policies already use. */
  email: "trygradia@gmail.com",
} as const

export const PRIVACY_UPDATED = "December 11, 2026"

export type PrivacyItem = string | { term: string; text: string }
export type PrivacyBlock = string | readonly PrivacyItem[]
export type PrivacySection = { id: string; title: string; blocks: readonly PrivacyBlock[] }

export const PRIVACY_INTRO =
  `This notice covers the Gradia app, the software detailing shops use to handle inquiries, customers, quotes and bookings. ${PRIVACY_CONTACT.company} (“Gradia”, “we”) runs it. Our marketing and consulting websites have their own policy.`

export const PRIVACY_SECTIONS: readonly PrivacySection[] = [
  {
    id: "roles",
    title: "Who is responsible for what",
    blocks: [
      "When a shop uses Gradia, the shop decides whose information goes in, what it is used for and who gets contacted. Gradia handles that information on the shop’s behalf.",
      "If you are a shop’s customer, or you filled in a shop’s form, contact that shop first. Its own privacy practices also apply to you. You can write to us too, and we will work with the shop on your request.",
      "For shop accounts, sign-in, billing and security, Gradia decides how the information is used.",
    ],
  },
  {
    id: "information",
    title: "Information Gradia handles",
    blocks: [
      "What Gradia holds depends on which features a shop turns on.",
      [
        { term: "Account and shop", text: "Names, email addresses, sign-in details, team members and their roles. The shop’s name, phone number, location, hours, services, prices, notes and setup answers. To register a number for texting: the legal business name, address, contact person and tax ID if there is one." },
        { term: "Customers, leads and vehicles", text: "Names, phone numbers, email addresses, vehicle details, requested services, notes and job photos. This includes customer lists and messages a shop chooses to import." },
        { term: "Website forms", text: "What a visitor types into a shop’s Gradia form: name, phone, email, vehicle, service and message." },
        { term: "Facebook and Instagram lead forms", text: "Described in its own section below." },
        { term: "Texts and email", text: "When a shop connects these, the messages, the phone numbers or addresses, times and delivery status. Connecting an email account lets Gradia read, send and organize mail in it, and read and change its calendar." },
        { term: "Calls", text: "Only when a shop turns on the phone receptionist: the caller’s number, transcript, summary, length and a link to the recording if there is one. The shop is responsible for telling callers about recording and AI use, and for getting any consent the law requires." },
        { term: "Calls answered by staff", text: "Capture is built to start only after both people on the call were told and agreed. If consent is declined, missing or unclear, nothing is captured." },
        { term: "Voice notes", text: "Notes shop staff record are turned into text. Gradia does not store the audio file." },
        { term: "Quotes and appointments", text: "Services, prices, dates, status and the customer’s answer to a quote. Anyone who has a quote’s private link can open that quote." },
        { term: "Records of what happened", text: "Drafts, approvals and who made them, agent activity, settings changes, and consent and opt-out records." },
        { term: "Usage and billing", text: "Plan, usage, invoices and payment status. Stripe collects card details. Gradia does not receive or store full card numbers." },
        { term: "Technical information", text: "Error reports and server logs. Our hosting and sign-in providers also process details such as IP address and browser type." },
      ],
      "Please don’t put card numbers, health details or other sensitive information in messages, notes or forms.",
    ],
  },
  {
    id: "facebook-leads",
    title: "Facebook and Instagram lead forms",
    blocks: [
      "This applies only when a shop owner connects a Facebook page to Gradia. Meta runs Facebook and Instagram, and its own privacy policy covers what it does with the information.",
      [
        { term: "What Gradia receives from Meta", text: "The page’s name and ID, an access key for that page, and for each new lead: the lead, form and page IDs, the time, and the answers the person gave, such as name, phone, email and any extra questions on the form." },
        { term: "While connecting", text: "Gradia reads the list of pages the owner manages so they can choose one. The key for that step stays encrypted in the owner’s browser for up to 10 minutes. It is not saved in our database." },
        { term: "What it is used for", text: "Showing the lead to the shop that owns the page, and helping that shop review it, reply, quote and book. Gradia does not sell it, use it to target ads or show it to other shops." },
        { term: "What it does not mean", text: "Filling in a lead form is not treated as consent to be texted, called or emailed." },
        { term: "What Gradia asks Meta for", text: "The permissions Meta requires for reading leads, including some about ads. Gradia has no feature that creates or changes ads, posts on a page or messages people on Facebook or Instagram." },
        { term: "Disconnecting", text: "An owner can disconnect the page in Settings. That deletes the page connection and its access key from Gradia. Leads already received stay in the shop’s records until they are deleted." },
      ],
      "To have lead information deleted, follow “Deleting information” below.",
    ],
  },
  {
    id: "use",
    title: "How information is used",
    blocks: [
      [
        "To run the product: file inquiries, keep customer records, draft replies and quotes, book appointments and show what happened.",
        "To keep Gradia secure, fix problems and prevent abuse.",
        "To measure usage and bill shops.",
        "To contact shops about their account.",
        "To meet legal obligations.",
      ],
      "We do not sell personal information or share it for other companies’ advertising. Gradia does not train its own AI models on shop or customer information.",
    ],
  },
  {
    id: "ai",
    title: "AI processing",
    blocks: [
      "Gradia uses outside AI providers to draft replies, sort messages, answer shop questions, summarize conversations, search past records, turn voice notes into text and run the phone receptionist. To do this, it sends them the message, customer, vehicle and shop information the task needs. They process it under their own terms.",
      "AI can be wrong, so shops should check drafts, summaries and details before relying on them.",
    ],
  },
  {
    id: "contacting-customers",
    title: "Contacting customers",
    blocks: [
      "Messages to customers, quotes and bookings wait for the shop’s approval by default. A shop owner can let Gradia take certain actions without asking each time.",
      "Approval does not replace consent. Gradia holds texts to a number that has opted out and marketing messages without recorded permission. Being in a shop’s records, sending an inquiry or filling in a form is not treated as marketing consent.",
      "Reply STOP to a shop’s text to opt that number out. Each shop is responsible for having permission to contact people.",
    ],
  },
  {
    id: "sharing",
    title: "Who receives information",
    blocks: [
      "These companies help run Gradia. Many are used only when a shop turns on the feature or connects the account.",
      [
        { term: "Supabase", text: "Database, sign-in and file storage." },
        { term: "Vercel", text: "Hosting." },
        { term: "Anthropic", text: "Drafting, sorting, summaries and answers." },
        { term: "OpenAI", text: "Searching past records, turning voice notes into text and the phone receptionist’s replies." },
        { term: "Vapi and its voice suppliers, such as ElevenLabs", text: "Phone receptionist calls." },
        { term: "Twilio", text: "Texting, phone numbers and texting registration with carriers." },
        { term: "Aurinko", text: "Connecting a shop’s email and calendar." },
        { term: "Google", text: "Sign-in, if you choose “Continue with Google”." },
        { term: "Meta", text: "Facebook and Instagram lead forms." },
        { term: "Jobber", text: "Syncing records, if a shop connects it." },
        { term: "Stripe", text: "Shop subscriptions and payments to Gradia." },
        { term: "Resend", text: "Notification emails to shop managers." },
        { term: "Sentry", text: "Error reports." },
      ],
      "Information can also go to:",
      [
        "Members of the same shop, within their role.",
        "Other software a shop connects with an access key.",
        "Authorities or others, when the law requires it or to protect people’s rights and safety.",
        "A new owner, if Gradia’s business is merged or sold.",
      ],
    ],
  },
  {
    id: "cookies",
    title: "Cookies",
    blocks: [
      "The app uses cookies to keep you signed in, protect account connections while you make them, and remember choices such as your current shop and whether the menu is open. The app does not set advertising or analytics cookies.",
    ],
  },
  {
    id: "security",
    title: "Security",
    blocks: [
      "Information travels over encrypted connections. Access keys for connected accounts are encrypted before they are stored. Access rules keep each shop’s records separate, and team roles limit what people can do.",
      "No system is completely secure, so we cannot guarantee that information will never be lost or exposed.",
    ],
  },
  {
    id: "retention",
    title: "How long information is kept",
    blocks: [
      "These periods are provisional and still under review:",
      [
        { term: "Call recordings", text: "30 days." },
        { term: "Message and transcript content", text: "12 months." },
        { term: "Suggested preferences a shop rejected", text: "90 days." },
        { term: "Raw contents of imported files", text: "Removed when the import finishes, or within 30 days if it does not." },
        { term: "Customer, vehicle, quote and appointment records", text: "While the shop’s account is active, unless deleted sooner." },
        { term: "Opt-outs, consent, approvals, security and billing records", text: "Kept separately and possibly longer, so opt-outs stay honored and past actions can be checked." },
      ],
      "Automatic clean-up is not running for all of these yet, so information may be kept longer than the periods above. Legal, tax, carrier or dispute obligations can also change how long something must be kept. You can ask us to delete information sooner.",
    ],
  },
  {
    id: "choices",
    title: "Your choices",
    blocks: [
      [
        { term: "Shops", text: "Correct records in the app, disconnect accounts in Settings, and export customers, vehicles, leads, appointments and conversations as CSV or JSON. Each export holds up to 10,000 records." },
        { term: "Customers of a shop", text: "Ask the shop, or us, to see, correct or delete your information. Reply STOP to stop texts." },
      ],
      "Depending on where you live, the law may give you other rights over your information. We handle requests as the law requires.",
    ],
  },
  {
    id: "deletion",
    title: "Deleting information",
    blocks: [
      `The app does not have a delete button for accounts or customer records yet. To ask for deletion, email ${PRIVACY_CONTACT.email} with the subject “Delete my information” and include:`,
      [
        "The shop’s name, or the Facebook page if you filled in a lead form.",
        "The name, phone number or email address you used.",
        "What you want deleted.",
      ],
      "We will check that the request is really yours. If a shop holds the information, we will involve that shop. We may keep limited records where the law requires it or to keep honoring an opt-out, and backup copies can take longer to clear.",
    ],
  },
  {
    id: "other",
    title: "Children, location and changes",
    blocks: [
      "Gradia is a business tool for adults and is not meant for children.",
      "Gradia is operated from the United States. Information may be processed there and in other countries where the companies listed above work.",
      "When this notice changes, we will update the date at the top of this page.",
    ],
  },
  {
    id: "contact",
    title: "Contact",
    blocks: [`${PRIVACY_CONTACT.company}. For privacy questions or requests, email ${PRIVACY_CONTACT.email}.`],
  },
]
