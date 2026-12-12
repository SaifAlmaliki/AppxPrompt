// Writes a generated site's lib/backend/ and components/appx/: the same contract and hooks as a mobile app's
// backend. The data lives in the visitor's browser until the site gets a CloudHike backend, then in CloudHike.

import type { DataCollection } from "@/lib/agent-protocol"
import type { SiteFile } from "@/lib/generated-site/files"
import { checkSiteCollections, validSeedItems } from "@/lib/generated-site/generate/data"
import { SITE_BACKEND_READY, SITE_SYNC_INTERVAL_MS, SITE_SYNC_MESSAGE } from "@/lib/site-backend-protocol"
import type { SiteBackend, SiteLocale, SitePlan } from "@/lib/site-protocol"

/** How long the browser waits for the site's backend before it gives up on a request. */
export const BACKEND_TIMEOUT_MS = 15_000

export type SiteBackendCopy = {
  needsBackend: string
  signInNotSetUp: string
  unreachable: string
  clientOnly: string
  signInTitle: string
  signInAction: string
  keyReused: string
  uploadsNotReady: string
  signInRequired: string
  linkExpired: string
  ownerOnlyTitle: string
  ownerOnlyBody: string
  ownerRequired: string
  forbidden: string
  notFound: string
  badRecord: string
}

/**
 * The words the generated backend shows visitors, picked by the plan's locale when the files are written. Kept apart
 * from SITE_UI_COPY, which ships to the browser inside siteConfig.
 */
export const SITE_BACKEND_COPY: Record<SiteLocale, SiteBackendCopy> = {
  en: {
    needsBackend: "This needs the site's backend. Connect it in AppxPrompt.",
    signInNotSetUp: "Sign-in isn't set up for this site yet.",
    unreachable: "Couldn't reach the site's backend. Try again.",
    clientOnly: "The backend only runs in the browser.",
    signInTitle: "Sign in to see this page",
    signInAction: "Sign in",
    keyReused: "This request was already sent with different details. Start again.",
    uploadsNotReady: "File uploads aren't ready on this site yet.",
    signInRequired: "Sign in to continue.",
    linkExpired: "This admin link has expired. Open the admin again from AppxPrompt.",
    ownerOnlyTitle: "This page is for the site's owner",
    ownerOnlyBody: "Open it from your AppxPrompt workspace with Open admin.",
    ownerRequired: "Open the admin from AppxPrompt to continue.",
    forbidden: "This request didn't come from this site.",
    notFound: "That isn't here any more. Reload and try again.",
    badRecord: "Send the record's fields as a JSON object.",
  },
  ar: {
    needsBackend: "تحتاج هذه الميزة إلى خلفية الموقع. اربطها في AppxPrompt.",
    signInNotSetUp: "تسجيل الدخول غير مُعدّ لهذا الموقع بعد.",
    unreachable: "تعذّر الوصول إلى خلفية الموقع. حاول مرة أخرى.",
    clientOnly: "تعمل الخلفية في المتصفح فقط.",
    signInTitle: "سجّل الدخول لعرض هذه الصفحة",
    signInAction: "تسجيل الدخول",
    keyReused: "أُرسل هذا الطلب من قبل بتفاصيل مختلفة. ابدأ من جديد.",
    uploadsNotReady: "رفع الملفات غير متاح على هذا الموقع بعد.",
    signInRequired: "سجّل الدخول للمتابعة.",
    linkExpired: "انتهت صلاحية رابط الإدارة. افتح لوحة الإدارة مرة أخرى من AppxPrompt.",
    ownerOnlyTitle: "هذه الصفحة لمالك الموقع",
    ownerOnlyBody: "افتحها من مساحة عملك في AppxPrompt عبر «فتح لوحة الإدارة».",
    ownerRequired: "افتح لوحة الإدارة من AppxPrompt للمتابعة.",
    forbidden: "لم يصدر هذا الطلب من هذا الموقع.",
    notFound: "لم يعد هذا موجودًا. أعد التحميل وحاول مرة أخرى.",
    badRecord: "أرسل حقول السجل بصيغة كائن JSON.",
  },
}

export type SiteBackendConfig =
  | { provider: "local" }
  | { provider: "cloudhike"; apiUrl: string; authUrl: string | null; authKey: string | null }

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null)

/**
 * What lib/backend/config.ts holds: the local provider without a backend, otherwise the data API on AppxPrompt and
 * CloudHike Auth. Only public values: the auth key is CloudHike's publishable key, and nothing else is copied.
 */
export function siteBackendConfig(backend: SiteBackend | null | undefined): SiteBackendConfig {
  if (!backend || typeof backend.apiPath !== "string") return { provider: "local" }
  return {
    provider: "cloudhike",
    apiUrl: `${(process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "")}${backend.apiPath}`,
    authUrl: text(backend.authUrl),
    authKey: text(backend.authKey),
  }
}

function appOrigin(): string | null {
  const value = process.env.NEXT_PUBLIC_APP_URL
  if (!value) return null
  try {
    const { origin } = new URL(value.trim())
    return origin === "null" ? null : origin
  } catch {
    return null
  }
}

/**
 * How a repeated insert's details are compared with the record its idempotency key already has, as generated code.
 * The browser's backend and server/data.ts both take this one source, so they always agree.
 */
export const SITE_HOLDS_SOURCE = `const STAMPS = ["id", "createdAt", "updatedAt"];

const isBlank = (value: unknown) => value === null || value === undefined || value === "";

// The same value as the gateway may store it: a blank field can be left out, and a number can come back as text.
function same(a: unknown, b: unknown): boolean {
  if (isBlank(a) && isBlank(b)) return true;
  if (isBlank(a) || isBlank(b)) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  }
  if (typeof a === "object" || typeof b === "object") {
    if (typeof a !== "object" || typeof b !== "object") return false;
    const one = a as Record<string, unknown>;
    const other = b as Record<string, unknown>;
    return [...new Set([...Object.keys(one), ...Object.keys(other)])].every((key) => same(one[key], other[key]));
  }
  return a === b || String(a) === String(b);
}

// Whether a stored record holds what was sent, as JSON carried it, apart from the fields every record gets.
function holds(record: Record<string, unknown>, sent: Record<string, unknown>): boolean {
  const values = JSON.parse(JSON.stringify(sent)) as Record<string, unknown>;
  return Object.keys(values).every((key) => STAMPS.includes(key) || same(values[key], record[key]));
}
`

/**
 * Which ids no record can have, as generated code: the ones a data address can't hold. server/data.ts, the admin's
 * record routes and its hook all take this one source.
 */
export const SITE_NO_ID_SOURCE = `// An id the data API's address can't hold, so no record has it.
const isNoId = (id: unknown) => typeof id !== "string" || id === "" || id === "." || id === "..";
`

const TYPES_FILE = `// The contract between the site and its backend. Pages and hooks only know this,
// so moving from local storage to CloudHike doesn't change them.

export type Document = {
  id: string;
  createdAt?: string;
  updatedAt?: string;
};

export type NewDocument<T extends Document> = Omit<T, "id" | "createdAt" | "updatedAt">;

export interface Collection<T extends Document> {
  /** What's known right now without waiting, so pages can draw straight away. */
  peek(): T[];
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  insert(values: NewDocument<T>): Promise<T>;
  update(id: string, changes: Partial<NewDocument<T>>): Promise<T | null>;
  remove(id: string): Promise<void>;
  subscribe(listener: (items: T[]) => void): () => void;
}

export interface KeyValueStore {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
}

export type StoredFile = { url: string; name: string };

export interface FileStorage {
  /** Takes a file or blob, such as one from a file input. */
  upload(file: Blob, name?: string): Promise<StoredFile>;
  remove(url: string): Promise<void>;
}

export type AuthUser = { id: string; email: string; name: string };

export interface Auth {
  getUser(): Promise<AuthUser | null>;
  signIn(email: string, password: string): Promise<AuthUser>;
  signUp(email: string, password: string, name?: string): Promise<AuthUser>;
  signOut(): Promise<void>;
  subscribe(listener: (user: AuthUser | null) => void): () => void;
}

export interface Mailer {
  /** Emails the signed-in person, and nobody else. */
  sendToMe(subject: string, text: string): Promise<void>;
}

export interface BackendProvider {
  collection<T extends Document>(name: string): Collection<T>;
  keyValue: KeyValueStore;
  storage: FileStorage;
  auth: Auth;
  email: Mailer;
  /** Loads the collections on the page again, for changes made somewhere else. */
  refresh(): void;
  /** The headers that say who's asking, for a call to the site's own server routes. */
  authHeaders(): Promise<Record<string, string>>;
}

/**
 * What a backend call fails with. \`status\` is the HTTP status, or 0 when the backend couldn't be reached.
 * \`code\` is "conflict" when a request's idempotency key was already used for different details, and "unique"
 * when another record already has a unique value, such as a time that was just booked; \`field\` names that field.
 */
export class BackendError extends Error {
  status: number;
  code?: string;
  field?: string;

  constructor(status: number, message: string, code?: string, field?: string) {
    super(message);
    this.name = "BackendError";
    this.status = status;
    this.code = code;
    this.field = field;
  }
}
`

function configFile(backend: SiteBackend | null | undefined): string {
  return `export type BackendConfig =
  | { provider: "local" }
  | { provider: "cloudhike"; apiUrl: string; authUrl: string | null; authKey: string | null };

// Connecting a CloudHike account only changes this file. None of these values are secret.
export const backendConfig: BackendConfig = ${JSON.stringify(siteBackendConfig(backend), null, 2)};

/** AppxPrompt's origin: the only frame the preview's sync messages are taken from. */
export const APP_ORIGIN: string | null = ${JSON.stringify(appOrigin())};
`
}

function seedFile(collections: DataCollection[]): string {
  const seed = Object.fromEntries(collections.map((collection) => [collection.name, validSeedItems(collection)]))
  // Parsed rather than written as object literals, so a field named "__proto__" stays an own property.
  return `// The records a visitor's browser starts with on the local backend.
export const seedData: Record<string, ({ id: string } & Record<string, unknown>)[]> = JSON.parse(
  ${JSON.stringify(JSON.stringify(seed, null, 2))}
);
`
}

const STORAGE_FILE = `// localStorage can throw on any call: in private browsing, when it's full, or when the visitor blocks it.
// A read that throws means it can't be used, so everything stays in memory for the rest of the visit.
// A write that throws usually means it's full: what it holds is still read, and that key lives in memory from then on.

export type KeyStorage = {
  readText(key: string): string | null;
  writeText(key: string, value: string): void;
  removeKey(key: string): void;
  /** Whether this key lives in memory, because writing it failed. */
  inMemory(key: string): boolean;
};

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Keeps values in \`storage\`, the browser's localStorage unless given, or in memory when that can't be used. */
export function createStorage(storage?: Storage | null): KeyStorage {
  // Values that couldn't be written, read before storage. null marks a key removed in memory only.
  const overlay = new Map<string, string | null>();
  let target = storage === undefined ? browserStorage() : storage;

  function write(key: string, value: string | null) {
    if (target && !overlay.has(key)) {
      try {
        if (value === null) target.removeItem(key);
        else target.setItem(key, value);
        return;
      } catch {
        // Kept in memory below.
      }
    }
    overlay.set(key, value);
  }

  return {
    readText(key) {
      if (overlay.has(key)) return overlay.get(key) ?? null;
      if (!target) return null;
      try {
        return target.getItem(key);
      } catch {
        target = null;
        return null;
      }
    },
    writeText: (key, value) => write(key, value),
    removeKey: (key) => write(key, null),
    inMemory: (key) => !target || overlay.has(key),
  };
}

let shared: KeyStorage | null = null;

/** The browser's own storage, made on first use so the server never touches it. */
export function siteStorage(): KeyStorage {
  shared ??= createStorage();
  return shared;
}

export function readText(key: string): string | null {
  return siteStorage().readText(key);
}

export function writeText(key: string, value: string): void {
  siteStorage().writeText(key, value);
}

export function removeKey(key: string): void {
  siteStorage().removeKey(key);
}

/** The stored value, or \`fallback\` when there's none or it isn't valid JSON. */
export function readJson<T>(key: string, fallback: T, storage: KeyStorage = siteStorage()): T {
  const stored = storage.readText(key);
  if (stored === null) return fallback;
  try {
    return JSON.parse(stored) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown, storage: KeyStorage = siteStorage()): void {
  storage.writeText(key, JSON.stringify(value));
}
`

function localFile(copy: SiteBackendCopy): string {
  return `import { seedData } from "./seed";
import { createStorage, type KeyStorage, readJson, siteStorage, writeJson } from "./storage";
import { BackendError } from "./types";
import type { Auth, AuthUser, BackendProvider, Collection, Document, FileStorage, KeyValueStore, NewDocument } from "./types";

const COPY = ${JSON.stringify(copy, null, 2)};

const COLLECTION_PREFIX = "site:collection:";
const VALUE_PREFIX = "site:value:";
const USER_KEY = "site:auth:user";

// A published site without a backend has nowhere to keep accounts, so it never pretends to.
const isProduction = () => process.env.NODE_ENV === "production";

function isRecord(value: unknown): value is Document {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Document).id === "string";
}

function isUser(value: unknown): value is AuthUser {
  if (typeof value !== "object" || value === null) return false;
  const user = value as AuthUser;
  return typeof user.id === "string" && typeof user.email === "string" && typeof user.name === "string";
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

type LocalCollection<T extends Document> = Collection<T> & { reload(): void };

function createCollection<T extends Document>(store: KeyStorage, name: string): LocalCollection<T> {
  const key = COLLECTION_PREFIX + name;
  const seed = (Object.hasOwn(seedData, name) ? seedData[name] : []) as T[];
  const listeners = new Set<(items: T[]) => void>();
  let items = seed;
  let loaded = false;

  // Stored data that isn't a list of records counts as missing, so the seed shows instead.
  function stored(): T[] {
    const value = readJson<unknown>(key, null, store);
    return Array.isArray(value) && value.every(isRecord) ? (value as T[]) : seed;
  }

  function notify() {
    for (const listener of listeners) listener(items);
  }

  function load() {
    if (!loaded) {
      const next = stored();
      loaded = true;
      if (next !== items) {
        items = next;
        notify();
      }
    }
    return items;
  }

  function save(next: T[]) {
    items = next;
    loaded = true;
    writeJson(key, next, store);
    notify();
  }

  return {
    // Only the seed until list() runs, so the server's render and the browser's first render match.
    peek: () => items,
    list: async () => load(),
    async get(id) {
      return load().find((item) => item.id === id) ?? null;
    },
    async insert(values: NewDocument<T>) {
      const now = new Date().toISOString();
      const item = { ...values, id: newId(), createdAt: now, updatedAt: now } as unknown as T;
      save([item, ...load()]);
      return item;
    },
    async update(id, changes) {
      const current = load();
      const existing = current.find((item) => item.id === id);
      if (!existing) return null;
      const updated = { ...existing, ...changes, updatedAt: new Date().toISOString() };
      save(current.map((item) => (item.id === id ? updated : item)));
      return updated;
    },
    async remove(id) {
      save(load().filter((item) => item.id !== id));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload() {
      items = stored();
      loaded = true;
      notify();
    },
  };
}

function createKeyValue(store: KeyStorage): KeyValueStore {
  return {
    async get<T>(key: string) {
      return readJson<T | null>(VALUE_PREFIX + key, null, store);
    },
    async set(key, value) {
      if (value === undefined) store.removeKey(VALUE_PREFIX + key);
      else writeJson(VALUE_PREFIX + key, value, store);
    },
    async remove(key) {
      store.removeKey(VALUE_PREFIX + key);
    },
  };
}

// A website's uploads come later, so the preview refuses them just as the published site does.
const fileStorage: FileStorage = {
  async upload() {
    throw new BackendError(503, COPY.uploadsNotReady);
  },
  async remove() {},
};

function createAuth(store: KeyStorage): Auth {
  const listeners = new Set<(user: AuthUser | null) => void>();

  function setUser(user: AuthUser | null) {
    if (user) writeJson(USER_KEY, user, store);
    else store.removeKey(USER_KEY);
    for (const listener of listeners) listener(user);
    return user;
  }

  // Local accounts are stand-ins for the preview: the browser has nothing to check a password
  // against, so passwords are ignored and never stored.
  function account(email: string, name?: string): AuthUser {
    if (isProduction()) throw new Error(COPY.needsBackend);
    return { id: email.trim().toLowerCase(), email: email.trim(), name: name?.trim() || email.split("@")[0] };
  }

  return {
    async getUser() {
      if (isProduction()) return null;
      const user = readJson<unknown>(USER_KEY, null, store);
      return isUser(user) ? user : null;
    },
    async signIn(email) {
      return setUser(account(email)) as AuthUser;
    },
    async signUp(email, _password, name) {
      return setUser(account(email, name)) as AuthUser;
    },
    async signOut() {
      setUser(null);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Keeps everything in \`storage\`, the browser's localStorage unless given, or in memory when that can't be used. */
export function createLocalProvider(storage?: Storage | null): BackendProvider {
  const store = storage === undefined ? siteStorage() : createStorage(storage);
  const collections = new Map<string, LocalCollection<Document>>();

  // Another tab changed a collection. A key this tab couldn't write keeps what this tab holds.
  if (typeof window !== "undefined")
    window.addEventListener("storage", (event) => {
      const key = (event as StorageEvent).key;
      if (key === null) {
        for (const [name, collection] of collections) if (!store.inMemory(COLLECTION_PREFIX + name)) collection.reload();
      } else if (key.startsWith(COLLECTION_PREFIX) && !store.inMemory(key)) {
        collections.get(key.slice(COLLECTION_PREFIX.length))?.reload();
      }
    });

  return {
    collection<T extends Document>(name: string) {
      if (!collections.has(name)) collections.set(name, createCollection<Document>(store, name));
      return collections.get(name) as unknown as Collection<T>;
    },
    keyValue: createKeyValue(store),
    storage: fileStorage,
    auth: createAuth(store),
    email: {
      async sendToMe() {
        throw new Error(COPY.needsBackend);
      },
    },
    refresh() {
      for (const collection of collections.values()) collection.reload();
    },
    async authHeaders() {
      return {};
    },
  };
}
`
}

function cloudHikeFile(copy: SiteBackendCopy): string {
  return `import { readJson, readText, removeKey, writeJson, writeText } from "./storage";
import { BackendError } from "./types";
import type { Auth, AuthUser, BackendProvider, Collection, Document, FileStorage, KeyValueStore, Mailer, NewDocument } from "./types";

const COPY = ${JSON.stringify(copy, null, 2)};

type CloudHikeConfig = { apiUrl: string; authUrl: string | null; authKey: string | null };

const DEVICE_KEY = "site:backend:device";
const TOKEN_KEY = "site:auth:token";
const USER_KEY = "site:auth:user";
const TIMEOUT_MS = ${BACKEND_TIMEOUT_MS};

type Answer = { message?: unknown; code?: unknown; field?: unknown } | null;

// CloudHike Auth answers any origin without credentials, so the session travels as a bearer token, never a cookie.
async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, credentials: "omit", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new BackendError(0, COPY.unreachable);
  }
}

async function answer(response: Response): Promise<Answer> {
  return response.json().catch(() => null);
}

function failure(status: number, data: Answer): BackendError {
  const message = typeof data?.message === "string" && data.message ? data.message : COPY.unreachable;
  return new BackendError(
    status,
    message,
    typeof data?.code === "string" ? data.code : undefined,
    typeof data?.field === "string" ? data.field : undefined,
  );
}

function isUser(value: unknown): value is AuthUser {
  if (typeof value !== "object" || value === null) return false;
  const user = value as AuthUser;
  return typeof user.id === "string" && typeof user.email === "string" && typeof user.name === "string";
}

${SITE_HOLDS_SOURCE}
export function createCloudHikeProvider(config: CloudHikeConfig): BackendProvider {
  /** What each collection does when someone else is asking: the ones on the page load again, the others forget. */
  const ownerChanges = new Set<() => void>();
  const onScreen = new Set<() => void>();
  const authListeners = new Set<(user: AuthUser | null) => void>();

  let deviceRequest: Promise<string> | null = null;
  function deviceId() {
    deviceRequest ??= (async () => {
      const stored = readText(DEVICE_KEY);
      if (stored) return stored;
      const response = await send(config.apiUrl + "/devices", { method: "POST" });
      const data = (await answer(response)) as { deviceId?: unknown } | null;
      if (!response.ok || typeof data?.deviceId !== "string") throw failure(response.status, data as Answer);
      writeText(DEVICE_KEY, data.deviceId);
      return data.deviceId;
    })().catch((error) => {
      deviceRequest = null;
      throw error;
    });
    return deviceRequest;
  }

  async function identity(): Promise<Record<string, string>> {
    const token = readText(TOKEN_KEY);
    return token ? { authorization: "Bearer " + token } : { "x-device-id": await deviceId() };
  }

  // Counts session changes, so an answer asked for by the previous person can be told apart and dropped.
  let sessionVersion = 0;

  function setSession(token: string | null, user: AuthUser | null) {
    sessionVersion++;
    if (token && user) {
      writeText(TOKEN_KEY, token);
      writeJson(USER_KEY, user);
    } else {
      removeKey(TOKEN_KEY);
      removeKey(USER_KEY);
    }
    for (const listener of authListeners) listener(user);
    // Records belong to whoever is signed in, so every list changes with them.
    for (const ownerChanged of ownerChanges) ownerChanged();
  }

  /** The answer, with the session it was asked for in. */
  async function sessionRequest<R>(path: string, init: { method?: string; body?: unknown } = {}, retried = false): Promise<{ data: R; asked: number }> {
    const asked = sessionVersion;
    const signedIn = readText(TOKEN_KEY) !== null;
    const response = await send(config.apiUrl + path, {
      method: init.method ?? "GET",
      headers: {
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(await identity()),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    // An expired session: carry on as this browser, once.
    if (response.status === 401 && signedIn && !retried) {
      setSession(null, null);
      return sessionRequest<R>(path, init, true);
    }
    const data = await answer(response);
    if (!response.ok) throw failure(response.status, data);
    return { data: data as unknown as R, asked };
  }

  async function request<R>(path: string, init: { method?: string; body?: unknown } = {}): Promise<R> {
    return (await sessionRequest<R>(path, init)).data;
  }

  function createCollection<T extends Document>(name: string): Collection<T> {
    const path = "/collections/" + encodeURIComponent(name);
    const listeners = new Set<(items: T[]) => void>();
    let items: T[] = [];
    let latest = "[]";

    // Only a real change makes a new list, so pages don't draw again for nothing.
    function show(next: T[]) {
      const text = JSON.stringify(next);
      if (text === latest) return;
      latest = text;
      items = next;
      for (const listener of listeners) listener(next);
    }

    async function load() {
      const { data, asked } = await sessionRequest<{ items?: unknown }>(path);
      // Someone else is asking now: their own list is on its way, and this one is never shown.
      if (asked !== sessionVersion) return items;
      show(Array.isArray(data?.items) ? (data.items as T[]) : []);
      return items;
    }

    // Offline or asleep: pages keep what they have, and the next load catches up.
    const refresh = () => {
      load().catch(() => {});
    };
    // A list that isn't on the page isn't asked for, and never shows the previous person's records when it's next drawn.
    ownerChanges.add(() => {
      if (listeners.size > 0) refresh();
      else show([]);
    });

    return {
      peek: () => items,
      list: load,
      async get(id) {
        const known = items.find((item) => item.id === id);
        if (known) return known;
        return request<T>(path + "/" + encodeURIComponent(id)).catch((error) => {
          if (error instanceof BackendError && error.status === 404) return null;
          throw error;
        });
      },
      async insert(values: NewDocument<T>) {
        try {
          const item = await request<T>(path, { method: "POST", body: values });
          show([item, ...items.filter((existing) => existing.id !== item.id)]);
          return item;
        } catch (error) {
          const key = (values as Record<string, unknown>).idempotencyKey;
          if (!(error instanceof BackendError) || error.status !== 409 || error.code !== "unique" || typeof key !== "string" || key === "")
            throw error;
          // Maybe a retry of a request that went through. The gateway names the first unique field it checked,
          // which may be the slot the first request took, so the key is looked up whichever it names.
          // A list that fails says why, such as the backend being unreachable, rather than the bare conflict.
          const listed = await load();
          const earlier = listed.find((item) => (item as Record<string, unknown>).idempotencyKey === key);
          const reused = new BackendError(409, COPY.keyReused, "conflict", "idempotencyKey");
          // Without a record of its own, a taken key belongs to a request this visitor can't see, and a taken slot is taken.
          if (!earlier) throw error.field === "idempotencyKey" ? reused : error;
          if (holds(earlier as Record<string, unknown>, values as Record<string, unknown>)) return earlier;
          throw reused;
        }
      },
      async update(id, changes) {
        const updated = await request<T>(path + "/" + encodeURIComponent(id), { method: "PATCH", body: changes }).catch((error) => {
          if (error instanceof BackendError && error.status === 404) return null;
          throw error;
        });
        if (updated) show(items.map((item) => (item.id === id ? updated : item)));
        return updated;
      },
      async remove(id) {
        await request(path + "/" + encodeURIComponent(id), { method: "DELETE" });
        show(items.filter((item) => item.id !== id));
      },
      subscribe(listener) {
        listeners.add(listener);
        onScreen.add(refresh);
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) onScreen.delete(refresh);
        };
      },
    };
  }

  const collections = new Map<string, Collection<Document>>();

  const keyValue: KeyValueStore = {
    async get<V>(key: string) {
      const data = await request<{ value?: V | null }>("/values/" + encodeURIComponent(key));
      return data?.value ?? null;
    },
    async set(key, value) {
      await request("/values/" + encodeURIComponent(key), { method: "PUT", body: { value } });
    },
    async remove(key) {
      await request("/values/" + encodeURIComponent(key), { method: "DELETE" });
    },
  };

  // The files go to the app's own storage, which the site's Content-Security-Policy doesn't let the browser reach yet.
  const storage: FileStorage = {
    async upload() {
      throw new BackendError(503, COPY.uploadsNotReady);
    },
    async remove(url) {
      await request("/files", { method: "DELETE", body: { url } });
    },
  };

  async function authRequest(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
    if (!config.authUrl) throw new BackendError(503, COPY.signInNotSetUp);
    const response = await send(config.authUrl + path, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        ...(config.authKey !== null ? { "x-api-key": config.authKey } : {}),
        ...(init.token ? { authorization: "Bearer " + init.token } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const data = await answer(response);
    if (!response.ok) throw failure(response.status, data);
    return data as { token?: unknown; user?: { id?: unknown; email?: unknown; name?: unknown } } | null;
  }

  function session(data: Awaited<ReturnType<typeof authRequest>>): AuthUser {
    const user = data?.user;
    if (typeof data?.token !== "string" || typeof user?.id !== "string" || typeof user.email !== "string")
      throw new BackendError(502, COPY.unreachable);
    const signedIn: AuthUser = {
      id: user.id,
      email: user.email,
      name: typeof user.name === "string" && user.name ? user.name : user.email.split("@")[0],
    };
    setSession(data.token, signedIn);
    return signedIn;
  }

  // Pages often sign up with just an email. An omitted name is the part before @,
  // the same as the local accounts, and must never be trimmed while missing.
  function plain(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
  }

  const auth: Auth = {
    async getUser() {
      if (readText(TOKEN_KEY) === null) return null;
      const user = readJson<unknown>(USER_KEY, null);
      return isUser(user) ? user : null;
    },
    async signIn(email, password) {
      return session(await authRequest("/sign-in/email", { method: "POST", body: { email: plain(email), password } }));
    },
    async signUp(email, password, name) {
      const address = plain(email);
      const displayName = plain(name) || address.split("@")[0] || "Account";
      return session(await authRequest("/sign-up/email", { method: "POST", body: { name: displayName, email: address, password } }));
    },
    async signOut() {
      const token = readText(TOKEN_KEY);
      if (token) await authRequest("/sign-out", { method: "POST", body: {}, token }).catch(() => {});
      setSession(null, null);
    },
    subscribe(listener) {
      authListeners.add(listener);
      return () => {
        authListeners.delete(listener);
      };
    },
  };

  const email: Mailer = {
    async sendToMe(subject, text) {
      await request("/email", { method: "POST", body: { subject, text } });
    },
  };

  return {
    collection<T extends Document>(name: string) {
      if (!collections.has(name)) collections.set(name, createCollection<Document>(name));
      return collections.get(name) as unknown as Collection<T>;
    },
    keyValue,
    storage,
    auth,
    email,
    refresh() {
      for (const refresh of onScreen) refresh();
    },
    authHeaders: identity,
  };
}
`
}

function providerFile(copy: SiteBackendCopy): string {
  return `import { createCloudHikeProvider } from "./cloudhike";
import { APP_ORIGIN, backendConfig } from "./config";
import { createLocalProvider } from "./local";
import type { BackendProvider } from "./types";

const CLIENT_ONLY = ${JSON.stringify(copy.clientOnly)};
const BACKEND_READY = ${JSON.stringify(SITE_BACKEND_READY)};
const SYNC_MESSAGE = ${JSON.stringify(SITE_SYNC_MESSAGE)};
const SYNC_INTERVAL_MS = ${SITE_SYNC_INTERVAL_MS};

let current: BackendProvider | null = null;

// What else loads again on each sync, beside the provider's own lists, such as the admin's.
const syncRefreshers = new Set<() => void>();

// While AppxPrompt's preview frames the site, it can ask the site to load its data again every few seconds,
// for changes made somewhere else. Only AppxPrompt's own frame is listened to, and never on the published site.
function followPreview(backend: BackendProvider) {
  if (process.env.NODE_ENV === "production" || !APP_ORIGIN || window.parent === window) return;
  const parent = window.parent;
  let timer: ReturnType<typeof setInterval> | null = null;
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== parent || event.origin !== APP_ORIGIN) return;
    const data = event.data as { type?: unknown; syncing?: unknown } | null;
    if (typeof data !== "object" || data === null || data.type !== SYNC_MESSAGE || typeof data.syncing !== "boolean") return;
    if (data.syncing && timer === null) {
      timer = setInterval(() => {
        backend.refresh();
        for (const refresh of syncRefreshers) refresh();
      }, SYNC_INTERVAL_MS);
    } else if (!data.syncing && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  });
  try {
    parent.postMessage({ type: BACKEND_READY }, APP_ORIGIN);
  } catch {
    // A parent that can't be reached just never asks.
  }
}

/** The site's backend, made the first time it's asked for. Only in the browser: the server has no visitor to keep data for. */
export function getBackend(): BackendProvider {
  if (current) return current;
  if (typeof window === "undefined") throw new Error(CLIENT_ONLY);
  current = backendConfig.provider === "cloudhike" ? createCloudHikeProvider(backendConfig) : createLocalProvider();
  followPreview(current);
  return current;
}

/**
 * Adds what loads again each time AppxPrompt's preview syncs, and gives back what removes it. Only ever run while
 * AppxPrompt frames the site in development. In the browser it starts the backend, which is what follows the preview.
 */
export function onPreviewSync(refresh: () => void): () => void {
  syncRefreshers.add(refresh);
  if (typeof window !== "undefined") getBackend();
  return () => {
    syncRefreshers.delete(refresh);
  };
}

// A provider's own names. \`then\` and symbols are what await, bundlers and dev tools look for on any value.
const isProviderKey = (property: string | symbol): property is string => typeof property === "string" && property !== "then";

const inBrowser = () => typeof window !== "undefined";

function member(property: string) {
  const provider = getBackend();
  const value = Reflect.get(provider, property);
  return typeof value === "function" ? value.bind(provider) : value;
}

/**
 * The same backend for pages that import \`backend\`. Each use asks getBackend(), so importing it starts nothing, and
 * awaiting or looking it over never starts one on the server.
 */
export const backend: BackendProvider = new Proxy({} as BackendProvider, {
  get: (_target, property) => (isProviderKey(property) ? member(property) : undefined),
  has: (_target, property) => inBrowser() && isProviderKey(property) && property in getBackend(),
  ownKeys: () => (inBrowser() ? Reflect.ownKeys(getBackend()).filter(isProviderKey) : []),
  getOwnPropertyDescriptor(_target, property) {
    if (!inBrowser() || !isProviderKey(property) || !Object.hasOwn(getBackend(), property)) return undefined;
    return { value: member(property), writable: true, enumerable: true, configurable: true };
  },
});
`
}

const LIST_STATE_FILE = `/** Whether a list has finished loading with nothing in it, which is when a page shows its empty state. */
export function describeList({
  items,
  loading,
  error,
}: {
  items: readonly unknown[];
  loading: boolean;
  error: Error | null;
}): { empty: boolean } {
  return { empty: !loading && !error && items.length === 0 };
}
`

const HOOKS_FILE = `"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import type { CollectionName, CollectionRecords } from "@/lib/types";

import { backendConfig } from "./config";
import { describeList } from "./list-state";
import { getBackend } from "./provider";
import { seedData } from "./seed";
import type { AuthUser, NewDocument } from "./types";

// The server, and the browser while it hydrates, draw the seed and nobody signed in, so their markup always
// matches. What the browser holds shows straight after, and straight away on a later navigation. The seed is the
// local backend's sample data: on CloudHike every list starts empty, so a visitor never sees made-up records.

const NO_RECORDS: never[] = [];

function seedOf(name: string) {
  return backendConfig.provider === "local" && Object.hasOwn(seedData, name) ? seedData[name] : NO_RECORDS;
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

type ListStatus = { loading: boolean; error: Error | null };

const LOADING: ListStatus = { loading: true, error: null };
const statuses = new Map<string, ListStatus>();
const statusListeners = new Set<() => void>();

function setStatus(name: string, status: ListStatus) {
  const previous = statuses.get(name);
  if (previous && previous.loading === status.loading && previous.error === status.error) return;
  statuses.set(name, status);
  for (const listener of statusListeners) listener();
}

// How many hooks show each collection now.
const mounted = new Map<string, number>();
let watchingSessions = false;

// A session change empties the lists that aren't on the page, so each is loading again until it's next listed,
// rather than showing as empty.
function watchSessions() {
  if (watchingSessions) return;
  watchingSessions = true;
  getBackend().auth.subscribe(() => {
    for (const name of [...statuses.keys()]) if (!mounted.get(name)) setStatus(name, LOADING);
  });
}

function subscribeStatus(listener: () => void) {
  watchSessions();
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

const serverStatus = () => LOADING;

/** A live list of a collection's records, with functions to change them. */
export function useCollection<N extends CollectionName>(name: N) {
  type Item = CollectionRecords[N];
  const subscribe = useCallback(
    (listener: () => void) => {
      mounted.set(name, (mounted.get(name) ?? 0) + 1);
      const unsubscribe = getBackend().collection<Item>(name).subscribe(listener);
      return () => {
        mounted.set(name, (mounted.get(name) ?? 1) - 1);
        unsubscribe();
      };
    },
    [name]
  );
  const items = useSyncExternalStore(
    subscribe,
    () => getBackend().collection<Item>(name).peek(),
    () => seedOf(name) as unknown as Item[]
  );
  const { loading, error } = useSyncExternalStore(subscribeStatus, () => statuses.get(name) ?? LOADING, serverStatus);

  const reload = useCallback(
    () =>
      getBackend()
        .collection<Item>(name)
        .list()
        .then(
          () => setStatus(name, { loading: false, error: null }),
          (reason: unknown) => setStatus(name, { loading: false, error: toError(reason) })
        ),
    [name]
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  const add = useCallback((values: NewDocument<Item>) => getBackend().collection<Item>(name).insert(values), [name]);
  const update = useCallback(
    (id: string, changes: Partial<NewDocument<Item>>) => getBackend().collection<Item>(name).update(id, changes),
    [name]
  );
  const remove = useCallback((id: string) => getBackend().collection<Item>(name).remove(id), [name]);

  const { empty } = describeList({ items, loading, error });
  return { items, loading, error, empty, add, update, remove, reload };
}

/** A single saved value such as a setting, used like useState. */
export function useStoredValue<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(initialValue);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let active = true;
    getBackend()
      .keyValue.get<T>(key)
      .then(
        (stored) => {
          if (!active) return;
          if (stored !== null) setValue(stored);
          setError(null);
          setLoading(false);
        },
        (reason: unknown) => {
          if (!active) return;
          setError(toError(reason));
          setLoading(false);
        }
      );
    return () => {
      active = false;
    };
  }, [key]);

  const save = useCallback(
    async (next: T) => {
      setValue(next);
      try {
        await getBackend().keyValue.set(key, next);
        setError(null);
      } catch (reason) {
        setError(toError(reason));
        throw reason;
      }
    },
    [key]
  );

  return [value, save, { loading, error }] as const;
}

// Undefined until the session has been read. Pages often redirect on \`user\` as soon as
// they open, so one opening later must not see a signed-in person as signed out for a moment.
let knownUser: AuthUser | null | undefined;
let watching = false;
const userListeners = new Set<() => void>();

function sameUser(a: AuthUser | null, b: AuthUser | null) {
  return a === b || (a !== null && b !== null && a.id === b.id && a.email === b.email && a.name === b.name);
}

function learnUser(user: AuthUser | null) {
  if (knownUser !== undefined && sameUser(knownUser, user)) return;
  knownUser = user;
  for (const listener of userListeners) listener();
}

function subscribeUser(listener: () => void) {
  if (!watching) {
    watching = true;
    getBackend().auth.subscribe(learnUser);
  }
  userListeners.add(listener);
  return () => {
    userListeners.delete(listener);
  };
}

const currentUser = () => knownUser ?? null;
const readingUser = () => knownUser === undefined;
const serverUser = () => null;
const serverReadingUser = () => true;

/** The signed-in person, with functions to sign in and out. */
export function useAuth() {
  const user = useSyncExternalStore(subscribeUser, currentUser, serverUser);
  const loading = useSyncExternalStore(subscribeUser, readingUser, serverReadingUser);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let active = true;
    getBackend()
      .auth.getUser()
      .then(learnUser, (reason: unknown) => {
        if (active) setError(toError(reason));
        learnUser(null);
      });
    return () => {
      active = false;
    };
  }, []);

  const signIn = useCallback((email: string, password: string) => getBackend().auth.signIn(email, password), []);
  const signUp = useCallback(
    (email: string, password: string, name?: string) => getBackend().auth.signUp(email, password, name),
    []
  );
  const signOut = useCallback(() => getBackend().auth.signOut(), []);

  return { user, loading, error, signIn, signUp, signOut };
}

/** Saves a file, such as one from a file input, and returns its url. */
export function uploadFile(file: Blob, name?: string) {
  return getBackend().storage.upload(file, name);
}

/** Emails the signed-in person. Only works on the CloudHike backend, with email deployed. */
export function sendEmailToMe(subject: string, text: string) {
  return getBackend().email.sendToMe(subject, text);
}

/** The headers that say who's asking, for a call to the site's own server routes. Empty on the local backend. */
export function authHeaders(): Promise<Record<string, string>> {
  return getBackend().authHeaders();
}
`

const INDEX_FILE = `export { authHeaders, sendEmailToMe, uploadFile, useAuth, useCollection, useStoredValue } from "./hooks";
export { describeList } from "./list-state";
export { backend, getBackend } from "./provider";
export { BackendError } from "./types";
export type * from "./types";
`

/** The generated data client's entry point, which pages and components import as "@/lib/backend". */
export const SITE_BACKEND_INDEX_FILE = "lib/backend/index.ts"

/** The generated wrapper a signed-in page puts its content in. */
export const SIGNED_IN_ONLY_FILE = "components/appx/signed-in-only.tsx"

/** The site's sign-in page, which the header's sign-in link and SignedInOnly lead to. */
export const SITE_SIGN_IN_PATH = "/sign-in"

function signedInOnlyFile(copy: SiteBackendCopy): string {
  return `"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/backend";

const TITLE = ${JSON.stringify(copy.signInTitle)};
const ACTION = ${JSON.stringify(copy.signInAction)};

/** Shows its children to a signed-in visitor, and anyone else a link to sign in that comes back here. */
export function SignedInOnly({
  children,
  signInPath = "${SITE_SIGN_IN_PATH}",
}: {
  children: ReactNode;
  signInPath?: string;
}) {
  const { user, loading } = useAuth();
  const pathname = usePathname() || "/";
  const href = \`\${signInPath}\${signInPath.includes("?") ? "&" : "?"}next=\${encodeURIComponent(pathname)}\`;

  return (
    <>
      {/* React puts it in the head: a signed-in page stays out of search. */}
      <meta name="robots" content="noindex, nofollow" />
      {loading ? (
        <div aria-busy="true" className="container flex flex-col gap-4 py-12">
          <Skeleton className="h-10 w-1/2" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : user ? (
        children
      ) : (
        <section className="mx-auto flex max-w-md flex-col items-center gap-6 px-4 py-16 text-center">
          <h2 className="font-display text-foreground text-title">{TITLE}</h2>
          <Link href={href} className={buttonVariants()}>
            {ACTION}
          </Link>
        </section>
      )}
    </>
  );
}
`
}

/** The files under lib/backend/ and components/appx/ for the plan's collections and backend. */
export function siteBackendFiles(plan: SitePlan): SiteFile[] {
  const collections = Array.isArray(plan.collections) ? plan.collections : []
  checkSiteCollections(collections)
  const copy = SITE_BACKEND_COPY[plan.locale === "ar" ? "ar" : "en"]
  return [
    { path: "lib/backend/types.ts", content: TYPES_FILE },
    { path: "lib/backend/config.ts", content: configFile(plan.backend) },
    { path: "lib/backend/seed.ts", content: seedFile(collections) },
    { path: "lib/backend/storage.ts", content: STORAGE_FILE },
    { path: "lib/backend/local.ts", content: localFile(copy) },
    { path: "lib/backend/cloudhike.ts", content: cloudHikeFile(copy) },
    { path: "lib/backend/provider.ts", content: providerFile(copy) },
    { path: "lib/backend/hooks.ts", content: HOOKS_FILE },
    { path: "lib/backend/list-state.ts", content: LIST_STATE_FILE },
    { path: SITE_BACKEND_INDEX_FILE, content: INDEX_FILE },
    { path: SIGNED_IN_ONLY_FILE, content: signedInOnlyFile(copy) },
  ]
}
