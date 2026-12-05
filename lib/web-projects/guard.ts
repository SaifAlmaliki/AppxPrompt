import { errorResponse } from "@/lib/i18n/server"
import type { ProjectPlatform } from "@/lib/projects"

/** For routes that only work on mobile apps: an answer refusing a website, or null to go on. */
export async function mobileOnly(project: { platform: ProjectPlatform }): Promise<Response | null> {
  return project.platform === "web" ? errorResponse("webNotYet", 409) : null
}
