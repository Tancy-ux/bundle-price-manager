// Hosted persistence for the Bundle Price Manager (Vercel serverless function).
// Stores the whole {products, bundles, trash} document as one JSON value in
// Upstash Redis, mirroring what server.js does with data/data.json locally.
//
// PUT is diff-based, not a full replace — see lib/mergeData.js for why: it
// lets two people with the app open at once edit different items without
// one person's save silently overwriting the other's.
//
// Env vars (set by the Upstash + Vercel integration, either naming works):
//   UPSTASH_REDIS_REST_URL   / KV_REST_API_URL
//   UPSTASH_REDIS_REST_TOKEN / KV_REST_API_TOKEN

import { Redis } from "@upstash/redis";
import { mergeUpserts, mergeTrash, mergeSet, restoredOnly } from "../lib/mergeData.js";
import { logActivity, whoFrom } from "../lib/activity.js";
import { keepTeamEdits } from "../lib/teamRules.js";
import { whoIs, can } from "../lib/auth.js";

let _redis;
function getRedis() {
  if (!_redis) {
    const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
    if (!url || !token) {
      throw new Error(
        "Upstash Redis is not configured — set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN"
      );
    }
    _redis = new Redis({ url, token });
  }
  return _redis;
}

const KEY = "bundle-manager:data";
const BACKUPS = "bundle-manager:backups";
const MAX_BACKUPS = 20;

const EMPTY = { products: [], bundles: [], trash: [], updatedAt: null };

// what each person gets: everything with catalog-edit; without it no Trash;
// without catalog only what the Zoho tab uses (which SKUs are live, and their
// names), no prices, bundles or log; with neither, nothing
const forViewer = (doc) => ({ ...doc, trash: [] });
const forZohoOnly = (doc) => ({
  products: (doc.products || []).map(({ id, sku, name, active }) => ({ id, sku, name, active })),
  bundles: [],
  trash: [],
  activity: [],
  updatedAt: doc.updatedAt,
});

export default async function handler(req, res) {
  try {
    const redis = getRedis();
    // middleware.js has already checked they're signed in and may make this call
    const person = await whoIs(req.headers.cookie);
    const catalog = can(person, "catalog");
    const catalogEdit = can(person, "catalog-edit");

    if (req.method === "GET") {
      const data = (await redis.get(KEY)) || EMPTY;
      // me: who this is and what they may do, so the page shows only that
      const me = { name: person?.name || null, perms: person?.perms || [] };
      const shown = catalogEdit
        ? data
        : catalog
          ? forViewer(data)
          : can(person, "zoho")
            ? forZohoOnly(data)
            : { ...EMPTY, activity: [] };
      return res.status(200).json({ ...shown, me });
    }

    if (req.method === "PUT") {
      if (!catalogEdit) return res.status(403).json({ error: "You can't change the catalog" });
      const { productsDiff, bundlesDiff, trashDiff, excludedSkusDiff, excludedBundleNamesDiff } = req.body || {};
      if (!productsDiff || !bundlesDiff) {
        return res.status(400).json({ error: "productsDiff and bundlesDiff are required" });
      }

      // read fresh — not the client's idea of what was there, so a
      // concurrent edit from someone else isn't silently discarded
      const prev = (await redis.get(KEY)) || EMPTY;

      // rolling backup of the previous version (last 20 kept)
      await redis.lpush(BACKUPS, JSON.stringify({ at: new Date().toISOString(), data: prev }));
      await redis.ltrim(BACKUPS, 0, MAX_BACKUPS - 1);

      const products = mergeUpserts(prev.products || [], keepTeamEdits(prev.products, productsDiff.upserts, "price"), productsDiff.deletes);
      const bundles = mergeUpserts(prev.bundles || [], keepTeamEdits(prev.bundles, bundlesDiff.upserts, "storedPrice"), bundlesDiff.deletes);
      const trash = mergeTrash(prev.trash || [], trashDiff?.upserts, restoredOnly(trashDiff?.deletes, products, bundles));
      const saved = {
        ...prev,
        products,
        bundles,
        trash,
        activity: logActivity(prev, { products, bundles, trash }, whoFrom(req.headers, "admin", person.name)),
        excludedSkus: mergeSet(prev.excludedSkus, excludedSkusDiff?.added, excludedSkusDiff?.removed),
        excludedBundleNames: mergeSet(prev.excludedBundleNames, excludedBundleNamesDiff?.added, excludedBundleNamesDiff?.removed),
        updatedAt: new Date().toISOString(),
      };
      await redis.set(KEY, saved);
      // return the full merged doc so the client can adopt it — this is
      // also how a client picks up anyone else's concurrent changes
      return res.status(200).json({ ok: true, data: saved });
    }

    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ error: "method not allowed" });
  } catch (e) {
    console.error("storage error:", e);
    return res.status(500).json({ error: "storage error", detail: String(e?.message || e) });
  }
}
