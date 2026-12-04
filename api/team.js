// The Team page: who can sign in, and what each person may do.
//   GET                                         → { users, perms, backup, me }
//   POST   { name, email?, password, perms }    → add a person
//   PATCH  { id, name?, email?, password?, perms? } → change one
//   DELETE ?id=                                 → remove one
// middleware.js lets only people with the "team" permission reach this.
// People are stored by lib/users.js; passwords only as PBKDF2 hashes.

import { whoIs, seedFromEnv, hashPassword, normalizePerms, envUsers, PERMS } from "../lib/auth.js";
import { loadStoredUsers, saveStoredUsers, publicUser, usersRedis } from "../lib/users.js";

const MIN_PASSWORD = 6;
const clean = (s, max) => String(s ?? "").trim().slice(0, max);
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// → an error message, or null. others: everyone else on the list
function problem({ name, email, password }, others, { needPassword }) {
  if (!name) return "Give them a name";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "That email doesn't look right";
  if (needPassword || password !== undefined) {
    if (typeof password !== "string" || password.length < MIN_PASSWORD)
      return `The password needs at least ${MIN_PASSWORD} characters`;
  }
  // sign-in goes by name or email, so neither may point at two people
  for (const o of others) {
    if (same(o.name, name) || same(o.email, name)) return `${o.name} already has that name`;
    if (email && (same(o.email, email) || same(o.name, email))) return `${o.name} already has that email`;
  }
  return null;
}

export default async function handler(req, res) {
  try {
    if (!usersRedis()) return res.status(500).json({ error: "Upstash Redis is not configured" });
    const me = await whoIs(req.headers.cookie);
    await seedFromEnv();
    const { users } = await loadStoredUsers({ fresh: true });
    // signed in through the APP_USERS backup: they're the person with their name
    const meId = me?.id || users.find((u) => same(u.name, me?.name))?.id || null;

    if (req.method === "GET") {
      return res.status(200).json({
        users: users.map(publicUser),
        perms: PERMS,
        // APP_USERS admins: always able to sign in, changed only in Vercel
        backup: envUsers().filter((u) => u.role === "admin").map((u) => u.name),
        me: meId,
      });
    }

    const body = req.body || {};

    if (req.method === "POST") {
      const person = { name: clean(body.name, 60), email: clean(body.email, 120), password: body.password };
      const why = problem(person, users, { needPassword: true });
      if (why) return res.status(400).json({ error: why });
      const now = new Date().toISOString();
      const added = {
        id: [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join(""),
        name: person.name,
        email: person.email,
        perms: normalizePerms(body.perms),
        ...(await hashPassword(person.password)),
        createdAt: now,
        updatedAt: now,
      };
      await saveStoredUsers([...users, added]);
      return res.status(200).json({ ok: true, user: publicUser(added) });
    }

    if (req.method === "PATCH") {
      const was = users.find((u) => u.id === body.id);
      if (!was) return res.status(404).json({ error: "They're not on the list any more" });
      const next = {
        ...was,
        name: body.name !== undefined ? clean(body.name, 60) : was.name,
        email: body.email !== undefined ? clean(body.email, 120) : was.email || "",
        perms: body.perms !== undefined ? normalizePerms(body.perms) : was.perms,
      };
      const password = body.password ? body.password : undefined;
      const why = problem({ ...next, password }, users.filter((u) => u.id !== was.id), { needPassword: false });
      if (why) return res.status(400).json({ error: why });
      if (meId === was.id && !next.perms.includes("team"))
        return res.status(400).json({ error: "You can't take Team away from yourself" });
      if (password) Object.assign(next, await hashPassword(password));
      next.updatedAt = new Date().toISOString();
      await saveStoredUsers(users.map((u) => (u.id === was.id ? next : u)));
      return res.status(200).json({ ok: true, user: publicUser(next) });
    }

    if (req.method === "DELETE") {
      const id = req.query?.id || body.id;
      if (!users.some((u) => u.id === id)) return res.status(404).json({ error: "They're not on the list any more" });
      if (meId === id) return res.status(400).json({ error: "You can't remove yourself" });
      await saveStoredUsers(users.filter((u) => u.id !== id));
      return res.status(200).json({ ok: true });
    }

    res.setHeader("Allow", "GET, POST, PATCH, DELETE");
    return res.status(405).json({ error: "method not allowed" });
  } catch (e) {
    console.error("team error:", e);
    return res.status(500).json({ error: "Couldn't save the team", detail: String(e?.message || e) });
  }
}
