// A copy of KEY_PATTERN_SOURCES and KEY_BOUNDARY from AppxPrompt's lib/services/key-patterns.ts, which
// tests/site-server/template-copies.test.ts keeps in step: what a credential looks like, wherever it turns up.

export const KEY_PATTERN_SOURCES = [
  "sk-(?:proj-|svcacct-|admin-|ant-)?[A-Za-z0-9_-]{20,}",
  "(?:sk|rk)_(?:live_|test_)?[A-Za-z0-9]{20,}",
  "GOCSPX-[A-Za-z0-9_-]{20,}",
  "AIza[0-9A-Za-z_-]{35}",
  "gh[pousr]_[A-Za-z0-9]{30,}",
  "github_pat_[A-Za-z0-9_]{40,}",
  "xox[abposr]-[A-Za-z0-9-]{10,}",
  "AKIA[0-9A-Z]{16}",
  "eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}",
] as const

export const KEY_BOUNDARY = "(^|[^A-Za-z0-9_-])"
