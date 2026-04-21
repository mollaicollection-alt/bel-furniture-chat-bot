/**
 * Admin API for managing shipping rules. Protected by the ADMIN_TOKEN
 * bearer secret so the admin UI (or scripts) can CRUD rules.
 */
import { deleteRule, getRules, upsertRule } from "./store";
import type { Condition, Env, Rule, ShippingAction } from "./types";

export async function handleRulesApi(
	request: Request,
	env: Env,
	url: URL,
): Promise<Response> {
	if (!authorized(request, env)) return unauthorized();

	const shop = url.searchParams.get("shop") ?? "";
	if (!shop) return badRequest("missing shop");

	const m = url.pathname.match(/^\/api\/rules(?:\/([^/]+))?$/);
	if (!m) return notFound();
	const id = m[1];

	switch (request.method) {
		case "GET": {
			const rules = await getRules(env, shop);
			if (id) {
				const rule = rules.find((r) => r.id === id);
				return rule ? json(rule) : notFound();
			}
			return json(rules);
		}
		case "POST": {
			const body = await readJson(request);
			const rule = normalizeRule(body, id);
			if (!rule) return badRequest("invalid rule");
			const saved = await upsertRule(env, shop, rule);
			return json(saved, 201);
		}
		case "PUT": {
			if (!id) return badRequest("missing id");
			const body = await readJson(request);
			const rule = normalizeRule(body, id);
			if (!rule) return badRequest("invalid rule");
			const saved = await upsertRule(env, shop, rule);
			return json(saved);
		}
		case "DELETE": {
			if (!id) return badRequest("missing id");
			const ok = await deleteRule(env, shop, id);
			return ok ? new Response(null, { status: 204 }) : notFound();
		}
		default:
			return new Response("method not allowed", { status: 405 });
	}
}

function authorized(request: Request, env: Env): boolean {
	const auth = request.headers.get("authorization") ?? "";
	const match = /^Bearer\s+(.+)$/i.exec(auth);
	return !!match && match[1] === env.ADMIN_TOKEN;
}

async function readJson(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		return null;
	}
}

/* ---------------- rule validation ---------------- */

function normalizeRule(input: unknown, idFromUrl?: string): Rule | null {
	if (!input || typeof input !== "object") return null;
	const r = input as Partial<Rule>;
	const condition = validateCondition(r.condition);
	const action = validateAction(r.action);
	if (!condition || !action) return null;
	const id = idFromUrl || (typeof r.id === "string" && r.id) || crypto.randomUUID();
	return {
		id,
		name: typeof r.name === "string" && r.name.trim() ? r.name : "Untitled Rule",
		enabled: r.enabled !== false,
		priority: Number.isFinite(r.priority as number) ? (r.priority as number) : 100,
		condition,
		action,
		created_at: typeof r.created_at === "string" ? r.created_at : new Date().toISOString(),
		updated_at: new Date().toISOString(),
	};
}

const STRING_OPS = new Set([
	"equals",
	"not_equals",
	"contains",
	"not_contains",
	"starts_with",
	"ends_with",
	"in",
	"not_in",
	"matches",
]);

const NUMBER_OPS = new Set([
	"equals",
	"not_equals",
	"greater_than",
	"greater_or_equal",
	"less_than",
	"less_or_equal",
]);

const SCOPES = new Set(["any_item", "all_items", "cart_total"]);

function validateCondition(c: unknown): Condition | null {
	if (!c || typeof c !== "object") return null;
	const o = c as Record<string, unknown>;
	switch (o.type) {
		case "group": {
			if (o.logic !== "AND" && o.logic !== "OR") return null;
			if (!Array.isArray(o.children)) return null;
			const children: Condition[] = [];
			for (const raw of o.children) {
				const child = validateCondition(raw);
				if (!child) return null;
				children.push(child);
			}
			return { type: "group", logic: o.logic, children };
		}
		case "product_price": {
			if (!SCOPES.has(String(o.scope))) return null;
			if (!NUMBER_OPS.has(String(o.operator))) return null;
			const value = Number(o.value);
			if (!Number.isFinite(value)) return null;
			return {
				type: "product_price",
				scope: o.scope as "any_item" | "all_items" | "cart_total",
				operator: o.operator as never,
				value,
			};
		}
		case "product_tag":
		case "product_vendor": {
			if (o.scope !== "any_item" && o.scope !== "all_items") return null;
			if (!STRING_OPS.has(String(o.operator))) return null;
			return {
				type: o.type,
				scope: o.scope,
				operator: o.operator as never,
				value: normalizeStringValue(o.value),
			} as Condition;
		}
		case "zip_code": {
			if (!STRING_OPS.has(String(o.operator))) return null;
			return {
				type: "zip_code",
				operator: o.operator as never,
				value: normalizeStringValue(o.value),
			};
		}
	}
	return null;
}

function normalizeStringValue(v: unknown): string | string[] {
	if (Array.isArray(v)) return v.map(String);
	return String(v ?? "");
}

function validateAction(a: unknown): ShippingAction | null {
	if (!a || typeof a !== "object") return null;
	const o = a as Partial<ShippingAction>;
	if (o.type !== "add_rate" && o.type !== "block") return null;
	if (o.type === "add_rate" && !Number.isFinite(o.price_cents as number)) {
		return null;
	}
	return {
		type: o.type,
		service_name: o.service_name,
		service_code: o.service_code,
		description: o.description,
		price_cents: o.price_cents,
		currency: o.currency,
		min_delivery_days: o.min_delivery_days,
		max_delivery_days: o.max_delivery_days,
	};
}

/* ---------------- responses ---------------- */

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}
function badRequest(msg: string) {
	return json({ error: msg }, 400);
}
function unauthorized() {
	return json({ error: "unauthorized" }, 401);
}
function notFound() {
	return json({ error: "not found" }, 404);
}
