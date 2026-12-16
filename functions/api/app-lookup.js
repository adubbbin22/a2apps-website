// Cloudflare Pages Function: GET /api/app-lookup?url=<App Store or Google Play link>
// Reads the app's public store listing so the calculator can pre-fill name, category and platform.
// Nothing is stored. Only Apple's lookup API and play.google.com are ever fetched (URLs are built here, never taken verbatim).

const json = (body, status = 200, cache = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": cache ? `public, max-age=${cache}` : "no-store" },
  });

// Map store genres onto the calculator's categories.
export function mapCategory(genre) {
  const g = String(genre || "").toUpperCase().replace(/[^A-Z]+/g, "_");
  if (/GAME/.test(g)) return "games";
  if (/PRODUCTIVITY|BUSINESS|DEVELOPER/.test(g)) return "productivity";
  if (/UTILIT|TOOLS|PERSONALIZATION|WEATHER|NAVIGATION|MAPS|AUTO/.test(g)) return "utilities";
  if (/HEALTH|FITNESS|MEDICAL/.test(g)) return "health";
  if (/EDUCATION|REFERENCE/.test(g)) return /BOOKS_AND_REFERENCE/.test(g) ? "entertainment" : "education";
  if (/BOOK|NEWS|MAGAZINE|COMIC|ENTERTAINMENT|MUSIC|AUDIO|VIDEO|PHOTO/.test(g)) return "entertainment";
  if (/SOCIAL|COMMUNICATION|DATING/.test(g)) return "social";
  if (/FINANCE/.test(g)) return "finance";
  return "lifestyle";
}

export function parseStoreUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (host === "apps.apple.com" || host === "itunes.apple.com") {
    const id = (u.pathname.match(/\/id(\d{5,})/) || [])[1];
    const country = (u.pathname.match(/^\/([a-z]{2})\//i) || [])[1] || "us";
    return id ? { store: "ios", id, country: country.toLowerCase() } : null;
  }
  if (host === "play.google.com") {
    const id = u.searchParams.get("id");
    return id && /^[A-Za-z0-9._]{3,200}$/.test(id) ? { store: "android", id } : null;
  }
  return null;
}

export function parseItunes(data) {
  const a = data && data.results && data.results[0];
  if (!a) return null;
  return {
    store: "ios",
    name: a.trackName,
    developer: a.sellerName || a.artistName,
    icon: a.artworkUrl100 || a.artworkUrl60,
    genre: a.primaryGenreName,
    category: mapCategory(a.primaryGenreName),
    rating: a.averageUserRating ?? null,
    ratingCount: a.userRatingCount ?? null,
    price: a.price > 0 ? a.formattedPrice : null,
    paid: a.price > 0,
    released: a.releaseDate || null,
    updated: a.currentVersionReleaseDate || null,
  };
}

const decode = (s) =>
  String(s || "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

export function parsePlay(html) {
  if (!html) return null;
  let ld = null;
  for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try { const j = JSON.parse(m[1]); if (j && (j["@type"] === "SoftwareApplication" || j.applicationCategory)) { ld = j; break; } } catch {}
  }
  const meta = (p) => decode((html.match(new RegExp(`<meta[^>]+property="${p}"[^>]+content="([^"]*)"`)) || [])[1]);
  const name = (ld && ld.name) || meta("og:title").replace(/ - Apps on Google Play$/, "");
  if (!name) return null;
  const installs = (html.match(/>([\d.,]+[KMB]?\+)<\/div><div[^>]*>Downloads</) || [])[1] || null;
  const price = ld && ld.offers && (Array.isArray(ld.offers) ? ld.offers[0] : ld.offers);
  const paid = !!(price && Number(price.price) > 0);
  const genre = ld && ld.applicationCategory;
  return {
    store: "android",
    name: decode(name),
    developer: ld && ld.author && decode(ld.author.name),
    icon: (ld && ld.image) || meta("og:image") || null,
    genre: genre ? genre.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null,
    category: mapCategory(genre),
    rating: ld && ld.aggregateRating ? Number(ld.aggregateRating.ratingValue) : null,
    ratingCount: ld && ld.aggregateRating ? Number(ld.aggregateRating.ratingCount) : null,
    installs,
    price: paid ? `$${price.price}` : null,
    paid,
  };
}

export async function onRequestGet({ request }) {
  const target = parseStoreUrl(new URL(request.url).searchParams.get("url") || "");
  if (!target) return json({ ok: false, error: "unsupported_url" }, 400);
  try {
    let out = null;
    if (target.store === "ios") {
      const r = await fetch(`https://itunes.apple.com/lookup?id=${target.id}&country=${target.country}`, { cf: { cacheTtl: 86400 } });
      if (r.ok) out = parseItunes(await r.json());
    } else {
      const r = await fetch(`https://play.google.com/store/apps/details?id=${encodeURIComponent(target.id)}&hl=en&gl=US`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; a2apps-calculator)", "Accept-Language": "en-US" },
        cf: { cacheTtl: 86400 },
      });
      if (r.ok) out = parsePlay(await r.text());
    }
    if (!out) return json({ ok: false, error: "not_found" }, 404);
    return json({ ok: true, ...out }, 200, 86400);
  } catch {
    return json({ ok: false, error: "lookup_failed" }, 502);
  }
}
