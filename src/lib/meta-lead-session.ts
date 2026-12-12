import { cookies } from "next/headers"
import { z } from "zod"

import { encryptSecret, tryDecryptSecret } from "@/lib/crypto"

/**
 * The two short-lived cookies of a page connection. Both name the shop that
 * started it, so a session that switches shops midway cannot bind the page to
 * the wrong one. The second holds the encrypted user token only until the owner
 * picks a page; that token is never written to the database.
 */
export const META_STATE_COOKIE = "meta_leads_state"
const PICK_COOKIE = "meta_leads_pick"
const PICK_PATH = "/settings"
export const META_COOKIE_SECONDS = 60 * 10

const pick = z.object({ shopId: z.string().uuid(), token: z.string().min(1), expires: z.number() }).strict()

export const metaCookie = (path: string) => ({
  httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path, maxAge: META_COOKIE_SECONDS,
})

export async function stashMetaUserToken(shopId: string, token: string): Promise<void> {
  const value = encryptSecret(JSON.stringify({ shopId, token, expires: Date.now() + META_COOKIE_SECONDS * 1000 }))
  if (!value) throw new Error("Meta connection could not be stored")
  ;(await cookies()).set({ name: PICK_COOKIE, value, ...metaCookie(PICK_PATH) })
}

export async function readMetaUserToken(shopId: string): Promise<string | null> {
  const raw = tryDecryptSecret((await cookies()).get(PICK_COOKIE)?.value)
  if (!raw) return null
  try {
    const value = pick.parse(JSON.parse(raw))
    return value.shopId === shopId && value.expires > Date.now() ? value.token : null
  } catch {
    return null
  }
}

export async function clearMetaUserToken(): Promise<void> {
  ;(await cookies()).delete({ name: PICK_COOKIE, path: PICK_PATH })
}
