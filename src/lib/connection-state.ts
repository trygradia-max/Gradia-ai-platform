import { randomBytes } from "node:crypto"

// Only the fresh opaque nonce goes to the provider. Keep the initiating owner
// and shop in the HttpOnly cookie so a switch in another tab cancels the flow.
export function newConnectionState(ownerId: string, shopId: string) {
  const state = randomBytes(24).toString("hex")
  return { state, cookie: `${state}.${ownerId}.${shopId}` }
}

export function matchesConnectionState(
  cookie: string | undefined,
  state: string,
  ownerId: string,
  shopId: string
) {
  return /^[a-f0-9]{48}$/.test(state) && cookie === `${state}.${ownerId}.${shopId}`
}
