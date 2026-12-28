/* Can "Pay on my phone" really take a payment right now? One answer for every screen (kiosk, order ahead, LG), so none of them
   shows a pay button that cannot charge. -> {ok:true, rates} | {ok:false, why} */
import { checkoutConfigured } from "./relay.js";
import { salesTax } from "./tax.js";

export async function keyRefused(env) { return !!(await env.STATE.get("qrbad").catch(() => null)); }
export async function noteKeyRefused(env) { await env.STATE.put("qrbad", "1", { expirationTtl: 600 }); }   // tried again after 10 minutes

export async function phonePay(env) {
  if (env.QR_ENABLED === "0") return { ok: false, why: "switched-off" };
  if (!checkoutConfigured(env)) return { ok: false, why: "no-checkout-key" };
  const tax = await salesTax(env);
  if (!tax.ok) return { ok: false, why: tax.error };
  if (await keyRefused(env)) return { ok: false, why: "checkout-key-refused" };
  return { ok: true, rates: tax.rates };
}
