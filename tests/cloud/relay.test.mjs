// node tests/cloud/relay.test.mjs — the station Worker's use of the Salty Dog Tags relay (cloud/src/relay.js):
// owner alerts only; "Pay on my phone" checkouts must never use it, with a fake KV and a stubbed fetch (no network).
import assert from "node:assert/strict";
import { handleQr } from "../../cloud/src/qr.js";
import { handleOrderAhead, oaMemo } from "../../cloud/src/order-ahead.js";
import { notify, notifyConfigured, notifyChannels } from "../../cloud/src/notify.js";

const KEY = "f".repeat(64);
const logs = [];
for (const lvl of ["log", "warn", "error"]) console[lvl] = (...a) => logs.push(a.map(String).join(" "));

function makeKV() {
  const m = new Map();
  return { _m: m,
    async get(k, type) { const v = m.has(k) ? m.get(k) : null; return v != null && type === "json" ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); } };
}
let sent = [], trailerOpen = true, soldOpts = [];
let relayReply = () => new Response(JSON.stringify({ href: "https://www.clover.com/checkout/s1", checkoutSessionId: "s1",
  createdTime: Date.now(), expirationTime: Date.now() + 15 * 60000 }), { status: 200 });
let cloverReply = () => new Response(JSON.stringify({ href: "https://www.clover.com/checkout/d1", checkoutSessionId: "d1", expirationTime: Date.now() + 15 * 60000 }));
let otherReply = () => new Response("{}");
globalThis.fetch = async (url, init = {}) => {
  url = String(url); sent.push({ url, init });
  if (url.includes("/api/relay")) return relayReply(url, init);
  if (url.includes("/invoicingcheckoutservice/")) return cloverReply(url, init);
  if (url.includes("/tax_rates")) return new Response(JSON.stringify({ elements: [{ id: "T1", name: "Sales Tax", rate: 745000, isDefault: true }] }));
  if (url.includes("/where")) return new Response(JSON.stringify({ open: trailerOpen, label: "Lehi Main St" }));
  if (url.includes("kiosk-control.json")) return new Response(JSON.stringify({ soldOut: [], soldOutOptions: soldOpts, specials: [] }));
  return otherReply(url, init);
};

const baseEnv = (x = {}) => ({ STATE: makeKV(), CLOVER_MERCHANT_ID: "MQKMTFBRXFP21", CLOVER_BASE_URL: "https://api.clover.com", CLOVER_API_TOKEN: "rest-token", TIPS: "0", QR_RATE_PER_HOUR: "1000", ...x });
const responses = [];
let ipn = 0;
async function qr(env, method, body, headers = {}) {
  const req = new Request("https://station.thirstybeaches.com/api/qr", { method, headers: { "content-type": "application/json", "cf-connecting-ip": "10.0.0." + (++ipn), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const r = await handleQr(req, env, new URL(req.url));
  const text = await r.text(); responses.push(text);
  return { status: r.status, json: JSON.parse(text) };
}
const line = (x = {}) => ({ name: "Sandy Bottom", unit: 6.5, qty: 1, mods: [], catKey: "floats", ...x });
const cart = (x = {}) => ({ lines: [line()], name: "Nick", ...x });
/* the kiosk's own decision (drink-kiosk.html startQr): anything but a good 200 -> "Pay at the window" */
const kioskFallsBack = r => !(r.status === 200 && r.json && r.json.ref && r.json.payUrl && r.json.total > 0);

/* --- checkouts never go through the relay: it is off there until Salty Dog Tags takes cards, and it drops the sales tax --- */
let env = baseEnv(), r, p;
sent = [];
for (const x of [{}, { RELAY_KEY: KEY }]) {
  env = baseEnv({ ORDER_AHEAD: "true", LG_ORDERS: "true", ...x });
  assert.deepEqual((await qr(env, "GET")).json, { error: "qr-off", why: "no-checkout-key" });
  assert.equal((await qr(env, "POST", cart())).json.error, "qr-off");
}
assert.equal(sent.length, 0);
/* --- our own CLOVER_ECOMM_TOKEN: straight to Clover, with tax --- */
const envOwn = baseEnv({ RELAY_KEY: KEY, CLOVER_ECOMM_TOKEN: "own-ecomm-token" });
r = await qr(envOwn, "POST", cart());
assert.equal(r.status, 200, JSON.stringify(r.json));
assert.equal(sent.filter(s => s.url.includes("/api/relay")).length, 0);
const dc = sent.find(s => s.url.includes("/invoicingcheckoutservice/"));
assert.equal(dc.url, "https://api.clover.com/invoicingcheckoutservice/v1/checkouts");
assert.equal(dc.init.headers.authorization, "Bearer own-ecomm-token");
const oa = async (e) => { oaMemo.where = null; oaMemo.whereAt = 0; const req = new Request("https://station.thirstybeaches.com/api/order-ahead");
  const res = await handleOrderAhead(req, e, new URL(req.url)); return res.json(); };
sent = [];
r = await qr({ ...envOwn, ORDER_AHEAD: "true" }, "POST", cart({ source: "online" }), { origin: "https://station.thirstybeaches.com" });
assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.checkoutUrl, "https://www.clover.com/checkout/d1");
assert.equal(JSON.parse(sent.find(s => s.url.includes("/invoicingcheckoutservice/")).init.body).shoppingCart.lineItems[0].note, `KQ-${r.json.ref} · Online · Nick`);

/* --- the LG StanbyME screen (source:"lg"): off by default, only while open, sold-outs refused, no Origin header needed --- */
{
  const fresh = () => { oaMemo.where = null; oaMemo.whereAt = 0; oaMemo.control = null; oaMemo.controlAt = 0; sent = []; };
  const checkouts = () => sent.filter(s => s.url.includes("/invoicingcheckoutservice/")).length;
  const off = baseEnv({ CLOVER_ECOMM_TOKEN: "own-ecomm-token" }), on = baseEnv({ CLOVER_ECOMM_TOKEN: "own-ecomm-token", LG_ORDERS: "true" });
  const lgCart = x => cart({ source: "lg", ...x });
  fresh(); r = await qr(off, "POST", lgCart()); assert.deepEqual([r.status, r.json.error, checkouts()], [503, "lg-off", 0]);
  assert.deepEqual((await oa(off)).lg, { enabled: false, window: false, open: false });
  assert.deepEqual((await oa(on)).lg, { enabled: true, window: false, open: true }); assert.equal((await oa(on)).enabled, false, "order ahead has its own switch");
  fresh(); r = await qr(on, "POST", lgCart()); assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(checkouts(), 1);
  assert.equal(JSON.parse(sent.find(s => s.url.includes("/invoicingcheckoutservice/")).init.body).shoppingCart.lineItems[0].note, `KQ-${r.json.ref} · Nick`);
  fresh(); r = await qr(on, "POST", lgCart({ name: " " })); assert.deepEqual([r.status, r.json.error, checkouts()], [400, "name-required", 0]);
  fresh(); r = await qr(on, "POST", lgCart({ lines: [line({ unit: 0.5 })] })); assert.deepEqual([r.json.error, checkouts()], ["price-mismatch", 0]);
  trailerOpen = false; fresh(); r = await qr(on, "POST", lgCart()); assert.deepEqual([r.status, r.json.error, checkouts()], [409, "closed", 0]);
  assert.deepEqual((await oa(on)).lg, { enabled: true, window: false, open: false });
  fresh(); assert.equal((await qr(on, "POST", cart())).status, 200, "the trailer kiosk is not affected"); trailerOpen = true;
  const soda = line({ name: "Thirst Trap", unit: 5.28, catKey: "dirtysodas", mods: ["Medium 24oz", "Dr Pepper", "Raspberry Puree"] });
  fresh(); r = await qr(on, "POST", lgCart({ lines: [soda] })); assert.equal(r.status, 200, JSON.stringify(r.json));
  soldOpts = ["puree:Raspberry"]; fresh(); r = await qr(on, "POST", lgCart({ lines: [soda] }));
  assert.deepEqual([r.status, r.json.error, r.json.item, checkouts()], [409, "sold-out", "Raspberry Puree", 0]); soldOpts = []; fresh();
}

/* --- owner alerts --- */
let relayNote = () => new Response('{"ok":true,"sent":1}');
relayReply = (u, i) => relayNote(u, i);
const msg = { title: "Down: saltydogtags.com", body: "🔴 Salty Dog Tags is DOWN: HTTP 503", priority: "high", tags: ["rotating_light"], click: "https://saltydogtags.com/" };
// nothing configured
assert.equal(notifyConfigured(baseEnv()), false);
assert.deepEqual(await notify(baseEnv(), msg), ["no channel configured"]);
// relay only
env = baseEnv({ RELAY_KEY: KEY });
assert.equal(notifyConfigured(env), true); assert.deepEqual(notifyChannels(env), ["relay"]);
sent = [];
assert.deepEqual(await notify(env, msg), []);
assert.equal(sent.length, 1); assert.equal(sent[0].url, "https://saltydogtags.com/api/relay");
assert.equal(sent[0].init.headers.authorization, "Bearer " + KEY);
assert.deepEqual(JSON.parse(sent[0].init.body), { kind: "notify", source: "tb-station", title: "Down: saltydogtags.com", message: msg.body, priority: "high", url: "https://saltydogtags.com/" });
// long text is cut to the relay's limits; non-https links dropped; unknown priority -> normal
sent = [];
await notify(env, { title: "T".repeat(300), body: "B".repeat(5000), click: "http://x.com", priority: "urgent" });
p = JSON.parse(sent[0].init.body);
assert.equal(p.title.length, 120); assert.equal(p.message.length, 1000); assert.ok(!("url" in p)); assert.equal(p.priority, "normal");
// relay failure -> one error for one channel, so the monitor / daily report retry next run
for (const fn of [() => new Response('{"error":"notify-failed"}', { status: 502 }), () => { throw new TypeError("down"); }, () => new Response("Not found", { status: 404 }),
                  () => new Response('{"error":"rate-limited"}', { status: 429 }), () => new Response("{}", { status: 200 })]) {
  relayNote = fn;
  const errs = await notify(env, msg);
  assert.equal(errs.length, 1); assert.ok(errs.length >= notifyChannels(env).length, "counted as nothing got through");
  assert.match(errs[0], /^relay /);
}
relayNote = () => new Response('{"ok":true,"sent":1}');
// own channels win: any one of them set -> relay never used
for (const own of [{ NTFY_TOPIC: "my-topic" }, { PUSHOVER_TOKEN: "pt", PUSHOVER_USER: "pu" }, { TWILIO_SID: "AC", TWILIO_TOKEN: "tt", TWILIO_FROM: "+1", NOTIFY_TO: "+2" }]) {
  const e = baseEnv({ RELAY_KEY: KEY, ...own });
  sent = [];
  assert.deepEqual(await notify(e, msg), []);
  assert.equal(sent.filter(s => s.url.includes("/api/relay")).length, 0, JSON.stringify(own));
  assert.ok(sent.length >= 1);
  assert.ok(!notifyChannels(e).includes("relay"));
}
// a half-set own channel (Pushover token without user) doesn't count, so the relay is still used
env = baseEnv({ RELAY_KEY: KEY, PUSHOVER_TOKEN: "pt" }); sent = [];
await notify(env, msg);
assert.equal(sent.filter(s => s.url.includes("/api/relay")).length, 1);

/* --- the key never shows up in a response or a log line --- */
for (const t of responses) assert.ok(!t.includes(KEY), "key in a response");
for (const l of logs) { assert.ok(!l.includes(KEY), "key in a log: " + l); assert.ok(!l.includes("own-ecomm-token"), "token in a log"); }
process.stdout.write(`station relay tests ok (${responses.length} requests, ${logs.length} log lines)\n`);
