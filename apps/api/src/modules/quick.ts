import { Router } from "express";
import { z } from "zod";
import { asyncHandler, fail, ok, serviceUnavailable, zodFail } from "../lib/respond.js";
import { hasServiceRole } from "../config/env.js";
import { kmBetween } from "../lib/geo.js";
import { getPool } from "../lib/pg-client.js";
import { requireAuth } from "../middleware/auth.js";
import {
  NearbyOnlineSchema,
  QuickVendorsSchema,
  getNearbyOnlineVendors,
  getQuickCatalog,
  getQuickMapVendors,
} from "../lib/quick.js";

export const quickRouter = Router();

function mergeInput(req: import("express").Request) {
  const q = req.query as Record<string, unknown>;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const origin =
    (body.origin as { lat?: number; lng?: number } | undefined) ??
    (q.lat != null && q.lng != null
      ? { lat: Number(q.lat), lng: Number(q.lng) }
      : undefined);
  const itemIds = (body.itemIds as string[] | undefined) ??
    (typeof q.itemIds === "string" ? String(q.itemIds).split(",").filter(Boolean) : undefined);
  return {
    ...q,
    ...body,
    origin: origin ?? body.origin ?? null,
    itemIds,
    radiusKm: body.radiusKm ?? (q.radiusKm != null ? Number(q.radiusKm) : undefined),
    subCategoryId: body.subCategoryId ?? q.subCategoryId ?? null,
  };
}

async function mapVendors(req: import("express").Request, res: import("express").Response) {
  if (!hasServiceRole()) return serviceUnavailable(res);
  const parsed = QuickVendorsSchema.safeParse(mergeInput(req));
  if (!parsed.success) return zodFail(res, parsed.error);
  const result = await getQuickMapVendors(parsed.data);
  return result.ok ? ok(res, result) : fail(res, 400, result.error ?? "lookup failed", result);
}

async function nearby(req: import("express").Request, res: import("express").Response) {
  if (!hasServiceRole()) return serviceUnavailable(res);
  const parsed = NearbyOnlineSchema.safeParse(mergeInput(req));
  if (!parsed.success) return zodFail(res, parsed.error);
  const result = await getNearbyOnlineVendors(parsed.data);
  return result.ok ? ok(res, result) : fail(res, 400, result.error ?? "lookup failed", result);
}

quickRouter.get("/map-vendors", asyncHandler(mapVendors));
quickRouter.post("/map-vendors", asyncHandler(mapVendors));
quickRouter.get("/nearby", asyncHandler(nearby));
quickRouter.post("/nearby", asyncHandler(nearby));

quickRouter.get(
  "/catalog",
  asyncHandler(async (_req, res) => {
    const result = await getQuickCatalog();
    return result.ok ? ok(res, result) : fail(res, 400, result.error ?? "catalog failed");
  }),
);

quickRouter.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    const result = await getQuickCatalog();
    if (!result.ok) return fail(res, 400, result.error ?? "catalog failed");
    return ok(res, result.categories ?? []);
  }),
);

const SearchSchema = z.object({
  q: z.string().max(80).optional().default(""),
  mode: z.enum(["svc", "shop"]).optional().default("svc"),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
  radiusKm: z.number().min(0).max(80).optional(),
  openOnly: z.boolean().optional().default(false),
  nearOnly: z.boolean().optional().default(false),
  topOnly: z.boolean().optional().default(false),
});

/** Hindi / Hinglish words customers actually type, mapped to catalog English. */
const SEARCH_SYNONYMS: Record<string, string> = {
  जींस: "jeans",
  जीन्स: "jeans",
  jens: "jeans",
  jeens: "jeans",
  jins: "jeans",
  शर्ट: "shirt",
  sirt: "shirt",
  कुर्ती: "kurti",
  kurty: "kurti",
  साड़ी: "saree",
  sari: "saree",
  sadi: "saree",
  सूट: "suit",
  प्लंबर: "plumber",
  plumbr: "plumber",
  plumer: "plumber",
  nal: "plumber",
  नल: "plumber",
  इलेक्ट्रीशियन: "electrician",
  bijli: "electrician",
  बिजली: "electrician",
  electrican: "electrician",
  elctrician: "electrician",
  नाई: "haircut",
  naai: "haircut",
  nai: "haircut",
  बाल: "haircut",
  "hair cut": "haircut",
  मसाज: "massage",
  masaj: "massage",
  वकील: "lawyer",
  vakil: "lawyer",
  vakeel: "lawyer",
  मिठाई: "sweets",
  mithai: "sweets",
  केक: "cake",
  मोबाइल: "mobile",
  एसी: "ac repair",
  ac: "ac repair",
  कार: "car",
  धुलाई: "wash",
  सफाई: "cleaning",
  safai: "cleaning",
  दर्जी: "tailor",
  darzi: "tailor",
  silai: "stitching",
  सिलाई: "stitching",
  mistri: "carpenter",
  बढ़ई: "carpenter",
  badhai: "carpenter",
  टिफिन: "tiffin",
  khana: "tiffin",
  खाना: "tiffin",
  दवा: "medicines",
  dawai: "medicines",
  किराना: "kirana",
  joota: "footwear",
  जूते: "footwear",
  chappal: "footwear",
  पंचर: "puncture",
  panchar: "puncture",
  tution: "tutor",
  ट्यूशन: "tutor",
  pandit: "pandit ji",
  पंडित: "pandit ji",
  फोटो: "photographer",
};

const SPONSORED_COLUMNS = ["is_sponsored", "sponsored", "is_featured", "featured"];
const PHONE_COLUMNS = ["phone", "mobile", "contact_phone", "owner_phone"];
const CODE_COLUMNS = ["shop_code", "public_code", "share_code", "code"];

let vendorColumnCache: Set<string> | null = null;

function searchNorm(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshtein(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

function searchFix(raw: string) {
  const n = searchNorm(raw);
  if (SEARCH_SYNONYMS[n]) return SEARCH_SYNONYMS[n];
  return n
    .split(" ")
    .map((word) => SEARCH_SYNONYMS[word] || word)
    .join(" ");
}

/** 100 exact, 90 starts, 80 word-start, 70 contains, 45 fuzzy. */
function searchScore(text: string, query: string) {
  const t = searchNorm(text);
  if (!query || !t) return 0;
  if (t === query) return 100;
  if (t.startsWith(query)) return 90;
  const words = t.split(" ");
  if (words.some((word) => word.startsWith(query))) return 80;
  if (query.length >= 3 && t.includes(query)) return 70;
  const parts = query.split(" ");
  if (parts.length > 1 && parts.every((part) => words.some((word) => word.startsWith(part)))) return 65;
  if (query.length >= 4) {
    const tol = query.length >= 7 ? 2 : 1;
    if (words.some((word) => levenshtein(word.slice(0, query.length + 1), query) <= tol || levenshtein(word, query) <= tol)) {
      return 45;
    }
  }
  return 0;
}

function asTextList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  return [];
}

function glyphOf(image: unknown, icon: unknown) {
  const imageText = typeof image === "string" ? image : "";
  const iconText = typeof icon === "string" ? icon : "";
  if (iconText && !iconText.startsWith("http") && !iconText.includes("/")) return iconText;
  if (imageText && !imageText.startsWith("http") && !imageText.includes("/")) return imageText;
  return "";
}

function ident(name: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("bad column");
  return `"${name}"`;
}

function isSponsoredFlag(value: unknown) {
  if (value === true || value === 1) return true;
  if (typeof value === "string") {
    const flag = value.trim().toLowerCase();
    return flag === "t" || flag === "true" || flag === "1" || flag === "yes";
  }
  return false;
}

async function vendorColumns() {
  if (vendorColumnCache) return vendorColumnCache;
  const { rows } = await getPool().query(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'vendors'`,
  );
  vendorColumnCache = new Set(rows.map((row) => String(row.column_name)));
  return vendorColumnCache;
}

function keywordCounts(rows: { keywords?: string[] }[], limit = 6) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const word of row.keywords ?? []) {
      const key = searchNorm(word);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

async function catalogRows() {
  const { rows } = await getPool().query(
    `select id::text as id, name, coalesce(keywords, '{}') as keywords,
            parent_id::text as parent_id, image_url, icon, 'category' as kind
       from public.categories
      where coalesce(is_active, true)
     union all
     select id::text, name, coalesce(keywords, '{}'), category_id::text, image_url, null, 'item'
       from public.catalog_items
      where coalesce(is_active, true)
      limit 2000`,
  );
  return rows as Record<string, unknown>[];
}

async function shopRows() {
  const cols = await vendorColumns();
  const sponsoredCol = SPONSORED_COLUMNS.find((name) => cols.has(name));
  const phoneCol = PHONE_COLUMNS.find((name) => cols.has(name));
  const codeCol = CODE_COLUMNS.find((name) => cols.has(name));
  const pick = (name: string) => (cols.has(name) ? `${ident(name)} as ${name}` : `null as ${name}`);
  const { rows } = await getPool().query(
    `select id::text as id, user_id::text as user_id,
            ${pick("business_name")}, ${pick("owner_name")}, ${pick("trade")},
            ${pick("city")}, ${pick("address")}, ${pick("lat")}, ${pick("lng")},
            ${pick("is_online")}, ${pick("status")}, ${pick("rating_avg")}, ${pick("rating_count")},
            ${pick("avatar_url")}, ${pick("profile_photo_url")},
            ${sponsoredCol ? `(lower(${ident(sponsoredCol)}::text) in ('true','t','1','yes')) as sponsored_flag` : "false as sponsored_flag"},
            ${phoneCol ? `${ident(phoneCol)}::text as phone_match` : "null as phone_match"},
            ${codeCol ? `${ident(codeCol)}::text as shop_code` : "null as shop_code"}
       from public.vendors
      where coalesce(is_blocked, false) = false
      limit 500`,
  );
  return rows as Record<string, unknown>[];
}

async function runSearch(input: z.infer<typeof SearchSchema>) {
  const raw = input.q.trim();
  const normalized = searchNorm(raw);
  const corrected = raw ? searchFix(raw) : "";
  const digits = normalized.replace(/\D/g, "");
  const origin = input.lat != null && input.lng != null ? { lat: input.lat, lng: input.lng } : null;

  const catalog = await catalogRows();
  const services: Record<string, unknown>[] = [];
  const products: Record<string, unknown>[] = [];
  if (corrected) {
    for (const row of catalog) {
      const name = String(row.name ?? "");
      const keywords = asTextList(row.keywords);
      let score = Math.max(searchScore(name, corrected), ...keywords.map((word) => (searchScore(word, corrected) ? searchScore(word, corrected) - 5 : 0)), 0);
      if (!score) continue;
      const hit = {
        id: String(row.id),
        name,
        emoji: glyphOf(row.image_url, row.icon),
        score,
        fuzzy: score <= 45,
        keywords,
      };
      if (row.kind === "item") {
        products.push({ ...hit, categoryId: row.parent_id ? String(row.parent_id) : null });
      } else {
        services.push({
          ...hit,
          parentId: row.parent_id ? String(row.parent_id) : null,
          kind: row.parent_id ? "svc" : "cat",
        });
      }
    }
    services.sort((a, b) => Number(b.score) - Number(a.score));
    products.sort((a, b) => Number(b.score) - Number(a.score));
  }

  const itemNames = new Map<string, string[]>();
  if (corrected && input.mode === "shop") {
    const { rows } = await getPool().query(
      `select m.vendor_id::text as vendor_id, ci.name
         from public.vendor_item_mappings m
         join public.catalog_items ci on ci.id = m.item_id
        where coalesce(m.is_active, true)
        limit 4000`,
    );
    for (const row of rows) {
      const id = String(row.vendor_id ?? "");
      if (!id) continue;
      const list = itemNames.get(id) ?? [];
      if (list.length < 40) list.push(String(row.name ?? ""));
      itemNames.set(id, list);
    }
  }

  const shops: Record<string, unknown>[] = [];
  const sponsored: Record<string, unknown>[] = [];
  if (corrected && input.mode === "shop") {
    for (const row of await shopRows()) {
      const name = String(row.business_name || row.owner_name || "").trim();
      if (!name) continue;
      const code = String(row.shop_code ?? "").trim();
      const phone = String(row.phone_match ?? "").replace(/\D/g, "");
      let score = 0;
      let why = "";
      if (digits.length >= 4 && phone && phone.includes(digits)) {
        score = digits.length >= 10 ? 1000 : 600 + digits.length;
        why = "Mobile match";
      } else if (code && normalized.length >= 2 && code.toLowerCase().includes(normalized.replace(/\s/g, ""))) {
        score = code.toLowerCase() === normalized.replace(/\s/g, "") ? 900 : 500;
        why = `Dukaan code: ${code}`;
      } else {
        const nameScore = searchScore(name, corrected);
        const tradeScore = searchScore(String(row.trade ?? ""), corrected);
        const areaScore = Math.max(searchScore(String(row.city ?? ""), corrected), searchScore(String(row.address ?? ""), corrected));
        const offered = itemNames.get(String(row.user_id)) ?? itemNames.get(String(row.id)) ?? [];
        let itemScore = 0;
        let itemHit = "";
        for (const item of offered) {
          const next = searchScore(item, corrected);
          if (next > itemScore) {
            itemScore = next;
            itemHit = item;
          }
        }
        score = Math.max(nameScore ? 300 + nameScore : 0, tradeScore ? 280 : 0, itemScore ? 150 + itemScore : 0, areaScore ? 120 : 0);
        if (nameScore) why = nameScore <= 45 ? "Naam milta-julta" : "Naam se mila";
        else if (tradeScore) why = `${row.trade} ki dukaan`;
        else if (itemScore) why = `Bechte hain: ${itemHit}`;
        else if (areaScore) why = "Area se mila";
      }
      if (!score) continue;
      const lat = row.lat == null ? null : Number(row.lat);
      const lng = row.lng == null ? null : Number(row.lng);
      const km = origin && lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng) ? kmBetween(origin, { lat, lng }) : null;
      const rating = Number(row.rating_avg ?? 0) || 0;
      const open = row.is_online === true && (row.status == null || row.status === "active");
      if (input.openOnly && !open) continue;
      if (input.topOnly && rating < 4.5) continue;
      if (input.nearOnly && (km == null || km > 1)) continue;
      if (input.radiusKm != null && input.radiusKm > 0 && km != null && km > input.radiusKm) continue;
      const sponsoredFlag = isSponsoredFlag(row.sponsored_flag);
      const shop = {
        id: String(row.id),
        name,
        trade: row.trade ? String(row.trade) : null,
        area: String(row.address || row.city || "Nearby"),
        km: km == null ? null : Math.round(km * 10) / 10,
        rating,
        ratingCount: Number(row.rating_count ?? 0) || 0,
        open,
        code: code || null,
        why,
        lat: Number.isFinite(lat) ? lat : null,
        lng: Number.isFinite(lng) ? lng : null,
        avatar: (row.profile_photo_url || row.avatar_url || null) as string | null,
        score,
        fuzzy: score > 0 && score < 200,
        sponsored: sponsoredFlag,
      };
      if (sponsoredFlag && score < 500) sponsored.push(shop);
      else shops.push(shop);
    }
    const byScore = (a: Record<string, unknown>, b: Record<string, unknown>) => Number(b.score) - Number(a.score);
    shops.sort(byScore);
    sponsored.sort(byScore);
  }

  const publicHit = (row: Record<string, unknown>) => {
    const copy = { ...row };
    delete copy.keywords;
    return copy;
  };
  const serviceHits = services.slice(0, 14).map(publicHit);
  const productHits = products.slice(0, 14).map(publicHit);
  const shopHits = shops.slice(0, 24);
  const adHits = sponsored.slice(0, 2);
  const matchedKeywords = keywordCounts(
    [...services.slice(0, 40), ...products.slice(0, 40)] as { keywords?: string[] }[],
  );

  let insightServices = services.length;
  let insightProducts = products.length;
  let insightShops = shops.length + sponsored.length;
  let keywords = matchedKeywords;
  if (!corrected) {
    const { rows } = await getPool().query(
      `select
         (select count(*)::int from public.categories where coalesce(is_active, true) and parent_id is not null) as services,
         (select count(*)::int from public.catalog_items where coalesce(is_active, true)) as products,
         (select count(*)::int from public.vendors where coalesce(is_blocked, false) = false) as shops`,
    );
    insightServices = Number(rows[0]?.services ?? 0);
    insightProducts = Number(rows[0]?.products ?? 0);
    insightShops = Number(rows[0]?.shops ?? 0);
    const { rows: words } = await getPool().query(
      `select k as term, count(*)::int as count
         from public.catalog_items, unnest(coalesce(keywords, '{}')) k
        where coalesce(is_active, true) and length(trim(k)) > 0
        group by k
        order by count desc, k
        limit 6`,
    );
    keywords = words.map((row) => ({ term: String(row.term), count: Number(row.count) }));
  }

  return {
    query: raw,
    corrected: corrected && corrected !== normalized ? corrected : null,
    mode: input.mode,
    services: input.mode === "shop" ? [] : serviceHits,
    products: input.mode === "shop" ? [] : productHits,
    shops: input.mode === "shop" ? shopHits : [],
    sponsored: adHits,
    insight: {
      services: insightServices,
      products: insightProducts,
      shops: insightShops,
      keywords,
    },
  };
}

async function search(req: import("express").Request, res: import("express").Response) {
  const parsed = SearchSchema.safeParse(req.body ?? {});
  if (!parsed.success) return zodFail(res, parsed.error);
  try {
    return ok(res, await runSearch(parsed.data));
  } catch (error) {
    console.error("[quick/search] failed");
    void error;
    return fail(res, 400, "search failed");
  }
}

async function searchInsight(req: import("express").Request, res: import("express").Response) {
  const userId = req.userId;
  if (!userId || !z.string().uuid().safeParse(userId).success) return fail(res, 401, "Unauthorized");
  try {
    const { rows } = await getPool().query(
      `select ci.name, coalesce(ci.keywords, '{}') as keywords
         from public.vendor_item_mappings m
         join public.catalog_items ci on ci.id = m.item_id
        where coalesce(m.is_active, true)
          and (
            m.vendor_id::text = $1
            or m.vendor_id::text in (select id::text from public.vendors where user_id::text = $1)
          )`,
      [userId],
    );
    const items = rows.map((row) => ({
      name: String(row.name ?? ""),
      keywords: asTextList(row.keywords),
    }));
    return ok(res, {
      items: items.length,
      keywords: keywordCounts(items),
    });
  } catch {
    console.error("[quick/search/insight] failed");
    return fail(res, 400, "insight failed");
  }
}

quickRouter.post("/search", asyncHandler(search));
quickRouter.get("/search/insight", requireAuth, asyncHandler(searchInsight));
