import { STRINGS } from "@/lib/strings"

const NOTICES: Readonly<Record<string, string>> = STRINGS.pages.approvals.calendarUnconfirmed

/** What to tell the owner when Google Calendar did not confirm a calendar change. Null for anything else. */
export const calendarNotice = (actionType: string | undefined, unconfirmed: boolean | undefined): string | null =>
  unconfirmed && actionType && Object.hasOwn(NOTICES, actionType) ? NOTICES[actionType] : null

/** Long enough to read and act on. */
export const CALENDAR_NOTICE_MS = 20_000
