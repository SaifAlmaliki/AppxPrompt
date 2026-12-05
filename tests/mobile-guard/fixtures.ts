import type { AppPlan, PlannedServerRoute } from "@/lib/agent-protocol"
import type { PlannerState } from "@/lib/agent/instructions"
import type { BackendStatus } from "@/lib/backend-protocol"
import type { ServerTarget } from "@/lib/generated-app/server-files"
import type { PlannerService } from "@/lib/services/protocol"
import { fallbackThemePackage } from "@/lib/themes"

const design: AppPlan["design"] = {
  style: "Calm and focused, with soft cards and generous spacing",
  mode: "light",
  primaryColor: "#2563eb",
  accentColor: "#f59e0b",
  backgroundColor: "#f8fafc",
}

/** A fixed, built mobile app: three screens, two of them tabs, storing one collection. */
export const MOBILE_PLAN: AppPlan = {
  appName: "Habitly",
  tagline: "Small habits, every day",
  summary: "A habit tracker that lets people add daily habits, check them off, and see their streaks.",
  targetUsers: "Busy adults who want to build a few steady daily routines",
  navigation: "tabs",
  design,
  screens: [
    {
      id: "home",
      name: "Today",
      purpose: "Shows today's habits so the person can check them off.",
      keyElements: ["Greeting with today's date", "List of today's habits with check boxes", "Add habit button"],
      layout: "home",
      navigatesTo: ["habit-detail"],
      tab: { label: "Today", icon: "today-outline" },
    },
    {
      id: "habits",
      name: "All Habits",
      purpose: "Lists every habit with its current streak.",
      keyElements: ["Search field", "Habit rows with streak counts", "Empty state with an add action"],
      layout: "list",
      navigatesTo: ["habit-detail"],
      tab: { label: "Habits", icon: "list-outline" },
    },
    {
      id: "habit-detail",
      name: "Habit Detail",
      purpose: "Shows one habit's streak and lets the person edit or delete it.",
      keyElements: ["Streak ring", "Edit habit form", "Delete button with confirmation"],
      layout: "detail",
      navigatesTo: [],
      tab: null,
    },
  ],
  themePackage: fallbackThemePackage(design),
  collections: [
    {
      name: "habits",
      typeName: "Habit",
      fields: [
        { name: "title", type: "string", references: null },
        { name: "streak", type: "number", references: null },
        { name: "doneToday", type: "boolean", references: null },
        { name: "tags", type: "string[]", references: null },
      ],
      items: [
        { id: "habit-1", title: "Drink water", streak: 12, doneToday: true, tags: ["health"] },
        { id: "habit-2", title: "Read 10 pages", streak: 4, doneToday: false, tags: ["learning"] },
        { id: "habit-3", title: "Evening walk", streak: 0, doneToday: false, tags: ["health", "outdoors"] },
      ],
      shared: false,
    },
  ],
  components: [
    {
      name: "HabitCard",
      purpose: "Draws one habit with its title, streak, and a check box.",
      code: `import { Pressable, StyleSheet, Text } from "react-native";

import { colors } from "@/theme";
import type { Habit } from "@/data/schema";

export type HabitCardProps = {
  habit: Habit;
  onPress?: () => void;
};

export default function HabitCard({ habit, onPress }: HabitCardProps) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.card}>
      <Text style={styles.title}>{habit.title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: 16, padding: 16 },
  title: { color: colors.text, fontSize: 17 },
});
`,
    },
  ],
  pendingChanges: null,
  backend: null,
}

export const MOBILE_PLANNER_STATE: PlannerState = {
  status: "ready",
  platform: "ios-android",
  plan: MOBILE_PLAN,
  builtScreens: 3,
  rows: [
    { name: "Today", code: `import HabitCard from "@/components/HabitCard";\nexport default function TodayScreen() { return null; }\n` },
    { name: "All Habits", code: `import HabitCard from "@/components/HabitCard";\nexport default function AllHabitsScreen() { return null; }\n` },
    { name: "Habit Detail", code: `export default function HabitDetailScreen() { return null; }\n` },
  ],
  assetNames: [],
  backend: {
    available: false,
    accountConnected: false,
    state: "disconnected",
    services: [],
    dashboardUrl: null,
    error: null,
  },
  account: { plan: "free", credits: 100 },
  services: [],
  serverRoutes: [],
  integrations: true,
}

const SERVER_ROUTE: PlannedServerRoute = {
  id: "habit-tips",
  path: "app/api/habits/tips+api.ts",
  purpose: "Suggests three short tips for keeping up the person's habit.",
  kind: "function",
  services: ["openai", "backend"],
  access: "signed_in",
}

/** The same app on stack navigation, running on its CloudHike backend with one server function. */
export const MOBILE_PLAN_WITH_BACKEND: AppPlan = {
  ...MOBILE_PLAN,
  navigation: "stack",
  screens: MOBILE_PLAN.screens.map((screen) => ({ ...screen, tab: null })),
  serverRoutes: [SERVER_ROUTE],
  backend: {
    apiPath: "/api/apps/proj-guard/data",
    authUrl: "https://auth.cloudhike.test/api/auth",
    authKey: "public-auth-key",
    services: ["postgres", "auth", "storage"],
  },
}

export const MOBILE_SERVER_TARGET: ServerTarget = { kind: "sandbox", projectId: "proj-guard", token: "sandbox-token" }

const CONNECTED_BACKEND: BackendStatus = {
  available: true,
  accountConnected: true,
  state: "ready",
  services: [
    { type: "postgres", status: "running" },
    { type: "auth", status: "running" },
    { type: "storage", status: "running" },
  ],
  dashboardUrl: "https://cloudhike.test/projects/proj-guard",
  error: null,
}

const OPENAI_SERVICE: PlannerService = {
  slug: "openai",
  name: "OpenAI",
  status: "connected",
  fields: [
    { name: "OPENAI_API_KEY", set: true },
    { name: "OPENAI_ORG_ID", set: false },
  ],
}

/** A new project before its first plan, as every new mobile project's first prompt sees it. */
export const MOBILE_FRESH_PLANNER_STATE: PlannerState = {
  status: "planning",
  platform: "ios-android",
  plan: null,
  builtScreens: 0,
  rows: [],
  assetNames: ["habit-sketch.png"],
  backend: {
    available: true,
    accountConnected: false,
    state: "disconnected",
    services: [],
    dashboardUrl: null,
    error: null,
  },
  account: { plan: "free", credits: 100 },
  services: [],
  serverRoutes: [],
  integrations: true,
}

/** A built app with its CloudHike backend connected, one outside service, and one server function. */
export const MOBILE_CONNECTED_PLANNER_STATE: PlannerState = {
  ...MOBILE_PLANNER_STATE,
  plan: MOBILE_PLAN_WITH_BACKEND,
  backend: CONNECTED_BACKEND,
  account: { plan: "pro", credits: 640 },
  services: [OPENAI_SERVICE],
  serverRoutes: [SERVER_ROUTE],
}
