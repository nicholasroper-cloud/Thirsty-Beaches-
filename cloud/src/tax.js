/* Sales tax for "Pay on my phone" (kiosk, order ahead, LG). Clover's Hosted Checkout does NOT add the merchant's default tax by itself
   (docs.clover.com "Creating a Hosted Checkout session"): every line must carry taxRates. The rate always comes from Clover (the rates
   marked "default" there), never from this code. No default tax, or Clover can't be asked = phone pay is off, never "no tax".
   Clover's unit: 10% = 1000000. TAX_FREE = "true" is the only way to sell without tax. */
const TTL_MS = 5 * 60000, KEEP_MS = 24 * 3600000, FAIL_TTL_MS = 30000;
export const taxMemo = { v: null, at: 0 };
const PER_ONE = 1e7;

export function pickRates(elements) {
  const out = [];
  for (const t of elements || []) {
    if (!t || t.isDefault !== true || t.deletedTime) continue;
    if (!t.id || !Number.isInteger(t.rate) || t.rate <= 0 || t.rate > 2000000) continue;      // over 20% is a typing mistake, not a tax
    out.push({ id: String(t.id), name: String(t.name || "Sales Tax").slice(0, 60), rate: t.rate });
  }
  return out;
}
/* tax of one unit in cents, rounded per unit like the kiosk's quote.js */
export const unitTax = (cents, rates) => rates.reduce((a, t) => a + Math.round(cents * t.rate / PER_ONE), 0);

/* -> {ok:true, rates} | {ok:false, error:"tax-not-set"|"tax-unavailable"} */
export async function salesTax(env) {
  if (String(env.TAX_FREE || "").trim().toLowerCase() === "true") return { ok: true, rates: [] };
  const now = Date.now(), m = taxMemo.v;
  if (m && now >= taxMemo.at && now - taxMemo.at < (m.ok ? TTL_MS : FAIL_TTL_MS)) return m;
  let out;
  try {
    const r = await fetch(`${env.CLOVER_BASE_URL || "https://api.clover.com"}/v3/merchants/${env.CLOVER_MERCHANT_ID}/tax_rates?limit=100`,
      { headers: { Authorization: `Bearer ${env.CLOVER_API_TOKEN}` } });
    if (!r.ok) throw new Error("tax_rates -> " + r.status);
    const d = await r.json();
    if (!d || !Array.isArray(d.elements)) throw new Error("tax_rates: unexpected answer");
    const rates = pickRates(d.elements);
    out = rates.length ? { ok: true, rates } : { ok: false, error: "tax-not-set" };
    if (out.ok && !(m && m.ok && JSON.stringify(m.rates) === JSON.stringify(rates))) await env.STATE.put("qrtax", JSON.stringify({ at: now, rates }), { expirationTtl: 86400 });
  } catch (e) {
    console.error("sales tax:", e && e.message);
    const saved = await env.STATE.get("qrtax", "json").catch(() => null);           // Clover had a hiccup: the last known rate, for a day at most
    out = saved && Array.isArray(saved.rates) && saved.rates.length && now - saved.at < KEEP_MS ? { ok: true, rates: saved.rates } : { ok: false, error: "tax-unavailable" };
  }
  taxMemo.v = out; taxMemo.at = now;
  return out;
}
