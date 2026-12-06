import type { Project } from "@/db"
import type { BuildLog } from "@/lib/agent/builds"

/** Runs one step of a website's build. Returns whether another step is needed. */
export async function runSiteBuildStep(_log: BuildLog, _project: Project): Promise<boolean> {
  throw new Error("not implemented")
}
