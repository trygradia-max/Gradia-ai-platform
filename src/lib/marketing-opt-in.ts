/**
 * The marketing opt-in a shop's website form can show.
 *
 * The wording is a legal text, not UI copy. It stays off the form until counsel has
 * approved it and the founder names the approved version in
 * GRADIA_MARKETING_OPT_IN_WORDING. A ticked box is stored with that version, so what
 * a person agreed to can always be shown. Changing a word needs a new version.
 */
export const MARKETING_OPT_IN_WORDING = {
  version: "v1",
  /** DRAFT: not approved by counsel. */
  text: (shopName: string) =>
    `Yes, ${shopName} may send me offers and news by text and email, including automated messages, at the phone number and email I entered. ` +
    "This isn't required to buy anything. Message frequency varies. Message and data rates may apply. Reply STOP to stop texts or HELP for help.",
} as const

export type MarketingOptIn = { version: string; text: string }

export function approvedOptInVersion(): string | null {
  return process.env.GRADIA_MARKETING_OPT_IN_WORDING?.trim() === MARKETING_OPT_IN_WORDING.version
    ? MARKETING_OPT_IN_WORDING.version
    : null
}

/** What the install code should show, or null while no wording is approved. */
export function marketingOptInFor(shopName: string): MarketingOptIn | null {
  const version = approvedOptInVersion()
  const name = shopName.replace(/\s+/g, " ").trim()
  return version && name ? { version, text: MARKETING_OPT_IN_WORDING.text(name) } : null
}
