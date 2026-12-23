// Import dashboard pages from a seed JSON file through the dashboard API.
//
//   API_URL=http://localhost:8002 ADMIN_USER=admin ADMIN_PASSWORD=... \
//     node scripts/import-pages.mjs seeds/property-management-pages.json [--dry-run]
//
// - Images are downloaded from their current address and uploaded to the media library
//   (S3/CloudFront when the backend has S3 configured), with alt text. Re-runs reuse them.
// - A page whose URL already exists is updated; otherwise it is created.
import fs from "node:fs";
import path from "node:path";

const API = (process.env.API_URL || "http://localhost:8002").replace(/\/+$/, "");
const file = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
if (!file) { console.error("Usage: node scripts/import-pages.mjs <seed.json> [--dry-run]"); process.exit(1); }
const { pages } = JSON.parse(fs.readFileSync(file, "utf8"));

let token = "";
async function api(method, p, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(API + p, {
    method,
    headers: { ...(isForm ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${data?.error || ""}`);
  return data;
}

const MARK = "Imported from ";
async function main() {
  ({ token } = await api("POST", "/api/auth/login", { username: process.env.ADMIN_USER, password: process.env.ADMIN_PASSWORD }));
  console.log(`Logged in to ${API}${dryRun ? " (dry run: nothing will be changed)" : ""}`);

  // Images uploaded by an earlier run, by their source address
  const uploaded = new Map((await api("GET", "/api/media"))
    .filter((m) => m.description?.startsWith(MARK)).map((m) => [m.description.slice(MARK.length), m.url]));

  async function mediaUrl(src, alt) {
    if (!src || !/^https?:\/\//.test(src)) return src;
    if (uploaded.has(src)) return uploaded.get(src);
    if (dryRun) { console.log(`  would upload ${src}`); return src; }
    const res = await fetch(src);
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !type.startsWith("image/")) { console.warn(`  ! image not found, kept original address: ${src} (${res.status})`); return src; }
    const fd = new FormData();
    fd.append("files", new Blob([await res.arrayBuffer()], { type }), path.basename(new URL(src).pathname));
    const [m] = await api("POST", "/api/media", fd);
    await api("PUT", `/api/media/${m.id}`, { title: alt || m.title, alt_text: alt || "", caption: "", description: MARK + src });
    uploaded.set(src, m.url);
    console.log(`  uploaded ${path.basename(src)} -> ${m.url}`);
    return m.url;
  }

  const existing = (await api("GET", "/api/pages")).items;
  for (const page of pages) {
    console.log(`\n${page.title}  (/${page.path}/)`);
    const sections = [];
    for (const s of page.sections) {
      const copy = { ...s };
      if (copy.image_url) copy.image_url = await mediaUrl(copy.image_url, copy.image_alt);
      if (copy.items) copy.items = await Promise.all(copy.items.map(async (it) => (it.image_url ? { ...it, image_url: await mediaUrl(it.image_url, it.image_alt) } : it)));
      sections.push(copy);
    }
    const body = { title: page.title, path: page.path, status: page.status || "draft", sections, seo: page.seo || {} };
    const found = existing.find((p) => p.path === page.path);
    if (dryRun) { console.log(`  would ${found ? "update" : "create"} page with ${sections.length} sections`); continue; }
    const saved = found ? await api("PUT", `/api/pages/${found.id}`, body) : await api("POST", "/api/pages", body);
    console.log(`  ${found ? "updated" : "created"} page #${saved.id} (${saved.status}, ${sections.length} sections)`);
  }
  console.log("\nDone.");
}

main().catch((e) => { console.error("Import failed:", e.message); process.exit(1); });
