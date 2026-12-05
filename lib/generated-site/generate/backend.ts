// Writes a generated site's lib/backend/: the same contract and hooks as a mobile app's backend, kept in the
// browser's localStorage until the site gets a CloudHike backend.

import type { DataCollection } from "@/lib/agent-protocol"
import type { SiteFile } from "@/lib/generated-site/files"
import { checkSiteCollections, validSeedItems } from "@/lib/generated-site/generate/data"

/** The largest file the local backend keeps, as a data: URL in localStorage. */
export const LOCAL_UPLOAD_MAX_BYTES = 1_000_000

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
}
`

function seedFile(collections: DataCollection[]): string {
  const seed = Object.fromEntries(collections.map((collection) => [collection.name, validSeedItems(collection)]))
  // Parsed rather than written as object literals, so a field named "__proto__" stays an own property.
  return `// The records a visitor's browser starts with on the local backend.
export const seedData: Record<string, ({ id: string } & Record<string, unknown>)[]> = JSON.parse(
  ${JSON.stringify(JSON.stringify(seed, null, 2))}
);
`
}

const LOCAL_FILE = `import { seedData } from "./seed";
import type { Auth, AuthUser, BackendProvider, Collection, Document, FileStorage, KeyValueStore, NewDocument } from "./types";

const COLLECTION_PREFIX = "site:collection:";
const VALUE_PREFIX = "site:value:";
const USER_KEY = "site:auth:user";
const MAX_UPLOAD_BYTES = ${LOCAL_UPLOAD_MAX_BYTES};

type Store = {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
};

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// localStorage can throw on any call: in private browsing, when it's full, or when the visitor blocks it.
// A read that throws means it can't be used, so everything stays in memory for the rest of the visit.
// A write that throws usually means it's full: what it holds is still read, and that key lives in memory from then on.
function createStore(storage: Storage | null): Store {
  // Values that couldn't be written, read before storage. null marks a key removed in memory only.
  const overlay = new Map<string, string | null>();
  let target = storage;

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
    get(key) {
      if (overlay.has(key)) return overlay.get(key) ?? null;
      if (!target) return null;
      try {
        return target.getItem(key);
      } catch {
        target = null;
        return null;
      }
    },
    set: (key, value) => write(key, value),
    remove: (key) => write(key, null),
  };
}

function read(store: Store, key: string): unknown {
  const stored = store.get(key);
  if (stored === null) return null;
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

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

function createCollection<T extends Document>(store: Store, name: string): LocalCollection<T> {
  const key = COLLECTION_PREFIX + name;
  const seed = (Object.hasOwn(seedData, name) ? seedData[name] : []) as T[];
  const listeners = new Set<(items: T[]) => void>();
  let items = seed;
  let loaded = false;

  // Stored data that isn't a list of records counts as missing, so the seed shows instead.
  function stored(): T[] {
    const value = read(store, key);
    return Array.isArray(value) && value.every(isRecord) ? (value as T[]) : seed;
  }

  function load() {
    if (!loaded) {
      items = stored();
      loaded = true;
    }
    return items;
  }

  function notify() {
    for (const listener of listeners) listener(items);
  }

  function save(next: T[]) {
    items = next;
    loaded = true;
    store.set(key, JSON.stringify(next));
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

function createKeyValue(store: Store): KeyValueStore {
  return {
    async get<T>(key: string) {
      return (read(store, VALUE_PREFIX + key) ?? null) as T | null;
    },
    async set(key, value) {
      if (value === undefined) store.remove(VALUE_PREFIX + key);
      else store.set(VALUE_PREFIX + key, JSON.stringify(value));
    },
    async remove(key) {
      store.remove(VALUE_PREFIX + key);
    },
  };
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

// Without a server, a file is kept as a data: URL, which is why it has to be small.
const fileStorage: FileStorage = {
  async upload(file, name) {
    if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files over 1 MB need the CloudHike backend.");
    const fileName = typeof (file as File).name === "string" ? (file as File).name : "";
    const url = \`data:\${file.type || "application/octet-stream"};base64,\${toBase64(new Uint8Array(await file.arrayBuffer()))}\`;
    return { url, name: (name || fileName || "file").slice(0, 80) };
  },
  async remove() {},
};

function createAuth(store: Store): Auth {
  const listeners = new Set<(user: AuthUser | null) => void>();

  function setUser(user: AuthUser | null) {
    if (user) store.set(USER_KEY, JSON.stringify(user));
    else store.remove(USER_KEY);
    for (const listener of listeners) listener(user);
    return user;
  }

  // Local accounts are stand-ins: the browser has nothing to check a password
  // against, so passwords are ignored and never stored.
  const account = (email: string, name?: string): AuthUser => ({
    id: email.trim().toLowerCase(),
    email: email.trim(),
    name: name?.trim() || email.split("@")[0],
  });

  return {
    async getUser() {
      const user = read(store, USER_KEY);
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
  const store = createStore(storage === undefined ? browserStorage() : storage);
  const collections = new Map<string, LocalCollection<Document>>();

  // Another tab changed a collection.
  if (typeof window !== "undefined")
    window.addEventListener("storage", (event) => {
      const key = (event as StorageEvent).key;
      if (key === null) for (const collection of collections.values()) collection.reload();
      else if (key.startsWith(COLLECTION_PREFIX)) collections.get(key.slice(COLLECTION_PREFIX.length))?.reload();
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
        throw new Error("Sending email needs the CloudHike backend.");
      },
    },
    refresh() {
      for (const collection of collections.values()) collection.reload();
    },
  };
}
`

const PROVIDER_FILE = `import { createLocalProvider } from "./local";

export const backend = createLocalProvider();
`

const HOOKS_FILE = `"use client";

import { useCallback, useEffect, useState } from "react";

import type { CollectionName, CollectionRecords } from "@/lib/types";

import { backend } from "./provider";
import type { AuthUser, NewDocument } from "./types";

/** A live list of a collection's records, with functions to change them. */
export function useCollection<N extends CollectionName>(name: N) {
  type Item = CollectionRecords[N];
  const collection = backend.collection<Item>(name);
  const [items, setItems] = useState<Item[]>(() => collection.peek());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let active = true;
    collection.list().then(
      (loaded) => {
        if (!active) return;
        setItems(loaded);
        setError(null);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active) return;
        setError(reason instanceof Error ? reason : new Error(String(reason)));
        setLoading(false);
      }
    );
    const unsubscribe = collection.subscribe(setItems);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [collection]);

  const add = useCallback((values: NewDocument<Item>) => collection.insert(values), [collection]);
  const update = useCallback(
    (id: string, changes: Partial<NewDocument<Item>>) => collection.update(id, changes),
    [collection]
  );
  const remove = useCallback((id: string) => collection.remove(id), [collection]);

  return { items, loading, error, empty: !loading && !error && items.length === 0, add, update, remove };
}

/** A single saved value such as a setting, used like useState. */
export function useStoredValue<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(initialValue);

  useEffect(() => {
    let active = true;
    backend.keyValue
      .get<T>(key)
      .then((stored) => {
        if (active && stored !== null) setValue(stored);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [key]);

  const save = useCallback(
    (next: T) => {
      setValue(next);
      return backend.keyValue.set(key, next);
    },
    [key]
  );

  return [value, save] as const;
}

// Undefined until the session has been read. Pages often redirect on \`user\` as soon as
// they open, so one opening later must not see a signed-in person as signed out for a moment.
let knownUser: AuthUser | null | undefined;
backend.auth.subscribe((user) => {
  knownUser = user;
});

/** The signed-in person, with functions to sign in and out. */
export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(knownUser ?? null);
  const [loading, setLoading] = useState(knownUser === undefined);

  useEffect(() => {
    let active = true;
    backend.auth
      .getUser()
      .then((current) => {
        knownUser = current;
        if (!active) return;
        setUser(current);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    const unsubscribe = backend.auth.subscribe(setUser);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return {
    user,
    loading,
    signIn: backend.auth.signIn,
    signUp: backend.auth.signUp,
    signOut: backend.auth.signOut,
  };
}

/** Saves a file, such as one from a file input, and returns its url. */
export function uploadFile(file: Blob, name?: string) {
  return backend.storage.upload(file, name);
}

/** Emails the signed-in person. Only works on the CloudHike backend, with email deployed. */
export function sendEmailToMe(subject: string, text: string) {
  return backend.email.sendToMe(subject, text);
}
`

const INDEX_FILE = `export { backend } from "./provider";
export { sendEmailToMe, uploadFile, useAuth, useCollection, useStoredValue } from "./hooks";
export type * from "./types";
`

/** The files under lib/backend/ for a site that keeps its data in the visitor's browser. */
export function siteBackendFiles(collections: DataCollection[]): SiteFile[] {
  checkSiteCollections(collections)
  return [
    { path: "lib/backend/types.ts", content: TYPES_FILE },
    { path: "lib/backend/seed.ts", content: seedFile(collections) },
    { path: "lib/backend/local.ts", content: LOCAL_FILE },
    { path: "lib/backend/provider.ts", content: PROVIDER_FILE },
    { path: "lib/backend/hooks.ts", content: HOOKS_FILE },
    { path: "lib/backend/index.ts", content: INDEX_FILE },
  ]
}
