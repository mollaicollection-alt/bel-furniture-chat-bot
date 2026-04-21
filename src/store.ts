/**
 * KV-backed storage for Shopify access tokens and shipping rules.
 *
 * Key layout:
 *   shop:<shop>              → { access_token, scope }
 *   rules:<shop>             → Rule[]   (serialized)
 */
import type { Env, Rule } from "./types";

export interface ShopRecord {
	access_token: string;
	scope: string;
	installed_at: string;
}

export async function getShop(
	env: Env,
	shop: string,
): Promise<ShopRecord | null> {
	return env.RULES.get<ShopRecord>(`shop:${shop}`, "json");
}

export async function putShop(
	env: Env,
	shop: string,
	record: ShopRecord,
): Promise<void> {
	await env.RULES.put(`shop:${shop}`, JSON.stringify(record));
}

export async function getRules(env: Env, shop: string): Promise<Rule[]> {
	return (await env.RULES.get<Rule[]>(`rules:${shop}`, "json")) ?? [];
}

export async function putRules(
	env: Env,
	shop: string,
	rules: Rule[],
): Promise<void> {
	await env.RULES.put(`rules:${shop}`, JSON.stringify(rules));
}

export async function upsertRule(
	env: Env,
	shop: string,
	rule: Rule,
): Promise<Rule> {
	const rules = await getRules(env, shop);
	const now = new Date().toISOString();
	const idx = rules.findIndex((r) => r.id === rule.id);
	if (idx >= 0) {
		rules[idx] = { ...rule, updated_at: now };
	} else {
		rules.push({ ...rule, created_at: now, updated_at: now });
	}
	await putRules(env, shop, rules);
	return rules[idx >= 0 ? idx : rules.length - 1];
}

export async function deleteRule(
	env: Env,
	shop: string,
	id: string,
): Promise<boolean> {
	const rules = await getRules(env, shop);
	const next = rules.filter((r) => r.id !== id);
	if (next.length === rules.length) return false;
	await putRules(env, shop, next);
	return true;
}
