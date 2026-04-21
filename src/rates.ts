/**
 * Rate callback handler for the Shopify Carrier Service.
 *
 * Shopify POSTs `{ rate: { origin, destination, items, currency } }` to this
 * endpoint during checkout. We evaluate configured rules and return matching
 * shipping rates as `{ rates: [...] }`.
 */
import { evaluate } from "./evaluator";
import { fetchProductTags, getAccessToken } from "./shopify";
import { getRules } from "./store";
import type {
	Env,
	EvalContext,
	EvalItem,
	Rule,
	ShopifyRateRequest,
	ShopifyRateResponse,
	ShopifyRateResponseItem,
} from "./types";

export async function handleRates(
	shop: string,
	env: Env,
	body: ArrayBuffer,
): Promise<Response> {
	let payload: ShopifyRateRequest;
	try {
		payload = JSON.parse(new TextDecoder().decode(body));
	} catch {
		return json({ rates: [] });
	}

	const rules = (await getRules(env, shop)).filter((r) => r.enabled);
	if (rules.length === 0) return json({ rates: [] });

	const ctx = await buildContext(shop, env, payload);
	const ordered = [...rules].sort(
		(a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
	);

	const rates: ShopifyRateResponseItem[] = [];
	let blocked = false;
	for (const rule of ordered) {
		if (!evaluate(rule.condition, ctx)) continue;
		if (rule.action.type === "block") {
			blocked = true;
			continue;
		}
		rates.push(toRate(rule, ctx.currency));
	}

	// If a blocking rule matched and nothing else added a rate, return empty.
	if (blocked && rates.length === 0) return json({ rates: [] });
	return json({ rates });
}

async function buildContext(
	shop: string,
	env: Env,
	payload: ShopifyRateRequest,
): Promise<EvalContext> {
	const items: EvalItem[] = payload.rate.items.map((it) => ({
		name: it.name,
		price_cents: Number(it.price) || 0,
		quantity: Number(it.quantity) || 1,
		vendor: it.vendor ?? "",
		tags: [],
		product_id: it.product_id,
	}));

	// Enrich with tags from the Admin API (Shopify doesn't include tags in the rate payload).
	const productIds = items
		.map((i) => i.product_id)
		.filter((v): v is number => typeof v === "number");
	if (productIds.length > 0) {
		const token = await getAccessToken(env, shop);
		if (token) {
			try {
				const tagMap = await fetchProductTags(shop, token, productIds);
				for (const item of items) {
					if (item.product_id && tagMap.has(item.product_id)) {
						item.tags = tagMap.get(item.product_id) ?? [];
					}
				}
			} catch {
				// Best-effort; fall through with empty tags.
			}
		}
	}

	const cart_total_cents = items.reduce(
		(sum, it) => sum + it.price_cents * it.quantity,
		0,
	);
	return {
		items,
		destination: payload.rate.destination ?? {},
		currency: payload.rate.currency,
		cart_total_cents,
	};
}

function toRate(rule: Rule, defaultCurrency: string): ShopifyRateResponseItem {
	const a = rule.action;
	const out: ShopifyRateResponseItem = {
		service_name: a.service_name || rule.name,
		service_code: a.service_code || rule.id,
		description: a.description || rule.name,
		currency: a.currency || defaultCurrency,
		total_price: a.price_cents ?? 0,
	};
	if (a.min_delivery_days != null) {
		out.min_delivery_date = addBusinessDays(new Date(), a.min_delivery_days)
			.toISOString()
			.slice(0, 10);
	}
	if (a.max_delivery_days != null) {
		out.max_delivery_date = addBusinessDays(new Date(), a.max_delivery_days)
			.toISOString()
			.slice(0, 10);
	}
	return out;
}

function addBusinessDays(start: Date, days: number): Date {
	const d = new Date(start);
	let remaining = days;
	while (remaining > 0) {
		d.setUTCDate(d.getUTCDate() + 1);
		const dow = d.getUTCDay();
		if (dow !== 0 && dow !== 6) remaining--;
	}
	return d;
}

function json(body: ShopifyRateResponse, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}
