/* "Pay at the window" from the LG StanbyME screen (it has no trailer PC to make the order).
     GET  /api/lg/order  -> {ok, canCreate}: is the key right, and may our Clover key create orders? Creates nothing.
     POST /api/lg/order  {orderKey, name, lines} -> {ok, orderId, ticket, seq, name}
   Needs the LG_KEY secret (X-LG-Key header, only this screen has it), LG_ORDERS and LG_WINDOW "true", and the trailer open.
   The order is written the way kiosk-server.js createOrder() writes it, so the make station shows the same ticket and "COLLECT $x".
   Prices come from validateCart(), never from the screen. orderKey makes a repeated send return the first order, not a second one. */
import { validateCart } from "./qr.js";
import { lgWindowOn, trailerStatus, soldOutGate } from "./order-ahead.js";
import { keyMatches, seqForOrder } from "./ticket.js";
import { cleanCustomerName } from "./name-filter.js";
import { KIOSK_MENU } from "./kiosk-menu.js";

const MAX_UNITS = 20, MAX_CENTS = 15000;                              // one Clover call per drink: keep well under the Worker's request limit
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function clover(env, method, p, body) {
  const r = await fetch(`${env.CLOVER_BASE_URL || "https://api.clover.com"}/v3/merchants/${env.CLOVER_MERCHANT_ID}${p}`, {
    method, headers: { Authorization: `Bearer ${env.CLOVER_API_TOKEN}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { const e = new Error(`Clover ${method} ${p.replace(/[A-Z0-9]{13}/g, "ID")} -> ${r.status}`); e.status = r.status; throw e; }
  return method === "DELETE" ? null : r.json();
}

/* same line format as kiosk-server.js fitLineName() / modsNote() */
export function fitLineName(name, mods) {
  let out = String(name || "Item").slice(0, 127), first = true;
  for (const m of mods) { const next = out + (first ? " · " : ", ") + m; if (next.length > 127) break; out = next; first = false; }
  return out;
}
export function modsNote(mods) {
  let out = "MODS:", first = true;
  for (const m of mods) { const next = out + (first ? " " : " | ") + m; if (next.length > 480) break; out = next; first = false; }
  return first ? "" : out;
}

async function overLimit(env) {
  const limit = Math.max(1, parseInt(env.LG_WINDOW_PER_HOUR || "60", 10) || 60), key = `rlw:${Math.floor(Date.now() / 3600000)}`;
  const n = parseInt((await env.STATE.get(key)) || "0", 10) || 0;
  if (n >= limit) return true;
  await env.STATE.put(key, String(n + 1), { expirationTtl: 7200 });
  return false;
}

export async function handleLgOrder(req, env) {
  if (!lgWindowOn(env)) return json({ error: "lg-window-off" }, 503);
  if (!(await keyMatches(req.headers.get("x-lg-key") || "", env.LG_KEY))) return json({ error: "key required" }, 401);
  if (req.method === "GET") {                                         // a write to an order that does not exist: 404 = may write, 401/403 = read-only key
    try { await clover(env, "POST", "/orders/LGCHECK000000", { note: "x" }); } catch (e) { return json({ ok: true, canCreate: e.status === 404, clover: e.status || 0 }); }
    return json({ ok: true, canCreate: true });
  }
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!/^application\/json\b/i.test(req.headers.get("content-type") || "")) return json({ error: "json only" }, 415);
  const raw = await req.text();
  if (raw.length > 32000) return json({ error: "too-big" }, 413);
  let body; try { body = JSON.parse(raw); } catch { return json({ error: "bad json" }, 400); }
  const orderKey = String((body && body.orderKey) || "");
  if (!/^[a-z0-9-]{16,40}$/i.test(orderKey)) return json({ error: "bad orderKey" }, 400);

  const slot = "lgo:" + orderKey, seen = await env.STATE.get(slot, "json");
  if (seen) return seen.out ? json(seen.out) : json({ error: "in-progress" }, 409);
  if (!(await trailerStatus(env)).open) return json({ error: "closed" }, 409);
  const v = await validateCart(env, body);
  if (!v.ok) return json({ error: v.error, line: v.line, detail: v.detail }, v.status);
  const units = v.lines.reduce((a, l) => a + l.qty, 0), total = v.lines.reduce((a, l) => a + l.price * l.qty, 0);
  if (units > MAX_UNITS || total > MAX_CENTS) return json({ error: "too-big", max: MAX_UNITS }, 400);
  const sold = await soldOutGate(env, v.lines, KIOSK_MENU);
  if (sold) return json(sold.body, sold.status);
  const name = cleanCustomerName(String(body.name || "").slice(0, 60));
  if (!name) return json({ error: "name-required" }, 400);
  if (await overLimit(env)) return json({ error: "rate-limited" }, 429);

  await env.STATE.put(slot, JSON.stringify({ at: Date.now() }), { expirationTtl: 60 });
  let id = null;
  try {
    const order = await clover(env, "POST", "/orders", { state: "open", note: `${name} — Kiosk order` });
    id = order && order.id;
    if (!id) throw new Error("Clover returned no order id");
    for (const l of v.lines) for (let i = 0; i < l.qty; i++) {
      const li = { name: fitLineName(l.name, l.mods), price: l.price }, note = modsNote(l.mods);
      try { await clover(env, "POST", `/orders/${id}/line_items`, note ? { ...li, note } : li); }
      catch (e) { if (!note || e.status !== 400) throw e; await clover(env, "POST", `/orders/${id}/line_items`, li); }     // note refused: the name still carries the add-ons
    }
  } catch (e) {
    console.error("LG window order failed:", e.message);
    if (id) try { await clover(env, "DELETE", `/orders/${id}`); } catch (x) { console.error("LG window order: could not remove the partial order", x.message); }
    await env.STATE.delete(slot);
    return json({ error: "order-failed" }, 502);
  }
  // the drinks are in: from here on nothing may undo the order. Without a number the station still ranks it the same way.
  const t = await seqForOrder(env, id), seq = /^\d+$/.test(t) ? +t : null;
  if (seq) try { await clover(env, "POST", `/orders/${id}`, { note: `${name} — Kiosk order #${seq}` }); } catch (e) { console.error("LG window order: number not saved", e.message); }
  const out = { ok: true, orderId: id, ticket: id.slice(-4).toUpperCase(), seq, name };
  await env.STATE.put(slot, JSON.stringify({ out }), { expirationTtl: 3600 });
  return json(out);
}
