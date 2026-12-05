// Sign-in for the hosted app. Two lists of people:
//  - the Team page's (lib/users.js, in Redis): each person signs in with their
//    name or email and their own password, and has the permissions ticked for
//    them there.
//  - APP_USERS in Vercel: "Tanushree:admin:her-password,Mansi:viewer:..."
//    (name:role:password, comma between people, so no commas in a password and
//    no colons in a name). The first time someone signs in or opens the Team
//    page, everyone here is copied onto it (seedFromEnv). After that only the
//    admins here still sign in from this list: a backup way in that the Team
//    page can't take away.
// Without APP_USERS, BASIC_AUTH_PASS is the one password, for "Admin", and the
// name typed at sign-in is ignored. With neither set (local use) the site is
// open and everyone has every permission.
// Signing in sets a cookie holding who it is, an expiry and an HMAC of both,
// keyed on that person's password (APP_USERS) or password hash (Team page), so
// a new password signs only them out.
// Web Crypto only: this runs in both Edge middleware and Node functions.

import { loadStoredUsers, createStoredUsers } from "./users.js";

export const COOKIE = "bpm_admin";
export const SESSION_SECONDS = 30 * 24 * 60 * 60;

// Everything a person can be allowed, as ticked on the Team page. middleware.js
// checks these on every request; the page only hides what a person can't use.
export const PERMS = [
  ["catalog", "See catalog", "Products, bundles, prices, Fix bundles, Archive, Activity"],
  ["catalog-edit", "Edit catalog", "Change products and bundles, restore deleted ones, Sync, push prices to Shopify"],
  ["zoho", "See Zoho", "The Stock tables"],
  ["zoho-edit", "Edit Zoho", "Refresh, notes, expected dates, quantities"],
  ["sales", "Sales", "The Sales page and the Sold column on Stock"],
  ["team", "Team", "This page: add people, set passwords and access"],
].map(([key, label, detail]) => ({ key, label, detail }));
const PERM_KEYS = PERMS.map((p) => p.key);

// the roles APP_USERS can give
export const ROLES = {
  admin: [...PERM_KEYS],
  viewer: ["catalog", "zoho"],
};

// keeps known permissions, in PERMS order; editing something means seeing it
export function normalizePerms(list) {
  const set = new Set([].concat(list || []).filter((p) => PERM_KEYS.includes(p)));
  if (set.has("catalog-edit")) set.add("catalog");
  if (set.has("zoho-edit")) set.add("zoho");
  return PERM_KEYS.filter((p) => set.has(p));
}

export const authEnabled = () => !!(process.env.APP_USERS || process.env.BASIC_AUTH_PASS);

// person: what whoIs returned. perms: one permission, or a list (any will do)
export const can = (person, perms) => [].concat(perms).some((p) => !!person?.perms?.includes(p));

// → [{ name, role, password }] from APP_USERS. Once APP_USERS is set,
// BASIC_AUTH_PASS is not a way in any more (a mistyped APP_USERS lets nobody
// in, never everybody)
export function envUsers() {
  if (process.env.APP_USERS) {
    return process.env.APP_USERS.split(",")
      .map((entry) => {
        const [name = "", role = "", ...rest] = entry.split(":");
        return { name: name.trim(), role: role.trim().toLowerCase(), password: rest.join(":").trim() };
      })
      .filter((u) => u.name && !u.name.startsWith("~") && u.password && Object.hasOwn(ROLES, u.role));
  }
  const password = process.env.BASIC_AUTH_PASS;
  return password ? [{ name: "Admin", role: "admin", password }] : [];
}

// → { stored, env }: the Team page's people, and the APP_USERS people who may
// still sign in (everyone until the Team page has its list, then admins only;
// admins only too if Redis can't be reached, so an outage never widens access)
async function signInLists() {
  let stored;
  try {
    stored = await loadStoredUsers();
  } catch (e) {
    console.error("users load failed:", e);
    return { stored: [], env: envUsers().filter((u) => u.role === "admin") };
  }
  const env = stored.seeded ? envUsers().filter((u) => u.role === "admin") : envUsers();
  return { stored: stored.users, env };
}

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (s) => new Uint8Array((s.match(/../g) || []).map((h) => parseInt(h, 16)));

async function sign(value, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}

const PBKDF2_ROUNDS = 100000;
// → { salt, hash } for storing a password (pass salt to check one against it)
export async function hashPassword(password, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(salt), iterations: PBKDF2_ROUNDS }, key, 256);
  return { salt, hash: hex(bits) };
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const sameName = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

// → the person with this name (or email) and password, or null:
// { id?, name, email?, perms, key }. key signs their cookie.
export async function findUser(login, password) {
  if (typeof password !== "string" || !password || typeof login !== "string") return null;
  const { stored, env } = await signInLists();
  let found = null;

  const candidates = stored.filter((u) => sameName(login, u.name) || (u.email && sameName(login, u.email)));
  for (const u of candidates) {
    const { hash } = await hashPassword(password, u.salt);
    if (sameText(hash, u.hash) && !found)
      found = { id: u.id, name: u.name, email: u.email || "", perms: normalizePerms(u.perms), key: u.hash };
  }
  // the same work when nobody has that name, so timing doesn't tell
  if (!candidates.length) await hashPassword(password, "00");

  // APP_USERS: compares HMACs, and checks every person, so the time taken
  // doesn't depend on where a guess first differs
  const anyName = !process.env.APP_USERS; // BASIC_AUTH_PASS: one shared password
  for (const u of env) {
    const match = sameText(await sign(password, u.password), await sign(u.password, u.password));
    if (match && (anyName || sameName(login, u.name)) && !found)
      found = { name: u.name, role: u.role, perms: ROLES[u.role], key: u.password };
  }
  return found;
}

// what the cookie names: "~id" for the Team page's people, the name for APP_USERS'
const ident = (user) => (user.id ? `~${user.id}` : user.name);

export async function sessionCookie(user) {
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  const sig = await sign(`${ident(user)}.${exp}`, user.key);
  return `${COOKIE}=${exp}.${sig}.${encodeURIComponent(ident(user))}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearedCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

// cookieHeader: the raw Cookie request header.
// → { id?, name, perms } for whoever is signed in, or null. Permissions come
// from the current lists, not the cookie, so a change applies straight away.
export async function whoIs(cookieHeader) {
  if (!authEnabled()) return { name: null, perms: ROLES.admin };
  const entry = (cookieHeader || "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!entry) return null;
  const [exp, sig, ...rest] = entry.slice(COOKIE.length + 1).split(".");
  if (!exp || !sig || !rest.length || Number(exp) * 1000 <= Date.now()) return null;
  let who;
  try {
    who = decodeURIComponent(rest.join("."));
  } catch {
    return null;
  }
  const { stored, env } = await signInLists();
  if (who.startsWith("~")) {
    const u = stored.find((x) => x.id === who.slice(1));
    if (u && sameText(sig, await sign(`${who}.${exp}`, u.hash)))
      return { id: u.id, name: u.name, perms: normalizePerms(u.perms) };
    return null;
  }
  // two people may share a name; the cookie is theirs if it was signed with
  // the password of one of them
  for (const u of env) {
    if (u.name === who && sameText(sig, await sign(`${who}.${exp}`, u.password)))
      return { name: u.name, perms: ROLES[u.role] };
  }
  return null;
}

// copies APP_USERS onto the Team page the first time (does nothing after).
// Never throws: sign-in still works from APP_USERS if this fails.
export async function seedFromEnv() {
  try {
    if ((await loadStoredUsers({ fresh: true })).seeded || !process.env.APP_USERS) return;
    const now = new Date().toISOString();
    const users = [];
    for (const u of envUsers()) {
      users.push({
        id: hex(crypto.getRandomValues(new Uint8Array(6))),
        name: u.name,
        email: "",
        perms: [...ROLES[u.role]],
        ...(await hashPassword(u.password)),
        createdAt: now,
        updatedAt: now,
      });
    }
    await createStoredUsers(users);
  } catch (e) {
    console.error("seeding users failed:", e);
  }
}
