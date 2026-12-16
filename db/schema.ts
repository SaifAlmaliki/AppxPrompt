import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  SCREEN_LAYOUTS,
  SCREEN_STATUSES,
  SERVER_ROUTE_KINDS,
  type AgentEvent,
  type AppPlan,
} from "@/lib/agent-protocol";
import type { Locale } from "@/i18n/config";
import { BACKEND_STATES, type BackendServiceStatus } from "@/lib/backend-protocol";
import { CREDIT_REASONS, FREE_SIGNUP_CREDITS, PLAN_IDS } from "@/lib/plans";
import { PROJECT_PLATFORMS, PROJECT_STATUSES } from "@/lib/projects";
import type { GateFailure, GateStep, PageAccess, PageKind, PageStage, SitePlan } from "@/lib/site-protocol";
import type { CallDiagnostic } from "@/lib/sandbox/diagnostic";
import type { ServerCallErrorCode } from "@/lib/server-routes/activity-protocol";
import type { ServiceDefinition } from "@/lib/services/protocol";
import { APP_BUILD_FORMATS, APP_BUILD_PLATFORMS, APP_BUILD_STATUSES, WEB_PUBLISH_STATUSES } from "@/lib/publish-protocol";
import { SITE_PUBLISH_STATUSES, type SitePublishStep } from "@/lib/site-publish-protocol";
import type { SiteDeploymentFile } from "@/lib/publish/site/vercel";

export const userPlan = pgEnum("user_plan", PLAN_IDS);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  /** The user's id in CloudHike Auth. */
  authUserId: text("auth_user_id").notNull().unique(),
  name: text("name"),
  email: text("email").notNull().unique(),
  /** Credits that never expire. Spent after `monthlyCredits`. */
  credits: integer("credits").default(FREE_SIGNUP_CREDITS).notNull(),
  /** Pro's credits for the current period. Replaced at each renewal, and gone when Pro ends. */
  monthlyCredits: integer("monthly_credits").default(0).notNull(),
  plan: userPlan("plan").default("free").notNull(),
  stripeCustomerId: text("stripe_customer_id").unique(),
  /** The subscription that makes this person Pro. Null on Free. */
  stripeSubscriptionId: text("stripe_subscription_id"),
  currentPeriodEnd: timestamp("current_period_end"),
  /** They've downgraded: Pro lasts until `currentPeriodEnd`, and then they're on Free. */
  cancelAtPeriodEnd: boolean("cancel_at_period_end").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const creditReason = pgEnum("credit_reason", CREDIT_REASONS);

/** Every change to a person's credits. */
export const creditTransactions = pgTable(
  "credit_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Kept after the project is deleted, since the credits were still spent. */
    projectId: uuid("project_id"),
    /** Negative when spent. */
    amount: integer("amount").notNull(),
    /** Both kinds of credit, after this change. */
    balanceAfter: integer("balance_after").notNull(),
    reason: creditReason("reason").notNull(),
    /** What this is for, so a retried request or a repeated webhook can't apply it twice. */
    reference: text("reference").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("credit_transactions_user_id_idx").on(table.userId)]
);

export const projectPlatform = pgEnum("project_platform", PROJECT_PLATFORMS);
export const projectStatus = pgEnum("project_status", PROJECT_STATUSES);
export const messageRole = pgEnum("message_role", ["user", "assistant"]);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    platform: projectPlatform("platform").notNull(),
    /** The language of the person's latest message, which the agent's fixed chat messages are written in. Null on projects from before it was kept. */
    chatLanguage: text("chat_language").$type<Locale>(),
    status: projectStatus("status").default("planning").notNull(),
    /** The latest plan from the agent; null until it proposes one. An app's `AppPlan` (read it with `mobilePlanOf`) or a website's `SitePlan` (`isSitePlan`). */
    plan: jsonb("plan").$type<AppPlan | SitePlan>(),
    /** A website the owner renamed by hand, so its plan no longer names it. Mobile code never reads or writes it. */
    titleByOwner: boolean("title_by_owner").default(false).notNull(),
    /** Listed on the home page, where anyone can run it on sample data. Only its owner can change this. */
    isPublic: boolean("is_public").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("projects_user_id_idx").on(table.userId),
    index("projects_public_idx").on(table.id).where(sql`is_public`),
  ]
);

/** Reference files the user attached; the bytes live in CloudHike Storage. */
export const projectAssets = pgTable(
  "project_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    storageKey: text("storage_key").notNull().unique(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("project_assets_project_id_idx").on(table.projectId)]
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    content: text("content").notNull(),
    /** The plan this assistant message proposed, so revisions stay in the chat history. */
    plan: jsonb("plan").$type<AppPlan>(),
    /** The site plan this assistant message of a website project proposed. */
    sitePlan: jsonb("site_plan").$type<SitePlan>(),
    /** Finished with by a completed build: still shown in the chat, but the agent no longer reads it. */
    handled: boolean("handled").default(false).notNull(),
    /** From before the person started a new session: neither shown nor read by the agent. */
    archived: boolean("archived").default(false).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("messages_project_id_idx").on(table.projectId)]
);

export const screenStatus = pgEnum("screen_status", SCREEN_STATUSES);
export const screenLayout = pgEnum("screen_layout", SCREEN_LAYOUTS);

/** One generated screen of a project's app, built in `position` order. */
export const screens = pgTable(
  "screens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    status: screenStatus("status").default("pending").notNull(),
    layout: screenLayout("layout").default("home").notNull(),
    filePath: text("file_path").notNull(),
    code: text("code"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("screens_project_id_idx").on(table.projectId),
    uniqueIndex("screens_project_slug_idx").on(table.projectId, table.slug),
  ]
);

export const serverRouteKind = pgEnum("server_route_kind", SERVER_ROUTE_KINDS);

/** One server function, agent or helper of a project's app, written as a file of its server. */
export const serverRoutes = pgTable(
  "server_routes",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    kind: serverRouteKind("kind").notNull(),
    purpose: text("purpose").notNull(),
    code: text("code"),
    status: screenStatus("status").default("pending").notNull(),
    /** How the one try of this function in the sandbox went: "passed", "failed" or "skipped". Null until tried. */
    selfTest: text("self_test"),
    /** For a failed try, what went wrong in a plain sentence. For a skipped one, why. */
    selfTestDetail: text("self_test_detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.path] })]
);

/**
 * The owner's recent server function calls, for the Activity panel. A row holds nothing
 * from the call itself: no body, header, query string, address or token. The newest 200
 * per project are kept.
 */
export const serverRouteCalls = pgTable(
  "server_route_calls",
  {
    id: serial("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** The API URL's path, never with a query string. */
    path: text("path").notNull(),
    method: text("method").notNull(),
    status: integer("status").notNull(),
    errorCode: text("error_code").$type<ServerCallErrorCode>(),
    service: text("service"),
    durationMs: integer("duration_ms").notNull(),
    /** Hosts the function reached (never paths, queries, headers or bodies) and the scrubbed first line of what it threw. */
    detail: jsonb("detail").$type<CallDiagnostic>(),
    /** A website's call: from the preview or the live site. Null for an app's call. */
    source: text("source").$type<"preview" | "live">(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("server_route_calls_project_id_idx").on(table.projectId, table.id)]
);

/** The sandbox a project's server routes run in while the owner tests the app, and how long it has run today. */
export const projectSandboxes = pgTable("project_sandboxes", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  sandboxId: text("sandbox_id"),
  domain: text("domain"),
  signature: text("signature"),
  startingUntil: timestamp("starting_until"),
  sessionStartedAt: timestamp("session_started_at"),
  deadlineAt: timestamp("deadline_at"),
  /** The UTC day `usageMs` counts, as YYYY-MM-DD. */
  usageDay: text("usage_day"),
  usageMs: integer("usage_ms").default(0).notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

/** One file of a website project's source, by its path from the site's root. */
export const siteFiles = pgTable(
  "site_files",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    content: text("content").notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.path] })]
);

/** The sandbox a website project's live preview runs in, and how long it has run today. */
export const siteSandboxes = pgTable(
  "site_sandboxes",
  {
    projectId: uuid("project_id")
      .primaryKey()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sandboxId: text("sandbox_id"),
    domain: text("domain"),
    startingUntil: timestamp("starting_until"),
    sessionStartedAt: timestamp("session_started_at"),
    deadlineAt: timestamp("deadline_at"),
    /** The UTC day `usageMs` counts, as YYYY-MM-DD. */
    usageDay: text("usage_day"),
    usageMs: integer("usage_ms").default(0).notNull(),
    /** Starts that failed in a row since the last one that worked, and when the latest did. */
    failureCount: integer("failure_count").default(0).notNull(),
    lastFailedAt: timestamp("last_failed_at"),
    /** The UTC day `buildUsageMs` counts, as YYYY-MM-DD. */
    buildUsageDay: text("build_usage_day"),
    /**
     * How long builds have kept this project's sandbox running on `buildUsageDay`. The allowance is checked against
     * the person's total in `site_preview_usage.build_usage_ms`; this is the project's share of it.
     */
    buildUsageMs: integer("build_usage_ms").default(0).notNull(),
    /** Which allowance paid for the current session, so unused time goes back to it. */
    chargedTo: text("charged_to").$type<"preview" | "build">().default("preview").notNull(),
    /**
     * A sha256 of the credential names and values the running VM was started with (never a value), so a build or
     * publish that held off stopping it after the credentials changed can tell it's stale when it ends.
     */
    credentialsFingerprint: text("credentials_fingerprint"),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("site_sandboxes_deadline_at_idx").on(table.deadlineAt)]
);

/**
 * How long a person's website previews (`usageMs`) and website builds (`buildUsageMs`) have kept sandboxes running on
 * one UTC day (YYYY-MM-DD), across all their projects.
 */
export const sitePreviewUsage = pgTable(
  "site_preview_usage",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    usageMs: integer("usage_ms").default(0).notNull(),
    buildUsageMs: integer("build_usage_ms").default(0).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })]
);

/** One planned page of a website project and where its build is. The code lives in site_files. */
export const sitePages = pgTable(
  "site_pages",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull(),
    name: text("name").notNull(),
    path: text("path").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").$type<PageKind>().notNull(),
    access: text("access").$type<PageAccess>().notNull(),
    status: screenStatus("status").default("pending").notNull(),
    stage: text("stage").$type<PageStage>().default("write").notNull(),
    /** Fixes made after a failed check in this build. */
    fixRounds: integer("fix_rounds").default(0).notNull(),
    /** What the design review fixed, one per line. */
    reviewNotes: text("review_notes"),
    /** The code an edited page had before its rebuild, so a failed rebuild can put it back. */
    previousCode: text("previous_code"),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.pageId] })]
);

export const buildStatus = pgEnum("build_status", ["active", "finished"]);

/** One build of a project's screens, run by CloudHike Jobs one step at a time. */
export const builds = pgTable(
  "builds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: buildStatus("status").default("active").notNull(),
    /** The Jobs run for the current step. */
    jobId: text("job_id"),
    /** The current step. Deliveries of earlier steps are duplicates. */
    step: integer("step").default(1).notNull(),
    /** Held by the execution allowed to write. A newer delivery of the step takes it over. */
    lease: uuid("lease"),
    lastSeq: integer("last_seq").default(0).notNull(),
    /** What this build was charged, so a failure can give back what it didn't finish. */
    creditsCharged: integer("credits_charged").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("builds_one_active_idx")
      .on(table.projectId)
      .where(sql`status = 'active'`),
  ]
);

/** What a build has streamed so far, in order. Browsers read this to follow the build. */
export const buildEvents = pgTable(
  "build_events",
  {
    buildId: uuid("build_id")
      .notNull()
      .references(() => builds.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    event: jsonb("event").$type<AgentEvent>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.buildId, table.seq] })]
);

/** Where a website build's quality gate is. Its pages' progress is in site_pages. */
export const siteBuilds = pgTable("site_builds", {
  buildId: uuid("build_id")
    .primaryKey()
    .references(() => builds.id, { onDelete: "cascade" }),
  gateRounds: integer("gate_rounds").default(0).notNull(),
  gatePassed: boolean("gate_passed").default(false).notNull(),
  /** The gate command running now, one per Jobs delivery. Null before the gate starts. */
  gateStep: text("gate_step").$type<GateStep>(),
  gateFailure: jsonb("gate_failure").$type<GateFailure>(),
  /** Deliveries spent waiting for the preview sandbox to start. */
  vmWaits: integer("vm_waits").default(0).notNull(),
  vmUnavailable: boolean("vm_unavailable").default(false).notNull(),
});

/** A person's link to their CloudHike workspace. One token per person: connecting again replaces it. */
export const cloudhikeConnections = pgTable("cloudhike_connections", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Encrypted with `lib/cloudhike/crypto.ts`. */
  accessToken: text("access_token").notNull(),
  mcpUrl: text("mcp_url").notNull(),
  apiUrl: text("api_url").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

export const backendState = pgEnum("backend_state", BACKEND_STATES);

/** The CloudHike backend of one generated app. */
export const projectBackends = pgTable("project_backends", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  state: backendState("state").default("linked").notNull(),
  /** Kept after disconnecting, so connecting again reuses the same CloudHike project. */
  cloudhikeProjectId: text("cloudhike_project_id"),
  cloudhikeProjectSlug: text("cloudhike_project_slug"),
  services: jsonb("services").$type<BackendServiceStatus[]>().default([]).notNull(),
  /** The project's .env as JSON, encrypted with `lib/cloudhike/crypto.ts`. Null unless it's in use. */
  environment: text("environment"),
  error: text("error"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

/** A third-party service a generated app uses, and which hosts the person has approved it to reach. */
export const projectServices = pgTable(
  "project_services",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    definition: jsonb("definition").$type<ServiceDefinition>().notNull(),
    approvedHosts: text("approved_hosts").array().default([]).notNull(),
    checkResult: text("check_result").$type<"ok" | "rejected">(),
    checkedAt: timestamp("checked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.slug] })]
);

/** One value of a service. Sealed with `lib/cloudhike/crypto.ts` unless `kind` is "public". */
export const projectCredentials = pgTable(
  "project_credentials",
  {
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    serviceSlug: text("service_slug").notNull(),
    kind: text("kind").$type<"secret" | "public" | "oauth_token">().notNull(),
    value: text("value").notNull(),
    hint: text("hint"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.name] }),
    foreignKey({
      columns: [table.projectId, table.serviceSlug],
      foreignColumns: [projectServices.projectId, projectServices.slug],
    }).onDelete("cascade"),
  ]
);
/** Someone a project was shared with. They can open it and download it, but only its owner can change it. */
export const projectShares = pgTable(
  "project_shares",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index("project_shares_user_id_idx").on(table.userId),
  ]
);

/** A person's link to their GitHub account. One token per person: connecting again replaces it. */
export const githubConnections = pgTable("github_connections", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Encrypted with `lib/cloudhike/crypto.ts`. */
  accessToken: text("access_token").notNull(),
  login: text("login").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

/** The GitHub repository a project pushes to, and what the last push sent there. */
export const projectGithubRepos = pgTable("project_github_repos", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  owner: text("owner").notNull(),
  name: text("name").notNull(),
  lastBranch: text("last_branch"),
  lastCommitSha: text("last_commit_sha"),
  lastPushedAt: timestamp("last_pushed_at"),
  /** Each file's git blob id as last pushed by path, or null if it was removed. Null until the first push. */
  pushedFiles: jsonb("pushed_files").$type<Record<string, string | null>>(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

/** A person's link to their Expo account. One token per person: connecting again replaces it. */
export const expoConnections = pgTable("expo_connections", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Encrypted with `lib/cloudhike/crypto.ts`. */
  accessToken: text("access_token").notNull(),
  /** The Expo account that owns this person's EAS projects. */
  accountName: text("account_name").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

/** A project's native identity. Set once at its first build, because the stores tie an app to these ids for good. */
export const projectPublishing = pgTable("project_publishing", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  androidPackage: text("android_package").notNull(),
  iosBundleIdentifier: text("ios_bundle_identifier").notNull(),
  /** The last version asked for, which `app.json` carries on every export. */
  version: text("version").notNull(),
  easOwner: text("eas_owner").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

export const appBuildPlatform = pgEnum("app_build_platform", APP_BUILD_PLATFORMS);
export const appBuildFormat = pgEnum("app_build_format", APP_BUILD_FORMATS);
export const appBuildStatus = pgEnum("app_build_status", APP_BUILD_STATUSES);

/** One native build of an app, run by EAS. `builds` is the agent's screen generation. */
export const appBuilds = pgTable(
  "app_builds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: appBuildPlatform("platform").notNull(),
    format: appBuildFormat("format").notNull(),
    version: text("version").notNull(),
    status: appBuildStatus("status").default("queued").notNull(),
    /** The EAS workflow run this build follows. `easBuildId` is only known once that run has started its build. */
    easRunId: text("eas_run_id"),
    easBuildId: text("eas_build_id"),
    artifactUrl: text("artifact_url"),
    error: text("error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("app_builds_project_id_idx").on(table.projectId),
    // Two at once would race for the app's next versionCode.
    uniqueIndex("app_builds_one_active_idx")
      .on(table.projectId)
      .where(sql`status in ('queued', 'building')`),
  ]
);

export type User = typeof users.$inferSelect;
export const webPublishStatus = pgEnum("web_publish_status", WEB_PUBLISH_STATUSES);

/** A project's website on EAS Hosting. One row per project: publishing again updates the same site. */
export const webPublishes = pgTable("web_publishes", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  status: webPublishStatus("status").notNull(),
  /** The EAS workflow run of the latest publish. Null until the project has reached Expo. */
  easRunId: text("eas_run_id"),
  /** The address the latest publish is going to, used if Expo's run doesn't report one. */
  targetUrl: text("target_url"),
  /** The address that's online now. Unlike the status, a failed update doesn't change it. */
  liveUrl: text("live_url"),
  error: text("error"),
  startedAt: timestamp("started_at").notNull(),
  publishedAt: timestamp("published_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

export const sitePublishStatus = pgEnum("site_publish_status", SITE_PUBLISH_STATUSES);

/** A website project's published site, a project of the sites team on Vercel. One row per project: publishing again updates the same site. */
export const sitePublishes = pgTable(
  "site_publishes",
  {
    projectId: uuid("project_id")
      .primaryKey()
      .references(() => projects.id, { onDelete: "cascade" }),
    vercelProjectId: text("vercel_project_id"),
    /** The site's address is `<name>.<SITES_DOMAIN>`. */
    name: text("name"),
    status: sitePublishStatus("status").default("idle").notNull(),
    /** The step of the publish that's running. Null unless deploying. */
    step: text("step").$type<SitePublishStep>(),
    /**
     * Where the running publish is within its step, and how often that stage was retried: one Jobs delivery each.
     * Written and read only by lib/publish/site/publish.ts, as a `StageToken` (see "The stage token" there).
     */
    gateStep: text("gate_step"),
    /** The publish allowed to write. An older one's writes are ignored. */
    attemptId: uuid("attempt_id"),
    deploymentId: text("deployment_id"),
    /** The address that's online now. Set only once a deployment is ready, and a failed update doesn't change it. */
    liveUrl: text("live_url"),
    /** A `storeFailure` envelope. */
    error: text("error"),
    /** The failed build's output, with secrets scrubbed, at most 8000 characters. */
    errorOutput: text("error_output"),
    /** The owner's preference. Free sites show the badge whatever it says. */
    badge: boolean("badge").default(true).notNull(),
    customDomain: text("custom_domain"),
    /**
     * A `CustomDomainStatus`. "verifying-ownership" (or null) is a claim AppxPrompt's ownership record hasn't proved:
     * it blocks no one, and a proven owner takes the domain over from it.
     */
    customDomainStatus: text("custom_domain_status"),
    /**
     * A custom domain replacing `customDomain`, until it's connected (D4): the old pair keeps serving while both are
     * on the project, and a publish keeps both. Connecting it moves it to `customDomain` and takes the old pair off.
     */
    pendingDomain: text("pending_domain"),
    /** `pendingDomain`'s `CustomDomainStatus`, as `customDomainStatus` is the custom domain's. */
    pendingDomainStatus: text("pending_domain_status"),
    startedAt: timestamp("started_at"),
    checkedAt: timestamp("checked_at"),
    publishedAt: timestamp("published_at"),
    suspendedAt: timestamp("suspended_at"),
    suspendedBy: integer("suspended_by").references(() => users.id, { onDelete: "set null" }),
    suspendedReason: text("suspended_reason"),
    /** The files of the deployment that's online now, so it can be deployed again without a new build. */
    liveFiles: jsonb("live_files").$type<SiteDeploymentFile[]>(),
    /** The files the running publish uploaded. They become `liveFiles` once its deployment is ready. */
    uploadFiles: jsonb("upload_files").$type<SiteDeploymentFile[]>(),
    /** The site's environment changed while a publish was running, so it's applied when that publish finishes. */
    envStale: boolean("env_stale").default(false).notNull(),
    /**
     * `siteEnvFingerprint` of the services' env the last env sync sent, so a credential change that changes none of it
     * redeploys nothing. Cleared when that publish fails, is stopped or the site is suspended: unknown, so the next
     * change redeploys.
     */
    envFingerprint: text("env_fingerprint"),
    /**
     * `siteFilesFingerprint` of the stored files the last full publish shipped, so a redeploy that would have to
     * publish in full can tell whether the owner changed them since (Ruling DRAFTS). Cleared when that publish fails,
     * is stopped or the site is suspended: unknown, which counts as changed.
     */
    filesFingerprint: text("files_fingerprint"),
    /** The UTC day (YYYY-MM-DD) `redeployCount` counts. */
    redeployDay: date("redeploy_day"),
    redeployCount: integer("redeploy_count").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("site_publishes_name_idx").on(table.name),
    // One site per proven custom domain, whatever its case (D5). Claims not proved yet are left out, so they block no
    // one; a claim across the two columns, or of a pair's other name, is guarded by `dbSiteDomainStore.claimDomain`.
    uniqueIndex("site_publishes_custom_domain_idx")
      .on(sql`lower(custom_domain)`)
      .where(sql`custom_domain is not null and custom_domain_status <> 'verifying-ownership'`),
    uniqueIndex("site_publishes_pending_domain_idx")
      .on(sql`lower(pending_domain)`)
      .where(sql`pending_domain is not null and pending_domain_status <> 'verifying-ownership'`),
  ]
);

/**
 * How often one visitor sent one of a published site's forms in the current window. `subject` is the visitor's
 * address hashed with the project's server key, never the address itself. Rows older than a day are pruned.
 */
export const siteRateLimits = pgTable(
  "site_rate_limits",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    subject: text("subject").notNull(),
    windowStart: timestamp("window_start").notNull(),
    count: integer("count").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.bucket, table.subject] }),
    index("site_rate_limits_project_id_window_start_idx").on(table.projectId, table.windowStart),
  ]
);

/** A site's former name, held for 90 days from anyone but `userId` so its address can't be taken over at once. */
export const releasedSiteNames = pgTable("released_site_names", {
  name: text("name").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  releasedAt: timestamp("released_at").notNull(),
});

/** How many site publishes a person started on one UTC day (YYYY-MM-DD), across all their projects. */
export const sitePublishUsage = pgTable(
  "site_publish_usage",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })]
);

export type NewUser = typeof users.$inferInsert;
export type Project = typeof projects.$inferSelect;
export type ProjectAsset = typeof projectAssets.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Screen = typeof screens.$inferSelect;
export type ServerRoute = typeof serverRoutes.$inferSelect;
export type ServerRouteCall = typeof serverRouteCalls.$inferSelect;
export type ProjectSandbox = typeof projectSandboxes.$inferSelect;
export type SiteSandbox = typeof siteSandboxes.$inferSelect;
export type SitePage = typeof sitePages.$inferSelect;
export type SiteBuild = typeof siteBuilds.$inferSelect;
export type ProjectBackend = typeof projectBackends.$inferSelect;
export type ProjectService = typeof projectServices.$inferSelect;
export type ProjectPublishing = typeof projectPublishing.$inferSelect;
export type AppBuild = typeof appBuilds.$inferSelect;
export type WebPublish = typeof webPublishes.$inferSelect;
export type SitePublish = typeof sitePublishes.$inferSelect;
export type ReleasedSiteName = typeof releasedSiteNames.$inferSelect;
export type SiteRateLimit = typeof siteRateLimits.$inferSelect;
