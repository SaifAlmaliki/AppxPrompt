/**
 * Whether this account may suspend and restore published websites. SITE_ADMIN_USERS is a comma-separated list of
 * user ids, read as SANDBOX_ALLOWED_USERS is, except that unset or blank allows nobody.
 */
export function isSiteAdmin(userId: number, env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.SITE_ADMIN_USERS?.trim()
  if (!raw) return false
  const listed = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => /^\d+$/.test(entry))
    .map(Number)
  return listed.includes(userId)
}
