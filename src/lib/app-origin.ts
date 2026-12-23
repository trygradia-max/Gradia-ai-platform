import { headers } from "next/headers"

/** The configured host only. For links in messages, where a request's own host can't be trusted. */
export function configuredAppOrigin(): string | null {
  try {
    return new URL(process.env.GRADIA_DASHBOARD_URL?.trim() ?? "").origin
  } catch {
    return null
  }
}

/** The address webhooks and website forms post to: the configured host, else this request's. */
export async function resolveAppOrigin(): Promise<string> {
  const configured = configuredAppOrigin()
  if (configured) return configured
  const h = await headers()
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000"
  const proto =
    h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")
  return `${proto}://${host}`
}
