// Cloudflare Pages Function: POST /api/lead
// Receives monetization-calculator submissions.
//
// Configure in Cloudflare Pages → Settings → Functions:
//   KV binding  LEADS             (stores every lead as JSON)
//   Env var     LEAD_WEBHOOK_URL  (optional: Slack/Discord/Zapier/Make webhook for instant alerts)
// With neither configured the endpoint returns 503 and the page still shows the report.

const MAX_BYTES = 16 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function onRequestPost({ request, env }) {
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return json({ ok: false, error: "too_large" }, 413);

  let data;
  try { data = JSON.parse(raw); } catch { return json({ ok: false, error: "bad_json" }, 400); }

  // Honeypot: bots fill the hidden "company" field. Pretend success.
  if (data.company) return json({ ok: true });

  const email = String(data.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return json({ ok: false, error: "bad_email" }, 400);

  const str = (v, n = 300) => (v == null ? null : String(v).slice(0, n));
  const lead = {
    id: crypto.randomUUID(),
    receivedAt: new Date().toISOString(),
    email,
    appUrl: str(data.appUrl, 500),
    openToOffer: Boolean(data.openToOffer),
    inputs: data.inputs && typeof data.inputs === "object" ? data.inputs : {},
    results: data.results && typeof data.results === "object" ? data.results : {},
    store: data.store && typeof data.store === "object" ? data.store : null,
    page: str(data.page),
    referrer: str(data.referrer, 500),
    country: request.cf?.country || null,
  };

  const tasks = [];
  if (env.LEADS) {
    // Hot leads sort first in `wrangler kv key list --prefix=hot:`
    const prefix = lead.openToOffer ? "hot" : "lead";
    tasks.push(env.LEADS.put(`${prefix}:${lead.receivedAt}:${lead.id}`, JSON.stringify(lead)));
  }
  if (env.LEAD_WEBHOOK_URL) {
    const r = lead.results, i = lead.inputs;
    const pc = (x) => (typeof x === "number" ? Math.round(x * 100) + "%" : "?");
    const text =
      `${lead.openToOffer ? "🔥 OPEN TO OFFER — " : ""}New calculator lead: ${email}\n` +
      `${i.appName || "(no name)"} ${lead.appUrl || ""}\n` +
      `Score ${r.score} (${r.tier}) · ${i.category}/${i.platform} · MAU ${i.mau} · MRR $${i.revenue} · costs $${i.costs ?? "?"}\n` +
      `Top-tier geo ${pc(i.tier1Share)} · D1 ${pc(i.d1Retention)} · D30 ${pc(i.d30Retention)} · session ${i.sessionMinutes ?? "?"} min\n` +
      (lead.store ? `Store: ★${lead.store.rating ?? "?"} (${lead.store.ratingCount ?? "?"} ratings)${lead.store.installs ? " · " + lead.store.installs + " downloads" : ""}\n` : "") +
      `SDE $${r.sde} · est. $${r.valuationLow}–$${r.valuationHigh} · upside to median $${r.upsideMedian ?? "?"}/yr`;
    tasks.push(fetch(env.LEAD_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text, lead }), // `text` for Slack, `content` for Discord
    }));
  }
  if (!tasks.length) return json({ ok: false, error: "not_configured" }, 503);

  const results = await Promise.allSettled(tasks);
  const stored = results.some((x) => x.status === "fulfilled" && (!x.value || x.value.ok !== false));
  return json({ ok: stored }, stored ? 200 : 502);
}

export const onRequest = () => json({ ok: false, error: "method_not_allowed" }, 405);
