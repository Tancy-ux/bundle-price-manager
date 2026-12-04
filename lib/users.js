// The people managed on the Team page, kept in Upstash Redis as one value:
//   { users: [{ id, name, email, perms, salt, hash, createdAt, updatedAt }], updatedAt }
// hash: PBKDF2 of their password (lib/auth.js); it also signs their session
// cookie, so a new password signs them out.
// Read by middleware.js on every request, so a short in-memory cache keeps that
// to one Redis call per instance every few seconds; a change on the Team page
// applies everywhere within CACHE_MS.
// Runs in both Edge middleware and Node functions (@upstash/redis is fetch-based).

import { Redis } from "@upstash/redis";

export const USERS_KEY = "bundle-manager:users";
const CACHE_MS = 10 * 1000;

let _redis;
// → the Redis client, or null where it isn't configured (local use, tests)
export function usersRedis() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  if (!_redis) _redis = new Redis({ url, token });
  return _redis;
}

let cache = null; // { at, value }

// → { seeded, users }. seeded: the Team page's list exists (see seedFromEnv in
// lib/auth.js). Throws if Redis can't be reached.
export async function loadStoredUsers({ fresh = false } = {}) {
  const r = usersRedis();
  if (!r) return { seeded: false, users: [] };
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const doc = await r.get(USERS_KEY);
  const value = doc ? { seeded: true, users: doc.users || [] } : { seeded: false, users: [] };
  cache = { at: Date.now(), value };
  return value;
}

export async function saveStoredUsers(users) {
  const r = usersRedis();
  if (!r) throw new Error("Upstash Redis is not configured");
  await r.set(USERS_KEY, { users, updatedAt: new Date().toISOString() });
  cache = { at: Date.now(), value: { seeded: true, users } };
}

// writes the first list only if there's none yet. → true if it did
export async function createStoredUsers(users) {
  const r = usersRedis();
  if (!r) return false;
  const done = await r.set(USERS_KEY, { users, updatedAt: new Date().toISOString() }, { nx: true });
  cache = null;
  return !!done;
}

// what the Team page may show of a person (never the salt or hash)
export const publicUser = ({ id, name, email, perms, createdAt, updatedAt }) => ({
  id,
  name,
  email: email || "",
  perms,
  createdAt,
  updatedAt,
});
