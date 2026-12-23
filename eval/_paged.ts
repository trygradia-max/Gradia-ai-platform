/** A one-page read: resolves on its own, and through `.order().range()` the way `allRows` asks for it. */
export function paged<T>(result: T): Promise<T> & { order: () => Promise<T> & { range: () => Promise<T> } } {
  const page = () => Object.assign(Promise.resolve(result), { range: () => Promise.resolve(result) })
  return Object.assign(Promise.resolve(result), { order: page })
}
