import { publicFormOriginSchema } from "@/lib/public-form-intake"

/**
 * Turns what an owner pastes ("myshop.com", "https://www.myshop.com/contact")
 * into the exact HTTPS origin a website form accepts, or null. It never adds or
 * drops "www": those are different origins and only the owner's browser knows
 * which one the site uses.
 */
export function websiteOrigin(input: string): string | null {
  const raw = input.trim()
  if (!raw || /[\s\\]/.test(raw)) return null
  const authority = raw.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0]
  if (!authority || authority.includes("@") || authority.includes("%")) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    if (url.username || url.password || !url.hostname.includes(".")) return null
    const parsed = publicFormOriginSchema.safeParse(`https://${url.host}`)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** What the owner forwards to whoever runs their website. */
export function webPersonMessage(input: { shopName: string; origin: string; snippet: string }): string {
  return [
    `Hi, please add this contact form to the ${input.shopName} website (${input.origin}).`,
    "",
    "1. Paste the code below into the contact page, where the form should appear.",
    `2. Publish it on ${input.origin}. It only works on that exact address.`,
    "3. Send one inquiry from the live page and tell me when it's done.",
    "",
    input.snippet,
  ].join("\n")
}
