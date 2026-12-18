const APP_FEATURE_IDS = ["credits", "build", "projects", "screens", "web", "stores"] as const
const WEB_FEATURE_IDS = ["credits", "build", "projects", "screens", "websites", "domain", "web", "stores"] as const

export type PricingFeatureId = (typeof WEB_FEATURE_IDS)[number]

/** Rows on the pricing cards. Websites and a custom domain appear only when website projects are on. */
export function pricingFeatureIds(webProjects: boolean): readonly PricingFeatureId[] {
  return webProjects ? WEB_FEATURE_IDS : APP_FEATURE_IDS
}
