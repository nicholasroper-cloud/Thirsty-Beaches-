// node tests/cloud/stock-map.test.mjs — "86" on the make station -> what the kiosk, order-ahead and LG menus hide.
import assert from "node:assert/strict"; import fs from "node:fs"; import { createRequire } from "node:module";
import { mapOne, mapStock, INGREDIENTS, stockName } from "../../cloud/src/stock-map.js";
import { KIOSK_MENU as M } from "../../cloud/src/kiosk-menu.js";
import { controlData, soldOutProblem, oaMemo } from "../../cloud/src/order-ahead.js";
import { toggleStationStock } from "../../cloud/src/kitchen-sync.js";
const lib = createRequire(import.meta.url)("../../kiosk-lib.js"); let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const html = fs.readFileSync(new URL("../../make-station.html", import.meta.url), "utf8");
const groups = new Function("return " + /const STOCK_GROUPS=(\[[\s\S]*?\n\]);/.exec(html)[1])();
const known = new Set(Object.keys(INGREDIENTS).map(stockName)), noButton = new Set(["Pebble Ice", "Maraschino Cherry"]);
for (const g of groups) for (const name of g.items) ok(known.has(stockName(name)) || noButton.has(name), "make station ingredient not covered: " + name);
const real = new Set(Object.values(M.cats).flatMap(c => c.options.flatMap(o => o.choices.map(x => o.key + ":" + x.name)))), ids = new Set(Object.values(M.cats).flatMap(c => c.items.map(i => i.id)));
for (const [k, v] of Object.entries(INGREDIENTS)) { for (const o of v.opts) ok(real.has(o), k + ": no such option " + o); for (const i of v.items) ok(ids.has(i), k + ": no such drink " + i); }
const coco = mapOne("ingredient", "Coconut Cream", M), syrup = mapOne("ingredient", "Coconut", M);
eq(coco.soldOutOptions, ["cream:Coconut Cream"]); ok(coco.soldOut.length > 3 && !coco.soldOut.includes("thirst-trap"), "coconut cream is not coconut syrup");
ok(syrup.soldOut.includes("thirst-trap") && syrup.soldOutOptions.includes("flavor:Coconut"));
eq(mapOne("item", "Thirst Trap", M).soldOut, ["thirst-trap"]); eq(mapOne("item", "Espresso Yourself", M).soldOut, ["espresso-yourself"]);
for (const c of Object.values(M.cats)) for (const i of c.items) ok(mapOne("item", stockName(i.name), M).soldOut.includes(i.id), "every drink can be marked out: " + i.name);
eq(mapOne("ingredient", "Pebble Ice", M), { soldOut: [], soldOutOptions: [] });
const kv = new Map(), STATE = { async get(k, t) { const v = kv.has(k) ? kv.get(k) : null; return v && t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); } };
globalThis.fetch = async u => new Response(JSON.stringify(String(u).includes("kiosk-control") ? { soldOut: ["beach-ball"], soldOutOptions: ["topper:Whipped cream"], specials: [] } : {}));
const env = { STATE }; oaMemo.control = null;
let r = await toggleStationStock(env, { kind: "ingredient", name: "Coconut", out: true }); ok(r.body.applied.drinks > 3 && r.body.applied.options === 1);
r = await toggleStationStock(env, { kind: "ingredient", name: "Pebble Ice", out: true }); eq(r.body.applied, { drinks: 0, options: 0 });
const cart = [{ name: "Thirst Trap", catKey: "dirtysodas", mods: ["Medium 24oz", "Dr Pepper"], qty: 1, price: 429 }];
for (let i = 0; i < 4; i++) { const c = await controlData(env); ok(c.soldOut.includes("thirst-trap") && c.soldOut.includes("beach-ball") && !c.station.soldOut.includes("beach-ball"), "every request sees it, not just the first (" + i + ")"); eq(soldOutProblem(cart, c, M), { line: 0, what: "Thirst Trap" }); }
await toggleStationStock(env, { kind: "ingredient", name: "Coconut", out: false }); eq(soldOutProblem(cart, await controlData(env), M), null, "back in stock at once");
await toggleStationStock(env, { kind: "ingredient", name: "Pineapple Soft Serve", out: true });
eq(soldOutProblem([{ ...cart[0], mods: ["Float: Pineapple soft serve"] }], await controlData(env), M), { line: 0, what: "Pineapple soft serve" });
eq(soldOutProblem([{ ...cart[0], mods: ["Float: Vanilla"] }], await controlData(env), M), null);
{ // the tile on the make station and the server spell every name the same way, so everything marked out can be brought back
  const key = new Function("return " + /const stockKey=(n=>.*?);\s+\/\//.exec(html)[1])(); const names = [...Object.values(M.cats).flatMap(c => c.items.map(i => i.name)), ...groups.flatMap(g => g.items)];
  for (const nm of names) eq(key(nm), stockName(nm)); await toggleStationStock(env, { kind: "item", name: "Adios, Beaches", out: true });
  eq(JSON.parse(kv.get("stock86_override")).items, [key("Adios, Beaches")]); await toggleStationStock(env, { kind: "item", name: "Adios, Beaches", out: false }); eq(JSON.parse(kv.get("stock86_override")).items, []); }
{ // a failed read never puts things back on sale or wipes the list
  const bad = { STATE: { ...STATE, async get() { throw new Error("KV down"); } } }; oaMemo.station = null; ok(!("station" in await controlData(bad))); const had = (await controlData(env)).station; eq((await controlData(bad)).station, had);
  const before = kv.get("stock86_override"); eq((await toggleStationStock(bad, { kind: "item", name: "Thirst Trap", out: true })).status, 503); eq(kv.get("stock86_override"), before); }
ok(mapOne("ingredient", "Strawberry", M).soldOut.includes("guava-lava") && !mapOne("ingredient", "Strawberry Puree", M).soldOut.includes("guava-lava"), "strawberry syrup and puree are separate");
const pub = lib.controlPublic({ soldOut: ["a"], soldOutOptions: ["x:y"] }, 0, false, { soldOut: ["a", "b"], soldOutOptions: ["p:q"] }); eq([pub.soldOut, pub.soldOutOptions], [["a", "b"], ["x:y", "p:q"]]);
eq(lib.controlPublic({ soldOut: ["a"] }, 0, false, null).soldOut, ["a"]); eq(mapStock(null, M), { soldOut: [], soldOutOptions: [] });
console.log(`stock map: ${n} checks ok`);
