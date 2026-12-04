// Decides who reaches what on the hosted app (Vercel Edge Middleware).
// Everyone signs in at /login with their name (or email) and password, and each
// API call needs one of their permissions (see PERMS in lib/auth.js).
// Active only when APP_USERS or BASIC_AUTH_PASS is set (see lib/auth.js).
// Otherwise the site is open, same as the local server.

import { next } from "@vercel/edge";
import { authEnabled, whoIs, can } from "./lib/auth.js";

const OPEN_PATHS = new Set(["/login", "/login.html", "/api/login", "/api/logout", "/theme.css"]);

// what each API call needs (any one of the list; true: being signed in is
// enough); every other API call (Sync, Shopify pushes) needs catalog-edit.
// api/data.js trims what GET returns to what the person may see.
const TEAM = ["team"];
const API_NEEDS = {
  "/api/data": { GET: true, PUT: ["catalog-edit"] },
  "/api/team": { GET: TEAM, POST: TEAM, PATCH: TEAM, DELETE: TEAM },
  "/api/sales": { GET: ["sales"] },
  "/api/reorder": { GET: ["zoho"], POST: ["zoho-edit"], PATCH: ["zoho-edit"] },
};

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export default async function middleware(req) {
  if (!authEnabled()) return next();

  const url = new URL(req.url);
  const path = url.pathname;
  if (OPEN_PATHS.has(path)) return next();
  // the old no-password team link: everyone signs in now
  if (path === "/inventory" || path === "/inventory.html") return Response.redirect(new URL("/", url), 302);

  const person = await whoIs(req.headers.get("cookie"));
  if (!person) {
    if (path.startsWith("/api/")) return json(401, { error: "Signed out, sign in again", signin: true });
    return Response.redirect(new URL("/login", url), 302);
  }
  const needs = API_NEEDS[path]?.[req.method] || "catalog-edit";
  if (path.startsWith("/api/") && needs !== true && !can(person, needs)) {
    return json(403, { error: "You don't have access to this" });
  }
  return next();
}
