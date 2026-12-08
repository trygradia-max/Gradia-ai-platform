/**
 * Full-page navigation to a URL the caller has already verified. Kept in its own
 * module so UI tests can observe the redirect without a real browser navigation.
 */
export function assignLocation(url: string): void {
  window.location.assign(url)
}
