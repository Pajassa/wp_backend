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
};

const KINDS: Record<string, Kind> = {
  pages: { table: "pages", where: "true", name: "x.title", path: "x.path", status: "x.status", tags: ["pages", "sitemaps"] },
  posts: {
    table: "posts", where: "true", name: "x.title", status: "x.status", tags: ["blogs", "sitemaps"],
    path: `CASE WHEN x.seo->>'custom_uri' LIKE 'blog/%' AND x.seo->>'custom_uri' NOT LIKE '%__trashed%'
             AND position('/' in substr(x.seo->>'custom_uri', 6)) = 0 THEN x.seo->>'custom_uri' ELSE 'blog/' || x.slug END`,
  },
  listings: {
    table: "listings", where: "true", name: "x.title", status: "x.status", tags: ["properties", "cities", "sitemaps"],
    path: `COALESCE(NULLIF(trim(both '/' from x.details->>'custom_uri'), ''), 'properties/' || x.slug)`,
  },
  cities: {
    table: "terms", where: "x.taxonomy = 'listing-city'", name: "x.name", status: "'publish'", tags: ["cities", "properties", "sitemaps"],
    path: `COALESCE(NULLIF(trim(both '/' from x.custom_uri), ''), x.slug)`,
  },
  areas: {
    table: "terms", where: "x.taxonomy = 'listing-area'", name: "x.name", status: "'publish'", tags: ["cities", "properties", "sitemaps"],
    path: `COALESCE(NULLIF(trim(both '/' from x.custom_uri), ''), x.slug)`,
  },
};

const r = Router();

r.param("kind", (_req, res, next, kind) => {
  if (!(kind in KINDS)) return res.status(404).json({ error: "Unknown type" });
  next();
});

r.get("/:kind", wrap(async (req, res) => {
  const k = KINDS[req.params.kind];
  const params: unknown[] = [`%${(req.query.q as string) || ""}%`];
  const where = [k.where, `(${k.name} ILIKE $1 OR ${k.path} ILIKE $1 OR x.seo->>'title' ILIKE $1)`];
  if (req.query.missing === "title") where.push(`COALESCE(x.seo->>'title', '') = ''`);
  if (req.query.missing === "description") where.push(`COALESCE(x.seo->>'description', '') = ''`);
  if (req.query.status === "publish") where.push(`${k.status} = 'publish'`);
  const perPage = Math.min(Math.max(Number(req.query.per_page) || 25, 1), 100);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const w = where.join(" AND ");
  const extra = k.table === "pages" ? ", x.is_system, x.seo_defaults" : "";
  const [items, total] = await Promise.all([
    pool.query(
      `SELECT x.id, ${k.name} AS name, ${k.path} AS path, ${k.status} AS status,
              COALESCE(x.seo->>'title', '') AS seo_title, COALESCE(x.seo->>'description', '') AS seo_description${extra}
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
