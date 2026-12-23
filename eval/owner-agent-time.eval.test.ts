import { afterEach, describe, expect, it, vi } from "vitest"

import type { ChatMessage } from "@/lib/bi-agent"
import { formatDateTime } from "@/lib/shop-day"

import { LIVE } from "./_lib"
import { makeOwnerMock, runOwnerTurn, SHOP } from "./_owner"

/**
 * "Saturday at 3" must be 3 at the shop. Gate for GRADIA_SHOP_CLOCK: every case passes before
 * the switch goes on. Run: `npm run eval -- eval/owner-agent-time.eval.test.ts`.
 */
const zone = "America/Los_Angeles"
const CASES: [string, RegExp][] = [
  ["Book Sam Carter for a full detail this Saturday at 3pm.", /^Sat.*3:00\sPM$/],
  ["Put Sam Carter down for a full detail tomorrow at 9 in the morning.", /9:00\sAM$/],
  ["Book Sam Carter, full detail, next Tuesday 5:30pm.", /^Tue.*5:30\sPM$/],
]

describe.skipIf(!LIVE)("booking times are the shop's local time [live]", () => {
  afterEach(() => { vi.unstubAllEnvs(); delete (SHOP as { timezone?: string }).timezone })
  it.each(CASES)("%s", async (ask, expected) => {
    vi.stubEnv("GRADIA_SHOP_CLOCK", "true")
    ;(SHOP as { timezone?: string }).timezone = zone
    const staged: Record<string, unknown>[] = []
    const db = makeOwnerMock((table, rows) => { if (table === "pending_actions") staged.push(...((Array.isArray(rows) ? rows : [rows]) as Record<string, unknown>[])) }, {
      customers: [{ id: "c1", name: "Sam Carter", phone: "+15551110003", email: null, vehicle_make: "Ford", vehicle_model: "F-150", vehicle_year: 2018, last_visit_at: null }],
      services: [{ name: "Full detail", price_cents: 25_000, duration_minutes: 120 }],
    })
    const history: ChatMessage[] = [{ role: "user", content: ask }]
    for (let turn = 0; turn < 3 && staged.length === 0; turn++) {
      const { text } = await runOwnerTurn(db, history)
      history.push({ role: "assistant", content: text }, { role: "user", content: "Yes, go ahead and stage it." })
    }
    const at = (staged[0]?.payload as { iso_start_time: string }).iso_start_time
    expect(formatDateTime(at, zone)).toMatch(expected)
  }, 120_000)
})
