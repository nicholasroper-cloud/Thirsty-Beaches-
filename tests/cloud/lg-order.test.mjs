// node tests/cloud/lg-order.test.mjs — "Pay at the window" from the LG screen (cloud/src/lg-order.js). Fake KV, fake Clover, no network.
import assert from "node:assert/strict";
import worker from "../../cloud/src/index.js";
import { oaMemo } from "../../cloud/src/order-ahead.js";
import { cleanCustomerName } from "../../cloud/src/name-filter.js";
import { ticketGate, splitLine } from "../../cloud/src/ticket.js";
console.error = () => {};
const KEY = "k".repeat(40), orders = new Map(); let n = 0, open = true, sold = [], failLine = 0, readOnly = false, refuseNote = false, writes = 0, checks = 0;
globalThis.fetch = async (url, init = {}) => {
  url = String(url); const m = init.method || "GET", J = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (url.includes("/where")) return J({ open, label: "" });
  if (url.includes("kiosk-control.json")) return J({ soldOut: [], soldOutOptions: sold });
  const p = new URL(url).pathname.replace("/v3/merchants/M", ""), b = init.body ? JSON.parse(init.body) : null;
  if (m === "GET") return J({ elements: p === "/orders" ? [...orders.values()].reverse() : [] });
  if (readOnly) return J({}, 401);
  writes++;
  if (m === "POST" && p === "/orders") { const id = "LGORDER" + String(++n).padStart(6, "0"); orders.set(id, { id, createdTime: Date.now() + n, paymentState: "OPEN", ...b, lineItems: { elements: [] } }); return J({ id }); }
  const id = p.split("/")[2], o = orders.get(id); if (!o) return J({}, 404);
  if (m === "DELETE") { orders.delete(id); return new Response("", { status: 200 }); }
  if (p.endsWith("/line_items")) { if (failLine && o.lineItems.elements.length + 1 === failLine) return J({}, 500); if (refuseNote && b.note) return J({}, 400); o.lineItems.elements.push(b); return J(b); }
  Object.assign(o, b); return J(o);
};
const kv = () => { const m = new Map(); return { _m: m, get: async (k, t) => { const v = m.get(k) ?? null; return v && t === "json" ? JSON.parse(v) : v; }, put: async (k, v) => void m.set(k, String(v)), delete: async k => void m.delete(k), list: async () => ({ keys: [], list_complete: true }) }; };
const env = (x = {}) => ({ STATE: kv(), CLOVER_MERCHANT_ID: "M", CLOVER_API_TOKEN: "t", STATION_KEY: "s-123456", LG_ORDERS: "true", LG_WINDOW: "true", LG_KEY: KEY, ASSETS: { fetch: async () => new Response("") }, ...x });
let k = 0; const newKey = () => "order-key-" + String(++k).padStart(8, "0");
const soda = { name: "Thirst Trap", unit: 5.28, qty: 1, catKey: "dirtysodas", mods: ["Medium 24oz", "Dr Pepper", "Raspberry Puree"] };
const send = async (e, body = {}, { key = KEY, method = "POST" } = {}) => {
  oaMemo.where = oaMemo.control = null; oaMemo.whereAt = oaMemo.controlAt = 0; checks++;
  const r = await worker.fetch(new Request("https://station.test/api/lg/order", { method, headers: { "content-type": "application/json", ...(key ? { "x-lg-key": key } : {}) },
    body: method === "POST" ? JSON.stringify({ orderKey: newKey(), name: "Nick", lines: [soda], ...body }) : undefined }), e, {});
  return { s: r.status, ...(await r.json()) }; };
const none = async (r, s, error, what) => { const x = await r; assert.deepEqual([x.s, x.error, orders.size], [s, error, 0], what); return x; };

// refused, and nothing reaches Clover
await none(send(env({ LG_WINDOW: "false" })), 503, "lg-window-off"); await none(send(env({ LG_ORDERS: "false" })), 503, "lg-window-off");
await none(send(env({ LG_KEY: "short" })), 503, "lg-window-off", "a weak key never counts"); await none(send(env({ LG_KEY: undefined })), 503, "lg-window-off");
await none(send(env(), {}, { key: "" }), 401, "key required"); await none(send(env(), {}, { key: "s-123456" }), 401, "key required", "the station key is a different key");
await none(send(env(), { lines: [{ ...soda, unit: 1 }] }), 400, "price-mismatch"); await none(send(env(), { lines: [] }), 400, "bad-cart");
await none(send(env(), { lines: [{ ...soda, qty: 20 }, soda] }), 400, "too-big"); await none(send(env(), { orderKey: "x" }), 400, "bad orderKey"); await none(send(env(), { name: "  " }), 400, "name-required");
open = false; await none(send(env()), 409, "closed"); open = true;
sold = ["puree:Raspberry"]; assert.equal((await none(send(env()), 409, "sold-out")).item, "Raspberry Puree"); sold = [];
assert.equal(writes, 0);
// a normal order: the ticket the kiosk would make
let e = env(), r = await send(e, { lines: [{ ...soda, qty: 2 }] });
assert.deepEqual([r.s, r.ok, r.seq, r.name], [200, true, 101, "Nick"]);
let o = orders.get(r.orderId); assert.equal(o.note, "Nick — Kiosk order #101"); assert.equal(o.state, "open"); assert.equal(o.lineItems.elements.length, 2);
assert.deepEqual(o.lineItems.elements[0], { name: "Thirst Trap · Medium 24oz, Dr Pepper, Raspberry Puree", price: 528, note: "MODS: Medium 24oz | Dr Pepper | Raspberry Puree" });
assert.deepEqual(splitLine(o.lineItems.elements[0]).mods, soda.mods); assert.deepEqual(ticketGate(o, ""), { show: true, badge: null });
const q = await (await worker.fetch(new Request("https://station.test/queue", { headers: { "x-key": "s-123456" } }), e, {})).json();
assert.deepEqual([q.waiting.length, q.waiting[0].ticket, q.waiting[0].customer, q.waiting[0].source, q.waiting[0].paid], [1, "101", "Nick", "Kiosk", false], "on the make station, unpaid");
// the same send again returns the same order; a new one gets the next number
const same = newKey(); const a = await send(e, { orderKey: same }), b = await send(e, { orderKey: same }); assert.equal(a.seq, 102); assert.equal(b.orderId, a.orderId); assert.equal(orders.size, 2);
await e.STATE.put("lgo:order-key-in-flight", JSON.stringify({ at: 1 })); assert.equal((await send(e, { orderKey: "order-key-in-flight" })).error, "in-progress"); assert.equal(orders.size, 2);
// Clover fails halfway: no half order is left behind, and the same key may try again
failLine = 2; const again = newKey(), two = { orderKey: again, lines: [{ ...soda, qty: 2 }] }; r = await send(e, two); assert.deepEqual([r.s, r.error, orders.size], [502, "order-failed", 2]);
failLine = 0; assert.equal((await send(e, two)).s, 200); assert.equal(orders.size, 3);
refuseNote = true; r = await send(e); assert.equal(r.s, 200); assert.match(orders.get(r.orderId).lineItems.elements[0].name, /Raspberry Puree/); refuseNote = false;
// names: the kiosk's filter
r = await send(e, { name: "f.u.c.k" }); assert.equal(r.s, 200); assert.ok(!/f.?u.?c.?k/i.test(orders.get(r.orderId).note)); assert.match(r.name, /^[A-Z][a-z]+ [A-Z][a-z]+$/, "a beach name instead");
assert.equal(cleanCustomerName("Captain Riptide"), "Captain Riptide"); assert.equal(cleanCustomerName("Nick Roper"), "Nick");
// hourly limit; key check creates nothing
e = env({ LG_WINDOW_PER_HOUR: "1" }); assert.equal((await send(e)).s, 200); assert.equal((await send(e)).error, "rate-limited");
const before = orders.size; assert.equal((await send(env(), {}, { method: "GET" })).canCreate, true); readOnly = true; assert.equal((await send(env(), {}, { method: "GET" })).canCreate, false);
assert.equal((await send(env())).error, "order-failed", "a read-only Clover key fails cleanly"); assert.equal(orders.size, before);
console.log("lg window orders: " + checks + " requests ok");
