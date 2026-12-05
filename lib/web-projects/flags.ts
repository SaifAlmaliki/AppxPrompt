/** Website projects need the Vercel sandbox to run their preview. */
export function webProjectsEnabled(): boolean {
  return process.env.WEB_PROJECTS === "1" && process.env.SANDBOX_PROVIDER === "vercel"
}
