/** The docs page's sections with websites off, in nav order. */
export const DOC_SECTION_IDS_OFF = [
  "getting-started",
  "writing-prompts",
  "planning",
  "building",
  "editing",
  "themes",
  "phone",
  "backend",
  "export",
  "publish",
  "sharing",
  "credits",
] as const

export type DocSectionId = (typeof DOC_SECTION_IDS_OFF)[number] | "websites" | "domains"

/** Website sections are inserted only when website projects are on. */
export function docSectionIds(webProjects: boolean): readonly DocSectionId[] {
  if (!webProjects) return DOC_SECTION_IDS_OFF
  const ids: DocSectionId[] = []
  for (const id of DOC_SECTION_IDS_OFF) {
    if (id === "writing-prompts") ids.push("websites")
    ids.push(id)
    if (id === "publish") ids.push("domains")
  }
  return ids
}
