"use server"

import { loadGoogleWeek } from "@/lib/data/google-week"
import type { GoogleWeek } from "@/lib/google-week"

/** The next seven days on the signed-in owner's Google Calendar. Takes no input. */
export async function getGoogleUpcoming(): Promise<GoogleWeek> {
  const now = new Date()
  return loadGoogleWeek({
    startIso: now.toISOString(),
    endIso: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
  })
}
