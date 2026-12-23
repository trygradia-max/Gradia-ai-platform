/** Supabase returns at most this many rows for one read (`max_rows`), without saying it stopped. */
export const PAGE_ROWS = 1000

type Page<T> = { data: T[] | null; error: { message: string } | null }

/**
 * Every row of a read, page by page. Use it wherever rows are added up: a total over the first 1,000 rows looks
 * right and is wrong. `page` must order by a unique column. A failed page fails the whole read.
 */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Page<T>> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await page(from, from + PAGE_ROWS - 1)
    if (error) return { data: null, error }
    const batch = (data as T[] | null) ?? []
    rows.push(...batch)
    if (batch.length < PAGE_ROWS) return { data: rows, error: null }
  }
}

/**
 * Runs `work` over every item, a few at a time, and stops starting new ones after `budgetMs`, so a scheduled job
 * ends cleanly instead of being cut off. Returns how many never started; the next run picks them up.
 */
export async function eachLimit<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>, budgetMs = Infinity): Promise<number> {
  const stopAt = Date.now() + budgetMs
  let next = 0
  const lane = async () => {
    while (next < items.length && Date.now() < stopAt) await work(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return items.length - next
}

/** Starts each run at a different place, so when time runs out it is never the same shops that wait. */
export function rotate<T>(items: readonly T[], turn: number): T[] {
  const at = items.length === 0 ? 0 : turn % items.length
  return [...items.slice(at), ...items.slice(0, at)]
}
