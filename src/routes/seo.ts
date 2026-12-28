import { Router } from "express";
import { pool } from "../db";
import { revalidateWebsite } from "../revalidate";
import { wrap } from "../utils";

// One place to edit meta title and meta description of every page type on the website.
// Only seo.title / seo.description are changed; the other SEO values (canonical, robots,
// values imported from WordPress) are kept.

type Kind = {
  table: string;
  /** Extra WHERE condition for this kind */
  where: string;
  name: string;
  /** SQL expression for the page's URL path (no leading/trailing slash) */
  path: string;
  status: string;
  tags: string[];
  /** SQL expression: the page's own picture (featured image), used as its social image */
  image: string;
};

const KINDS: Record<string, Kind> = {
  pages: { table: "pages", where: "true", name: "x.title", path: "x.path", status: "x.status", tags: ["pages", "sitemaps"], image: "x.featured_media_id" },
  posts: {
    table: "posts", where: "true", name: "x.title", status: "x.status", tags: ["blogs", "sitemaps"], image: "x.featured_media_id",
    path: `CASE WHEN x.seo->>'custom_uri' LIKE 'blog/%' AND x.seo->>'custom_uri' NOT LIKE '%__trashed%'
             AND position('/' in substr(x.seo->>'custom_uri', 6)) = 0 THEN x.seo->>'custom_uri' ELSE 'blog/' || x.slug END`,
  },
  listings: {
    table: "listings", where: "true", name: "x.title", status: "x.status", tags: ["properties", "cities", "sitemaps"],
    // The website uses the first gallery photo when there is no featured image
    image: `COALESCE(x.featured_media_id::text, NULLIF(x.details->'gallery'->>0, ''))`,
    path: `COALESCE(NULLIF(trim(both '/' from x.details->>'custom_uri'), ''), 'properties/' || x.slug)`,
  },
  cities: {
    table: "terms", where: "x.taxonomy = 'listing-city'", name: "x.name", status: "'publish'", tags: ["cities", "properties", "sitemaps"], image: "x.image_id",
    path: `COALESCE(NULLIF(trim(both '/' from x.custom_uri), ''), x.slug)`,
  },
  areas: {
    table: "terms", where: "x.taxonomy = 'listing-area'", name: "x.name", status: "'publish'", tags: ["cities", "properties", "sitemaps"], image: "x.image_id",
    path: `COALESCE(NULLIF(trim(both '/' from x.custom_uri), ''), x.slug)`,
  },
};

// Social sharing image: a social image set in the dashboard, else the page's own picture.
// An image imported from the old WordPress uploads folder does not count: it stops working
// once WordPress no longer serves the domain, and the website then shows the default image.
const LEGACY_IMAGE = `'^https?://(www\\.)?pajasaapartments\\.com/wp-content/'`;
const hasSocialImage = (k: Kind) =>
  `(${k.image} IS NOT NULL OR (COALESCE(x.seo->>'open_graph_image', '') <> '' AND NOT x.seo->>'open_graph_image' ~* ${LEGACY_IMAGE}))`;

/** Missing-metadata conditions, by the value of ?missing= */
const MISSING: Record<string, (k: Kind) => string> = {
  title: () => `COALESCE(x.seo->>'title', '') = ''`,
  description: () => `COALESCE(x.seo->>'description', '') = ''`,
  social_image: (k) => `NOT ${hasSocialImage(k)}`,
  social_text: () => `COALESCE(x.seo->>'open_graph_title', '') = '' AND COALESCE(x.seo->>'open_graph_description', '') = ''`,
};

const r = Router();

// Missing metadata detection: how many published items of each type lack each value
r.get("/summary", wrap(async (_req, res) => {
  const out: Record<string, Record<string, number>> = {};
  await Promise.all(Object.entries(KINDS).map(async ([key, k]) => {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS total, ${Object.entries(MISSING).map(([m, cond]) => `count(*) FILTER (WHERE ${cond(k)})::int AS ${m}`).join(", ")}
       FROM ${k.table} x WHERE ${k.where} AND ${k.status} = 'publish'`);
    out[key] = rows[0];
  }));
  res.json(out);
}));

r.param("kind", (_req, res, next, kind) => {
  if (!(kind in KINDS)) return res.status(404).json({ error: "Unknown type" });
  next();
});

r.get("/:kind", wrap(async (req, res) => {
  const k = KINDS[req.params.kind];
  const params: unknown[] = [`%${(req.query.q as string) || ""}%`];
  const where = [k.where, `(${k.name} ILIKE $1 OR ${k.path} ILIKE $1 OR x.seo->>'title' ILIKE $1)`];
  const missing = MISSING[req.query.missing as string];
  if (missing) where.push(missing(k));
  if (req.query.status === "publish") where.push(`${k.status} = 'publish'`);
  const perPage = Math.min(Math.max(Number(req.query.per_page) || 25, 1), 100);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const w = where.join(" AND ");
  const extra = k.table === "pages" ? ", x.is_system, x.seo_defaults" : "";
  const [items, total] = await Promise.all([
    pool.query(
      `SELECT x.id, ${k.name} AS name, ${k.path} AS path, ${k.status} AS status,
              COALESCE(x.seo->>'title', '') AS seo_title, COALESCE(x.seo->>'description', '') AS seo_description,
              ${hasSocialImage(k)} AS has_social_image, COALESCE(x.seo->>'open_graph_title', '') <> '' AS has_social_title${extra}
       FROM ${k.table} x WHERE ${w} ORDER BY ${k.name}, x.id LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`, params),
    pool.query(`SELECT count(*)::int AS n FROM ${k.table} x WHERE ${w}`, params),
  ]);
  const n = total.rows[0].n;
  res.json({ items: items.rows, total: n, page, per_page: perPage, pages: Math.max(1, Math.ceil(n / perPage)) });
}));

r.put("/:kind/:id", wrap(async (req, res) => {
  const k = KINDS[req.params.kind];
  const title = String(req.body.title ?? "").trim();
  const description = String(req.body.description ?? "").trim();
  // An empty value removes the key, so the website falls back to its default title/description
  const { rows } = await pool.query(
    `UPDATE ${k.table} x SET seo = (x.seo - 'title' - 'description')
         || jsonb_strip_nulls(jsonb_build_object('title', NULLIF($1, ''), 'description', NULLIF($2, '')))
     ${k.table === "terms" ? "" : ", updated_at = now()"}
     WHERE x.id = $3 AND ${k.where}
     RETURNING x.id, ${k.path} AS path, COALESCE(x.seo->>'title', '') AS seo_title, COALESCE(x.seo->>'description', '') AS seo_description`,
    [title, description, Number(req.params.id) || 0]);
  if (!rows[0]) return res.status(404).json({ error: "Not found" });
  await revalidateWebsite([rows[0].path ? `/${rows[0].path}/` : "/"], k.tags);
  res.json(rows[0]);
}));

export default r;
