import { Router } from "express";
import { pool } from "../db";
import { revalidateWebsite } from "../revalidate";
import { slugify, wrap } from "../utils";

// Website pages built in the dashboard (WordPress-style "Pages").
// System pages (is_system) are coded in the website: only their SEO can change here.

const r = Router();

// First URL segments the website already serves with its own routes: a page there would never show
const RESERVED = new Set(["api", "_next", "blog", "properties", "services", "about-us", "contact", "corporate", "terms-and-conditions", "terms-of-use"]);
export const SECTION_TYPES = new Set(["hero", "richtext", "cards", "checklist", "steps", "image", "faq", "cta"]);

/** "/Our Services/Delhi/" -> "our-services/delhi" */
export function cleanPath(raw: unknown): string {
  return String(raw ?? "").trim().replace(/^https?:\/\/[^/]+/i, "").split(/[/?#]/)
    .map((s) => s.trim()).filter(Boolean).map(slugify).join("/");
}

const SELECT = `SELECT p.*, m.url AS featured_image_url FROM pages p LEFT JOIN media m ON m.id = p.featured_media_id`;
const sitePath = (path: string) => (path ? `/${path}/` : "/");
const pageTags = ["pages", "sitemaps"];

r.get("/", wrap(async (req, res) => {
  const params: unknown[] = [`%${(req.query.q as string) || ""}%`];
  let where = `(p.title ILIKE $1 OR p.path ILIKE $1)`;
  if (req.query.status === "draft" || req.query.status === "publish") {
    params.push(req.query.status);
    where += ` AND p.status = $2 AND NOT p.is_system`;
  } else if (req.query.status === "system") where += ` AND p.is_system`;
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.path, p.status, p.is_system, p.seo, p.seo_defaults, p.created_at, p.updated_at
     FROM pages p WHERE ${where} ORDER BY p.is_system, p.path`, params);
  const counts = await pool.query(`SELECT
      count(*) FILTER (WHERE NOT is_system)::int AS custom,
      count(*) FILTER (WHERE NOT is_system AND status = 'publish')::int AS publish,
      count(*) FILTER (WHERE NOT is_system AND status = 'draft')::int AS draft,
      count(*) FILTER (WHERE is_system)::int AS system FROM pages`);
  res.json({ items: rows, counts: counts.rows[0] });
}));

r.get("/:id", wrap(async (req, res) => {
  const { rows } = await pool.query(`${SELECT} WHERE p.id = $1`, [Number(req.params.id) || 0]);
  if (!rows[0]) return res.status(404).json({ error: "Not found" });
  res.json(rows[0]);
}));

function parse(body: any) {
  const sections = (Array.isArray(body.sections) ? body.sections : [])
    .filter((s: any) => s && typeof s === "object" && SECTION_TYPES.has(s.type));
  return {
    title: String(body.title || "").trim(),
    path: cleanPath(body.path),
    sections,
    status: body.status === "publish" ? "publish" : "draft",
    featured_media_id: body.featured_media_id ? Number(body.featured_media_id) : null,
    seo: body.seo && typeof body.seo === "object" && !Array.isArray(body.seo) ? body.seo : {},
  };
}

/** Why `path` cannot be used by page `id` (null when it can) */
async function pathProblem(path: string, id: number | null): Promise<string | null> {
  if (!path) return "Enter the page URL (permalink).";
  if (RESERVED.has(path.split("/")[0])) return `URLs starting with "/${path.split("/")[0]}/" are already used by the website. Choose another URL.`;
  const page = await pool.query(`SELECT title FROM pages WHERE path = $1 AND id <> $2`, [path, id || 0]);
  if (page.rows[0]) return `Another page ("${page.rows[0].title}") already uses /${path}/.`;
  const term = await pool.query(
    `SELECT name FROM terms WHERE taxonomy IN ('listing-city','listing-area') AND lower(trim(both '/' from custom_uri)) = $1 LIMIT 1`, [path]);
  if (term.rows[0]) return `/${path}/ is already the page of "${term.rows[0].name}" (city/area).`;
  const listing = await pool.query(
    `SELECT title FROM listings WHERE lower(trim(both '/' from details->>'custom_uri')) = $1 LIMIT 1`, [path]);
  if (listing.rows[0]) return `/${path}/ is already the page of listing "${listing.rows[0].title}".`;
  return null;
}

r.post("/", wrap(async (req, res) => {
  const b = parse(req.body);
  if (!b.title) return res.status(400).json({ error: "Title is required" });
  if (!b.path) b.path = slugify(b.title);
  const problem = await pathProblem(b.path, null);
  if (problem) return res.status(400).json({ error: problem });
  const { rows } = await pool.query(
    `INSERT INTO pages (title, path, sections, status, featured_media_id, seo) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [b.title, b.path, JSON.stringify(b.sections), b.status, b.featured_media_id, b.seo]);
  await revalidateWebsite([sitePath(b.path)], pageTags);
  res.status(201).json(rows[0]);
}));

r.put("/:id", wrap(async (req, res) => {
  const id = Number(req.params.id) || 0;
  const prev = await pool.query(`SELECT * FROM pages WHERE id = $1`, [id]);
  const old = prev.rows[0];
  if (!old) return res.status(404).json({ error: "Not found" });
  const b = parse(req.body);
  let rows;
  if (old.is_system) {
    // Content, URL and status of a coded page are fixed: only SEO and the social image change
    ({ rows } = await pool.query(
      `UPDATE pages SET seo = $1, featured_media_id = $2, updated_at = now() WHERE id = $3 RETURNING *`,
      [b.seo, b.featured_media_id, id]));
  } else {
    if (!b.title) return res.status(400).json({ error: "Title is required" });
    if (!b.path) b.path = slugify(b.title);
    const problem = await pathProblem(b.path, id);
    if (problem) return res.status(400).json({ error: problem });
    ({ rows } = await pool.query(
      `UPDATE pages SET title=$1, path=$2, sections=$3, status=$4, featured_media_id=$5, seo=$6, updated_at=now()
       WHERE id=$7 RETURNING *`,
      [b.title, b.path, JSON.stringify(b.sections), b.status, b.featured_media_id, b.seo, id]));
  }
  await revalidateWebsite([...new Set([sitePath(old.path), sitePath(rows[0].path)])], pageTags);
  res.json(rows[0]);
}));

r.delete("/:id", wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT path, is_system FROM pages WHERE id = $1`, [Number(req.params.id) || 0]);
  if (!rows[0]) return res.status(404).json({ error: "Not found" });
  if (rows[0].is_system) return res.status(400).json({ error: "Built-in website pages cannot be deleted." });
  await pool.query(`DELETE FROM pages WHERE id = $1`, [Number(req.params.id)]);
  await revalidateWebsite([sitePath(rows[0].path)], pageTags);
  res.status(204).end();
}));

// Copy a page as a draft at a free URL ("…/delhi" -> "…/delhi-copy"), e.g. to make the same page for another city
r.post("/:id/clone", wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT * FROM pages WHERE id = $1`, [Number(req.params.id) || 0]);
  const src = rows[0];
  if (!src) return res.status(404).json({ error: "Not found" });
  if (src.is_system) return res.status(400).json({ error: "Built-in website pages cannot be duplicated." });
  let path = `${src.path}-copy`;
  for (let i = 2; (await pool.query(`SELECT 1 FROM pages WHERE path = $1`, [path])).rowCount; i++) path = `${src.path}-copy-${i}`;
  const out = await pool.query(
    `INSERT INTO pages (title, path, sections, status, featured_media_id, seo) VALUES ($1,$2,$3,'draft',$4,$5) RETURNING *`,
    [`${src.title} (Copy)`, path, JSON.stringify(src.sections), src.featured_media_id, src.seo]);
  res.status(201).json(out.rows[0]);
}));

export default r;
