import type { ShopRow } from "@/lib/types/database"

/** Gradia is on for this shop: released, not paused, paid. `runs.ts` also needs the moment it was started. */
export const isWorking = (shop: Partial<Pick<ShopRow, "run_mode" | "plan">> | null | undefined): boolean =>
  shop?.run_mode === "run" && shop.plan === "active"
