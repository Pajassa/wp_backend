const env = (k: string) => (process.env[k] || "").trim();

function buildRevalidateUrls(): string[] {
  const raw = env("REVALIDATE_URL");
  if (!raw) return [];
  return raw
    .split(",")
    .map((u) => u.trim().replace(/\/+$/, ""))
    .filter(Boolean)
    .map((u) => (u.endsWith("/api/revalidate") ? u : `${u}/api/revalidate`));
}

/**
 * Notify one or more Next.js website instances to purge cached property/city data
 * immediately after a listing mutation. Failures are logged but never fail the API request.
 */
export async function revalidateWebsite(paths: string[] = [], tags: string[] = ["properties", "cities", "sitemaps"]): Promise<void> {
  const urls = buildRevalidateUrls();
  const secret = env("REVALIDATE_SECRET");
  if (!urls.length || !secret) return;

  const body = JSON.stringify({ tags, paths });

  await Promise.allSettled(
    urls.map(async (url) => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-revalidate-secret": secret,
          },
          body,
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) {
          console.warn(`Revalidate ${url} failed with HTTP ${res.status}`);
        }
      } catch (err: any) {
        console.warn(`Revalidate ${url} error:`, err?.message || err);
      }
    }),
  );
}
