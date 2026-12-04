// The change log shown on the Activity page: who changed what in the catalog.
// Written by the server on every save (never by the browser), by comparing the
// catalog before and after, so nothing a client sends can leave a change out.
// Used by api/data.js + api/push-price.js (hosted) and server.js (local).
//
// Entry: { at, by: "admin"|"team", who?, client, kind: "product"|"bundle", id,
//          name, action, from?, to?, fields? }
// who: the signed-in person's name (lib/auth.js); name: the item's.
// Bundle price changes are left out on purpose: they're routine and already in
// each bundle's History.

const MAX_ACTIVITY = 300;
// repeated changes to the same thing this close together are one entry
// (typing a new name saves several times on the way)
const SAME_EDIT_MS = 5 * 60 * 1000;

// fields the app's own syncs maintain, not something a person changed
const ignored = (k) => k === "history" || k === "_was" || /^(stock|shopify)/i.test(k);
const same = (a, b) => (!a && !b) || JSON.stringify(a) === JSON.stringify(b);
// "discontinued" is active:false on a bundle, and anything but active:true on a
// product (same tests as the app's Discontinued page)
const isActive = (kind, x) => (kind === "product" ? !!x.active : x.active !== false);

function itemChanges(kind, a, b) {
  const out = [];
  const fields = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (ignored(k) || same(a[k], b[k])) continue;
    if (k === "name") out.push({ action: "renamed", from: a.name, to: b.name });
    else if (k === "price") out.push({ action: "price", from: a.price || 0, to: b.price || 0 });
    else if (k === "storedPrice") continue;
    else if (k === "active") continue;
    else fields.push(k);
  }
  if (isActive(kind, a) !== isActive(kind, b)) out.push({ action: isActive(kind, b) ? "reactivated" : "discontinued" });
  if (fields.length) out.push({ action: "edited", fields });
  return out;
}

// → the entries for everything that differs between two versions of the catalog
export function describeChanges(prev, next) {
  const entries = [];
  const inTrash = (doc) => new Set((doc.trash || []).map((t) => t.item?.id));
  const wasTrashed = inTrash(prev);
  const nowTrashed = inTrash(next);
  for (const [kind, key] of [["product", "products"], ["bundle", "bundles"]]) {
    const before = new Map((prev[key] || []).map((x) => [x.id, x]));
    const after = new Map((next[key] || []).map((x) => [x.id, x]));
    for (const [id, b] of after) {
      const a = before.get(id);
      const base = { kind, id, name: b.name };
      if (!a) entries.push({ ...base, action: wasTrashed.has(id) ? "restored" : "added" });
      else if (a !== b) for (const c of itemChanges(kind, a, b)) entries.push({ ...base, ...c });
    }
    for (const [id, a] of before) {
      if (after.has(id)) continue;
      entries.push({ kind, id, name: a.name, action: nowTrashed.has(id) ? "deleted" : "removed" });
    }
  }
  return entries;
}

// add entries to the log, newest first, folding a repeat into the entry before it
export function addActivity(log = [], entries = [], { by, who, client, at = new Date().toISOString() } = {}) {
  let out = log;
  for (const e of entries) {
    const entry = { at, by, ...(who ? { who } : {}), ...(client ? { client } : {}), ...e };
    const i = out.findIndex(
      (x) => x.id === e.id && x.kind === e.kind && x.action === e.action && x.by === by && x.who === entry.who && x.client === entry.client,
    );
    const recent = i >= 0 && Date.parse(at) - Date.parse(out[i].start || out[i].at) < SAME_EDIT_MS;
    // a rename or price change only continues the earlier one if it starts
    // where that one ended (someone else may have changed it in between)
    const follows = e.action === "edited" || (i >= 0 && same(out[i].to, e.from));
    if (recent && follows && ["renamed", "price", "edited"].includes(e.action)) {
      const first = out[i];
      const rest = [...out.slice(0, i), ...out.slice(i + 1)];
      // changed back to what it was: no change to report
      if (e.action !== "edited" && same(first.from, e.to)) {
        out = rest;
        continue;
      }
      const merged = e.action === "edited"
        ? { ...entry, fields: [...new Set([...(first.fields || []), ...e.fields])] }
        : { ...entry, from: first.from };
      out = [{ ...merged, start: first.start || first.at }, ...rest];
    } else {
      out = [entry, ...out];
    }
  }
  return out.slice(0, MAX_ACTIVITY);
}

// the log after a save that turned prev into next
export const logActivity = (prev, next, who) => addActivity(prev.activity, describeChanges(prev, next), who);

// who made a request: the page they're on, their name if they signed in with
// their own password, and which browser (see app.src.jsx)
export const whoFrom = (headers, by, name) => ({
  by,
  who: name || undefined,
  client: String(headers["x-client-id"] || "").slice(0, 24) || undefined,
});
