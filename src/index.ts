import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import "dotenv/config";
import { initDb, pool } from "./db";
import { pgError } from "./utils";
import terms from "./routes/terms";
import posts from "./routes/posts";
import media, { UPLOAD_DIR } from "./routes/media";
import listings from "./routes/listings";
import pages from "./routes/pages";
import seo from "./routes/seo";
import site from "./routes/public";
import { authRoutes, requireAuth } from "./auth";

const app = express();
const corsOrigins = (process.env.CORS_ORIGIN || "*").split(",").map((o) => o.trim()).filter(Boolean);
app.use(cors({ origin: corsOrigins.includes("*") ? "*" : corsOrigins }));
app.use(express.json({ limit: "5mb" }));
app.use("/uploads", express.static(UPLOAD_DIR));

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.use("/api/auth", authRoutes);
app.get("/api/stats", requireAuth, async (_req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT (SELECT count(*) FROM posts)::int AS posts,
             (SELECT count(*) FROM pages WHERE NOT is_system)::int AS pages,
             (SELECT count(*) FROM listings)::int AS listings,
             (SELECT count(*) FROM media)::int AS media,
             COALESCE((SELECT json_object_agg(taxonomy, c) FROM
               (SELECT taxonomy, count(*)::int c FROM terms GROUP BY taxonomy) x), '{}') AS terms`);
    res.json(rows[0]);
  } catch (e) { next(e); }
});
app.use("/api/taxonomies", requireAuth, terms);
app.use("/api/posts", requireAuth, posts);
app.use("/api/media", requireAuth, media);
app.use("/api/listings", requireAuth, listings);
app.use("/api/pages", requireAuth, pages);
app.use("/api/seo", requireAuth, seo);
// Public read-only API used by the website
app.use("/api/properties", site.properties);
app.use("/api/cities", site.cities);
app.use("/api/blogs", site.blogs);
app.use("/api/site-pages", site.sitePages);

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => pgError(err, res));

const port = Number(process.env.PORT) || 8002;
initDb()
  .then(() => app.listen(port, () => console.log(`API running on http://localhost:${port}`)))
  .catch((e) => { console.error("DB init failed:", e.message); process.exit(1); });
