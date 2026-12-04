// Sign-in for the hosted app. Each person signs in with their name and their
// own password:
//   APP_USERS="Tanushree:admin:her-password,Mansi:viewer:her-password"
// (name:role:password, comma between people, so no commas in a password and
// no colons in a name). The name is matched ignoring case and spaces.
// Without APP_USERS, BASIC_AUTH_PASS is the one password, for "Admin", and
// the name typed at sign-in is ignored.
// Signing in sets a cookie holding the name, an expiry and an HMAC of both,
// keyed on that person's password, so changing it signs only them out.
// With no password set at all (local use) everyone counts as admin.
// Web Crypto only: this runs in both Edge middleware and Node functions.

export const COOKIE = "bpm_admin";
export const SESSION_SECONDS = 30 * 24 * 60 * 60;

// What each role may do. To give someone different access, add a role here
// and use it in APP_USERS. Permissions:
//   catalog       see products, bundles, prices, Activity
//   catalog-edit  change them, and Trash, Sync, Shopify pushes
//   zoho          see the Zoho tab
//   zoho-edit     change things on the Zoho tab: Refresh, notes, dates, quantities
//   sales         the Sales page (and the Sold column on the Zoho tab)
// middleware.js checks these on every request; the page only hides what a
// person can't use.
export const ROLES = {
  admin: ["catalog", "catalog-edit", "zoho", "zoho-edit", "sales"],
  viewer: ["catalog", "zoho"],
};

export const authEnabled = () => !!(process.env.APP_USERS || process.env.BASIC_AUTH_PASS);

// person: what whoIs returned. perms: one permission, or a list (any will do)
export const can = (person, perms) => [].concat(perms).some((p) => !!person?.perms?.includes(p));

// → [{ name, role, password }]. Once APP_USERS is set, BASIC_AUTH_PASS is not
// a way in any more (a mistyped APP_USERS lets nobody in, never everybody)
export function users() {
  if (process.env.APP_USERS) {
    return process.env.APP_USERS.split(",")
      .map((entry) => {
        const [name = "", role = "", ...rest] = entry.split(":");
        return { name: name.trim(), role: role.trim().toLowerCase(), password: rest.join(":").trim() };
      })
      .filter((u) => u.name && u.password && Object.hasOwn(ROLES, u.role));
  }
  const password = process.env.BASIC_AUTH_PASS;
  return password ? [{ name: "Admin", role: "admin", password }] : [];
}

async function sign(value, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(value));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// → the person with this name and password, or null. Compares HMACs, and
// checks every person, so the time taken doesn't depend on where a guess
// first differs or on whether the name exists
export async function findUser(name, password) {
  if (typeof password !== "string" || !password || typeof name !== "string") return null;
  const anyName = !process.env.APP_USERS; // BASIC_AUTH_PASS: one shared password
  let found = null;
  for (const u of users()) {
    const match = sameText(await sign(password, u.password), await sign(u.password, u.password));
    if (match && (anyName || sameName(name, u.name)) && !found) found = u;
  }
  return found;
}

export async function sessionCookie(user) {
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  const sig = await sign(`${user.name}.${exp}`, user.password);
  return `${COOKIE}=${exp}.${sig}.${encodeURIComponent(user.name)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearedCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

// cookieHeader: the raw Cookie request header.
// → { name, role, perms } for whoever is signed in, or null. The role comes
// from the current list, not the cookie, so a change to it applies straight away.
export async function whoIs(cookieHeader) {
  if (!authEnabled()) return { name: null, role: "admin", perms: ROLES.admin };
  const entry = (cookieHeader || "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!entry) return null;
  const [exp, sig, ...rest] = entry.slice(COOKIE.length + 1).split(".");
  if (!exp || !sig || !rest.length || Number(exp) * 1000 <= Date.now()) return null;
  let name;
  try {
    name = decodeURIComponent(rest.join("."));
  } catch {
    return null;
  }
  // two people may share a name; the cookie is theirs if it was signed with
  // the password of one of them
  for (const u of users()) {
    if (u.name === name && sameText(sig, await sign(`${name}.${exp}`, u.password)))
      return { name: u.name, role: u.role, perms: ROLES[u.role] };
  }
  return null;
}
