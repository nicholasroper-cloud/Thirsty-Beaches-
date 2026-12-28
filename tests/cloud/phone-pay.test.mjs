// node tests/cloud/phone-pay.test.mjs — phone pay: only offered when it can really charge, sales tax, and cancelling without a double charge.
import assert from "node:assert/strict";
import { handleQr, qrMemo, paidAfterCancel } from "../../cloud/src/qr.js"; import { handleOrderAhead, oaMemo } from "../../cloud/src/order-ahead.js";
import { taxMemo, unitTax, pickRates } from "../../cloud/src/tax.js"; import { phonePage } from "../../cloud/src/phone-page.js";
let n = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; }, ok = (c, m) => { assert.ok(c, m); n++; }; console.error = console.warn = () => {};
const TAX = { id: "TAX1", name: "Sales Tax", rate: 745000, isDefault: true }; let rates = [TAX], taxDown = false, co = 200, sent = [], orders = [];
globalThis.fetch = async (u, i = {}) => { u = String(u); const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (u.includes("/tax_rates")) return taxDown ? J({}, 503) : J({ elements: rates });
  if (u.includes("/checkouts")) { sent.push({ u, i, b: JSON.parse(i.body) }); return co === 200 ? J({ href: "https://www.clover.com/pay/s1", checkoutSessionId: "s1", expirationTime: Date.now() + 9e5 }) : J({ message: "no" }, co); }
  if (u.includes("/orders?")) return J({ elements: orders }); if (u.includes("/where")) return J({ open: true, label: "x" });
  if (u.includes("kiosk-control")) return J({ soldOut: [], soldOutOptions: [], specials: [] }); if (u.includes("relay")) throw new Error("the relay must never be used for a checkout"); return J({}); };
const mk = (x = {}) => { const m = new Map(); const o = { m, puts: 0, dels: 0, STATE: { async get(k, t) { const v = m.has(k) ? m.get(k) : null; return v && t === "json" ? JSON.parse(v) : v; }, async put(k, v) { o.puts++; m.set(k, String(v)); }, async delete(k) { o.dels++; m.delete(k); }, async list() { return { keys: [], list_complete: true }; } },
  CLOVER_MERCHANT_ID: "M", CLOVER_API_TOKEN: "t", CLOVER_ECOMM_TOKEN: "own-key", ORDER_AHEAD: "true", LG_ORDERS: "true", ...x }; return o; };
const S = "https://station.thirstybeaches.com", fresh = () => { taxMemo.v = null; oaMemo.where = null; oaMemo.control = null; qrMemo.orders = null; qrMemo.lastCheck.clear(); sent = []; };
const call = async (env, p, method = "GET", body) => { const q = new Request(S + p, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }); const r = await handleQr(q, env, new URL(q.url)); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { s: r.status, j, t, to: r.headers.get("location") }; };
const oa = async env => (await handleOrderAhead(new Request(S + "/api/order-ahead"), env, new URL(S + "/api/order-ahead"))).json();
const cart = { name: "Nick", lines: [{ name: "Sandy Bottom", unit: 6.5, qty: 2, mods: [], catKey: "floats" }] };
// only offered when it can charge
for (const [what, x, set, why] of [["no key, relay key only", { CLOVER_ECOMM_TOKEN: "", RELAY_KEY: "f".repeat(64) }, () => {}, "no-checkout-key"], ["no default tax (Clover today)", {}, () => { rates = [{ ...TAX, isDefault: false }]; }, "tax-not-set"],
  ["default tax is 0%", {}, () => { rates = [{ ...TAX, rate: 0 }]; }, "tax-not-set"], ["Clover can't be asked", {}, () => { taxDown = true; }, "tax-unavailable"], ["switched off", { QR_ENABLED: "0" }, () => {}, "switched-off"]]) {
  rates = [TAX]; taxDown = false; set(); const env = mk(x);
  fresh(); let r = await call(env, "/api/qr"); eq([r.s, r.j.why], [503, why], what); fresh(); r = await call(env, "/api/qr", "POST", cart); eq([r.s, r.j.error, sent.length], [503, "qr-off", 0], what);
  fresh(); const o = await oa(env); eq([o.enabled, o.lg.enabled], [false, false], what); }
rates = [TAX]; taxDown = false;
{ const env = mk(); fresh(); eq((await call(env, "/api/qr")).j, { enabled: true }); eq((await oa(env)).enabled, true);
  co = 401; eq((await call(env, "/api/qr", "POST", cart)).s, 502); eq((await call(env, "/api/qr")).j.why, "checkout-key-refused", "a refused key switches the button off"); co = 200;
  const e2 = mk(); co = 500; await call(e2, "/api/qr", "POST", cart); eq((await call(e2, "/api/qr")).s, 200, "a Clover hiccup does not"); co = 200;
  const e3 = mk(); fresh(); await call(e3, "/api/qr"); taxDown = true; taxMemo.v = null; eq((await call(e3, "/api/qr")).s, 200, "last known rate for a day"); taxDown = false; }
// tax
eq([unitTax(650, [TAX]), unitTax(528, [TAX]), unitTax(650, [])], [48, 39, 0]); eq(pickRates([TAX, { ...TAX, deletedTime: 1 }, { ...TAX, rate: 7450000 }]).length, 1);
const start = async env => { fresh(); orders = []; const r = await call(env, "/api/qr", "POST", cart); eq(r.s, 200, r.t); return r.j; };
{ const env = mk(), d = await start(env); eq([d.subtotal, d.tax, d.total], [1300, 96, 1396]); const b = sent[0].b;
  ok(b.shoppingCart.lineItems.every(l => l.price === 650 && l.taxRates.length === 1 && l.taxRates[0].id === "TAX1" && l.taxRates[0].rate === 745000)); eq(sent[0].i.headers.authorization, "Bearer own-key");
  const v = (await call(env, "/api/qr/" + d.ref)).j; eq([v.tax, v.total, v.href], [96, 1396, "/r/" + d.ref + "/pay"]); ok(!JSON.stringify(v).includes("clover.com"), "the Clover link is only behind /pay");
  const page = phonePage(v, {}); for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]); n++; }
// cancel: no phone opened the payment page
const paid = ref => [{ id: "ORDER1", createdTime: Date.now(), paymentState: "PAID", lineItems: { elements: [{ note: "KQ-" + ref + " · Nick" }] } }];
{ const env = mk(), d = await start(env), C = "/api/qr/" + d.ref + "/cancel"; let r = await call(env, C, "POST", {}); eq([r.j.cancelled, r.j.opened], [true, false]);
  eq((await call(env, "/r/" + d.ref + "/pay")).to, S + "/r/" + d.ref, "Pay no longer goes to Clover"); eq((await call(env, "/api/qr/" + d.ref)).j.status, "cancelled"); ok((await call(env, "/r/" + d.ref)).t.includes("This order was cancelled")); }
// the phone has it open: ask first, then cancel, and flag a payment that still comes in
{ const env = mk(), d = await start(env), C = "/api/qr/" + d.ref + "/cancel"; eq((await call(env, "/r/" + d.ref + "/pay")).to, "https://www.clover.com/pay/s1");
  let r = await call(env, C, "POST", {}); eq([r.j.cancelled, r.j.opened], [false, true]); eq((await call(env, "/r/" + d.ref + "/pay")).to, "https://www.clover.com/pay/s1", "they kept going: Pay still works");
  r = await call(env, C, "POST", { force: true }); eq([r.j.cancelled, r.j.opened], [true, true]); eq((await call(env, "/r/" + d.ref + "/pay")).to, S + "/r/" + d.ref);
  orders = paid(d.ref); qrMemo.orders = null; qrMemo.lastCheck.clear(); eq(await paidAfterCancel(env, orders[0].lineItems.elements), true, "crew sees PAID AFTER CANCEL"); eq((await call(env, "/api/qr/" + d.ref)).j.status, "paid"); }
// they paid a second before tapping Cancel; a normal paid order is not flagged
{ const env = mk(), d = await start(env); await call(env, "/r/" + d.ref + "/pay"); await call(env, "/api/qr/" + d.ref); orders = paid(d.ref); qrMemo.orders = null; const r = await call(env, "/api/qr/" + d.ref + "/cancel", "POST", { force: true }); eq([r.j.cancelled, r.j.status], [false, "paid"]); ok(r.j.ticket); eq(await paidAfterCancel(env, orders[0].lineItems.elements), false, "one payment is never flagged for a refund");
  const w = env.puts; for (let i = 0; i < 5; i++) await call(env, "/api/qr/" + d.ref + "/cancel", "POST", { force: true }); eq(env.puts, w, "cancel on a paid order writes nothing"); eq(await paidAfterCancel(env, orders[0].lineItems.elements), false); }
// repeated calls write nothing more, and no mark is written twice or deleted (KV: one write a second per key)
{ const env = mk(), d = await start(env), C = "/api/qr/" + d.ref + "/cancel"; await call(env, "/r/" + d.ref + "/pay"); await call(env, C, "POST", {}); const w = env.puts; for (let i = 0; i < 5; i++) { await call(env, "/r/" + d.ref + "/pay"); await call(env, C, "POST", {}); } eq([env.puts - w, env.dels], [0, 0]); }
// timed out: "nothing was charged" only if no phone got to the payment page
 for (const go of [false, true]) { const env = mk(), d = await start(env); if (go) await call(env, "/r/" + d.ref + "/pay"); const k = "qr:" + d.ref, rec = JSON.parse(env.m.get(k)); rec.created -= 17 * 60000; env.m.set(k, JSON.stringify(rec)); qrMemo.lastCheck.clear(); const v = (await call(env, "/api/qr/" + d.ref)).j; eq([v.status, !!v.opened], ["expired", go]); }
{ const env = mk(), d = await start(env); eq(await paidAfterCancel(env, paid(d.ref)[0].lineItems.elements), false); eq(await paidAfterCancel(env, [{ note: "" }]), false); }
// Phone and kiosk on different Cloudflare locations: each keeps what it read before for a while (KV does this for up to a minute)
const at = env => { const seen = new Map(); return { ...env, STATE: { ...env.STATE, async get(k, t) { if (!seen.has(k)) seen.set(k, await env.STATE.get(k)); const v = seen.get(k); return v && t === "json" ? JSON.parse(v) : v; }, async put(k, v) { seen.set(k, String(v)); return env.STATE.put(k, v); } } }; };
{ // the phone pays after a forced cancel and its location writes the old record back: the crew still sees the flag
  const env = mk(), d = await start(env), phone = at(env); await call(phone, "/r/" + d.ref + "/pay"); const r = await call(at(env), "/api/qr/" + d.ref + "/cancel", "POST", { force: true }); eq([r.j.cancelled, r.j.opened], [true, true]);
  orders = paid(d.ref); qrMemo.orders = null; qrMemo.lastCheck.clear(); eq((await call(phone, "/api/qr/" + d.ref)).j.status, "paid"); eq(JSON.parse(env.m.get("qr:" + d.ref)).status, "paid"); eq(await paidAfterCancel(at(env), orders[0].lineItems.elements), true); }
{ // the phone only looked at its page; the kiosk said "nothing was charged": Pay must not work on the first tap or any later one
  const env = mk(), d = await start(env), phone = at(env); await call(phone, "/r/" + d.ref); const r = await call(at(env), "/api/qr/" + d.ref + "/cancel", "POST", {}); eq([r.j.cancelled, r.j.opened], [true, false]);
  for (let i = 0; i < 3; i++) eq((await call(phone, "/r/" + d.ref + "/pay")).to, S + "/r/" + d.ref, "tap " + (i + 1)); }
{ // still paying after the question: Pay keeps working. A code that timed out unopened is simply cancelled
  const env = mk(), d = await start(env), phone = at(env); await call(phone, "/r/" + d.ref + "/pay"); await call(at(env), "/api/qr/" + d.ref + "/cancel", "POST", {}); eq((await call(phone, "/r/" + d.ref + "/pay")).to, "https://www.clover.com/pay/s1");
  const e2 = mk(), d2 = await start(e2), k = "qr:" + d2.ref, rec = JSON.parse(e2.m.get(k)); rec.created -= 17 * 60000; e2.m.set(k, JSON.stringify(rec)); qrMemo.lastCheck.clear(); const r = await call(e2, "/api/qr/" + d2.ref + "/cancel", "POST", {}); eq([r.j.cancelled, r.j.opened], [true, false]); }
{ const env = mk(); eq((await call(env, "/api/qr/ABCDEFGH/cancel", "POST", {})).s, 404); eq((await call(env, "/api/qr/ABCDEFGH/cancel")).s, 405); eq((await call(env, "/r/nope/pay")).s, 404); }
console.log(`phone pay: ${n} checks ok`);
