// What the website preview API answers. Shared by the client and the server, so nothing here imports runner code.

export type SitePreviewStatus =
  | { state: "running"; url: string }
  | { state: "starting" }
  /** `resumesAt` is an ISO time, the next UTC midnight. */
  | { state: "paused"; reason: "project" | "user"; resumesAt: string }
  /** The platform-wide ceiling of running previews is reached. */
  | { state: "busy" }
  | { state: "unavailable" }
