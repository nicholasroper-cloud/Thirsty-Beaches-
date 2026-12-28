/* The make station marks things out by plain name ("coconut cream"). The kiosk, order-ahead and LG menus grey things out by drink id
   ("thirst-trap") and option ("cream:Coconut Cream"). This turns one into the other. An ingredient takes out its add-on buttons AND every
   drink whose recipe uses it. tests/cloud/stock-map.test.mjs checks that every name on the make station's list is covered here. */
import { STOCK_RECIPES } from "./stock-recipes.js";

const O = (opts, recipe, items) => ({ opts: opts || [], recipe: recipe || [], items: items || [] });
export const INGREDIENTS = {
  "dr pepper": O(["base:Dr Pepper"], ["dr pepper", "dr pepper blackberry"]), "diet dr pepper": O(["base:Diet Dr Pepper"], ["diet dr pepper"]),
  "diet coke": O(["base:Diet Coke"], ["diet coke"]), "coca-cola": O(["base:Coca-Cola"], ["coke", "coca-cola"]), "sprite": O(["base:Sprite"], ["sprite"]),
  "mountain dew": O(["base:Mountain Dew"], ["mountain dew"]), "root beer": O(["base:Root Beer", "base:Root beer"], ["root beer"], ["lil-root-beer-float"]),
  "cream soda": O(["base:Cream Soda", "base:Cream soda"], ["cream soda"]),
  "energy base": O([], ["swig energy", "sugar free swig energy", "blended swig energy"]),
  "lemonade": O(["base:Classic Lemonade", "base:Arnold Palmer (½ tea)"], ["lemonade", "blended lemonade"]),
  "pineapple soft serve": O(["cap:Pineapple soft serve", "cap:Twist (both)", "flavor:Pineapple soft serve", "flavor:Twist (Pineapple + Vanilla)"], [], ["pineapple-express", "swirl-power"]),
  // not "flavor:Vanilla": that id is also the vanilla syrup in sodas and coffee
  "vanilla soft serve": O(["cap:Vanilla", "cap:Twist (both)", "flavor:Twist (Pineapple + Vanilla)"], [], ["vanilla-vibes", "swirl-power"]),
  "coconut cream": O(["cream:Coconut Cream"], ["coconut cream"]), "half & half": O([], ["half & half"]),
  "sweet cream": O(["cream:Vanilla Sweet Cream"], ["sweet cream"]), "vanilla cream": O(["cream:Vanilla Sweet Cream"], ["vanilla cream"]),
  "whipped cream": O(["topper:Whipped cream"], ["whipped cream", "whipped cream garnish"]),
  "cold foam": O(["topper:Sweet cream cold foam", "topper:Vanilla cold foam", "topper:Salted caramel cold foam"], [], ["cloud-nine", "salted-caramel-cloud"]),
  "popping pearls": O(["boost:Popping boba", "extra:Popping boba", "top:Popping boba"], ["popping pearls", "passion fruit popping pearls"]),
  "freeze-dried candy": O(["boost:Freeze-dried candy", "topper:Freeze-dried candy", "top:Freeze-dried candy"], []),
  "coconut": O(["flavor:Coconut"], ["coconut"]), "peach": O(["flavor:Peach"], ["peach"]), "blue raspberry": O(["flavor:Blue Raspberry"], ["blue raspberry"]),
  "raspberry": O(["flavor:Raspberry"], ["raspberry"]), "strawberry puree": O(["puree:Strawberry"], ["strawberry puree"]), "strawberry": O([], ["strawberry"]),
  "mango puree": O(["puree:Mango"], ["mango puree"]), "mango": O([], ["mango"]), "pineapple": O(["puree:Pineapple"], ["pineapple"]), "vanilla": O(["flavor:Vanilla"], ["vanilla"]),
  "passion fruit": O([], ["passion fruit"]), "fresh lime": O(["extra:Fresh lime", "flavor:Lime"], ["fresh lime"]), "butterscotch": O([], ["butterscotch"]),
  "toasted marshmallow": O([], ["toasted marshmallow"]), "watermelon": O([], ["watermelon"]), "blackberry": O([], ["blackberry", "dr pepper blackberry"]),
  "caramel": O(["flavor:Caramel"], ["caramel", "caramel drizzle"]), "chamoy": O(["boost:Chamoy drizzle"], ["chamoy drizzle"]),
  "tajin": O(["boost:Tajín rim", "top:Tajín"], ["tajin rim"]),
};
INGREDIENTS["dole whip"] = INGREDIENTS["pineapple soft serve"];              // marked out before the rename

/* the toggle endpoint keeps only a-z 0-9 space ' & - : compare names the same way */
export const stockName = s => String(s || "").trim().toLowerCase().replace(/[^a-z0-9 '&-]/g, "").slice(0, 60);
const byKey = new Map(Object.entries(INGREDIENTS).map(([k, v]) => [stockName(k), v]));

/* one name -> {soldOut:[drink ids], soldOutOptions:["key:Choice"]}; both empty = the menus have nothing to hide for it */
export function mapOne(kind, name, menu) {
  const n = stockName(name), ids = new Set(), opts = new Set();
  const all = Object.values(menu.cats).flatMap(c => c.items);
  if (kind === "ingredient") {
    const m = byKey.get(n);
    if (m) {
      const real = new Set(Object.values(menu.cats).flatMap(c => c.options.flatMap(o => o.choices.map(ch => o.key + ":" + ch.name))));
      for (const o of m.opts) if (real.has(o)) opts.add(o);
      for (const it of all) if (m.items.includes(it.id) || (STOCK_RECIPES[it.name.toLowerCase()] || []).some(i => m.recipe.includes(i))) ids.add(it.id);
    }
  } else for (const it of all) if (stockName(it.name) === n) ids.add(it.id);
  return { soldOut: [...ids], soldOutOptions: [...opts] };
}
export function mapStock(ov, menu) {
  const ids = new Set(), opts = new Set();
  for (const [kind, list] of [["item", (ov && ov.items) || []], ["ingredient", (ov && ov.ingredients) || []]])
    for (const n of list) { const r = mapOne(kind, n, menu); r.soldOut.forEach(x => ids.add(x)); r.soldOutOptions.forEach(x => opts.add(x)); }
  return { soldOut: [...ids].sort(), soldOutOptions: [...opts].sort() };
}
