import { Pool } from "pg";
import "dotenv/config";

export const pool = new Pool({
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT) || 5432,
  database: process.env.DATABASE_NAME,
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
  ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined,
});

export const TAXONOMIES = {
  "listing-category": "Listing Categories",
  "listing-type": "Listing Types",
  "listing-city": "Listing Cities",
  "listing-area": "Listing Areas",
  "listing-features": "Listing Features",
  "listing-status": "Listing Status",
} as const;
export type Taxonomy = keyof typeof TAXONOMIES;

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS media (
      id SERIAL PRIMARY KEY,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      url TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      alt_text TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS terms (
      id SERIAL PRIMARY KEY,
      taxonomy TEXT NOT NULL,
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      parent_id INTEGER REFERENCES terms(id) ON DELETE SET NULL,
      image_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (taxonomy, slug)
    );
    ALTER TABLE media ADD COLUMN IF NOT EXISTS caption TEXT NOT NULL DEFAULT '';
    ALTER TABLE media ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
    ALTER TABLE terms ADD COLUMN IF NOT EXISTS custom_uri TEXT NOT NULL DEFAULT '';
    CREATE TABLE IF NOT EXISTS listings (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      slug TEXT NOT NULL UNIQUE,
      content TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','publish')),
      featured BOOLEAN NOT NULL DEFAULT false,
      featured_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
      price NUMERIC(12,2),
      price_label TEXT NOT NULL DEFAULT 'night',
      details JSONB NOT NULL DEFAULT '{}',
      seo JSONB NOT NULL DEFAULT '{}',
      appearance JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS listing_terms (
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
      PRIMARY KEY (listing_id, term_id)
    );
    CREATE INDEX IF NOT EXISTS listing_terms_term_idx ON listing_terms(term_id);
    CREATE TABLE IF NOT EXISTS posts (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      content TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','publish')),
      featured_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE posts ADD COLUMN IF NOT EXISTS seo JSONB NOT NULL DEFAULT '{}';
    -- ids from the old WordPress site (set by the WP import; keeps re-imports idempotent)
    ALTER TABLE media ADD COLUMN IF NOT EXISTS wp_id INTEGER UNIQUE;
    ALTER TABLE terms ADD COLUMN IF NOT EXISTS wp_id INTEGER UNIQUE;
    ALTER TABLE terms ADD COLUMN IF NOT EXISTS seo JSONB NOT NULL DEFAULT '{}';
    ALTER TABLE listings ADD COLUMN IF NOT EXISTS wp_id INTEGER UNIQUE;
    ALTER TABLE posts ADD COLUMN IF NOT EXISTS wp_id INTEGER UNIQUE;
    -- Website pages built in the dashboard. path is the full URL path without slashes
    -- ("our-services/residential-property-management/delhi"; '' is the home page).
    -- is_system rows are pages whose content is coded in the website: only their SEO is edited here.
    CREATE TABLE IF NOT EXISTS pages (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL UNIQUE,
      sections JSONB NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','publish')),
      featured_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
      seo JSONB NOT NULL DEFAULT '{}',
      is_system BOOLEAN NOT NULL DEFAULT false,
      seo_defaults JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  // The website's coded pages, so their meta title/description can be edited from the dashboard.
  // seo_defaults is the title/description the website uses when nothing is set here (shown as placeholders).
  for (const [path, title, t, d] of SYSTEM_PAGES) {
    await pool.query(
      `INSERT INTO pages (title, path, status, is_system, seo_defaults) VALUES ($1, $2, 'publish', true, $3)
       ON CONFLICT (path) DO UPDATE SET seo_defaults = EXCLUDED.seo_defaults WHERE pages.is_system`,
      [title, path, { title: t, description: d }],
    );
  }
}

const SYSTEM_PAGES: [path: string, title: string, seoTitle: string, seoDescription: string][] = [
  ["", "Home", "Service Apartments for Corporate by PAJASA", "Service Apartment By PAJASA offers a unique stay experience with attentive care and high-level safety measures."],
  ["about-us", "About Us", "About Us | PAJASA Service Apartments", "PAJASA Stay Solutions offers fully furnished serviced apartments with dedicated caretakers for corporate and long-stay guests across India and abroad."],
  ["services", "Our Services", "Our Services | PAJASA Apartments", "Explore PAJASA serviced apartments, corporate housing, property management and other accommodation solutions."],
  ["corporate", "Corporate Housing", "Corporate Housing Program | PAJASA Service Apartments", "Enterprise serviced housing for companies: furnished apartments for project teams, relocations and long stays across India, with GST invoices and one billing point."],
  ["contact", "Contact Us", "Contact Us | PAJASA Apartments", "Contact PAJASA Apartments for executive stays, group bookings and corporate GST billing. Call +91 77387 77602 or email info@pajasaapartments.com."],
  ["blog", "Blog", "Business Travel Blog By PAJASA", "PAJASA's Business Travel Blog offers a wealth of information on the latest trends, tips, and insights for corporate travellers"],
  ["terms-and-conditions", "Terms and Conditions", "Terms and Conditions - PAJASA Service Apartments", "PAJASA Apartments booking, cancellation, refund and privacy terms: short and long stay cancellation rules, payments, and how we collect and use your information."],
  ["terms-of-use", "Terms of Use", "Terms of Use - PAJASA Service Apartments", "www.pajasaapartments.com owned and operated by PAJASA STAY SOLUTIONS PVT LTD, a company incorporated under the laws of India. Terms of use for the website."],
];
