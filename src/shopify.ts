/**
 * Shopify OAuth, HMAC verification, and Carrier Service registration helpers.
 *
 * Docs:
 *   https://shopify.dev/docs/apps/auth/oauth
 *   https://shopify.dev/docs/api/admin-rest/2024-10/resources/carrierservice
 */
import type { Env } from "./types";
import { getShop, putShop } from "./store";

const SHOPIFY_API_VERSION = "2024-10";

/* ---------------- shop validation ---------------- */

const SHOP_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

export function isValidShop(shop: string | null | undefined): shop is string {
	return !!shop && SHOP_RE.test(shop);
}

/* ---------------- HMAC ---------------- */

async function hmacHex(secret: string, message: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(message),
	);
	return Array.from(new Uint8Array(sig))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

async function hmacBase64(secret: string, bodyBytes: ArrayBuffer): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, bodyBytes);
	// base64 encode
	let bin = "";
	const bytes = new Uint8Array(sig);
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin);
}

function timingSafeEq(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let out = 0;
	for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return out === 0;
}

/**
 * Verify the HMAC on an OAuth install/callback query string.
 * Builds the canonical message by sorting remaining query params.
 */
export async function verifyOAuthHmac(
	params: URLSearchParams,
	secret: string,
): Promise<boolean> {
	const provided = params.get("hmac");
	if (!provided) return false;
	const entries: [string, string][] = [];
	params.forEach((v, k) => {
		if (k !== "hmac" && k !== "signature") entries.push([k, v]);
	});
	entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const message = entries
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&")
		// Shopify joins with & and does NOT URL-encode the = signs themselves;
		// our approach above is equivalent because '=' isn't in the param pairs.
		.replace(/%2F/g, "/");
	const computed = await hmacHex(secret, message);
	return timingSafeEq(computed, provided);
}

/**
 * Verify HMAC on a Shopify webhook / Carrier Service POST.
 * Header: `X-Shopify-Hmac-SHA256`, base64-encoded HMAC of the raw body.
 */
export async function verifyWebhookHmac(
	request: Request,
	secret: string,
): Promise<{ ok: boolean; body: ArrayBuffer }> {
	const body = await request.arrayBuffer();
	const provided = request.headers.get("X-Shopify-Hmac-SHA256") ?? "";
	if (!provided) return { ok: false, body };
	const computed = await hmacBase64(secret, body);
	return { ok: timingSafeEq(computed, provided), body };
}

/* ---------------- OAuth ---------------- */

export function buildInstallRedirect(
	env: Env,
	shop: string,
	state: string,
): string {
	const params = new URLSearchParams({
		client_id: env.SHOPIFY_API_KEY,
		scope: env.SHOPIFY_SCOPES,
		redirect_uri: `${env.APP_URL}/api/shopify/callback`,
		state,
		"grant_options[]": "",
	});
	return `https://${shop}/admin/oauth/authorize?${params.toString()}`;
}

export async function exchangeCodeForToken(
	env: Env,
	shop: string,
	code: string,
): Promise<{ access_token: string; scope: string }> {
	const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_id: env.SHOPIFY_API_KEY,
			client_secret: env.SHOPIFY_API_SECRET,
			code,
		}),
	});
	if (!res.ok) {
		throw new Error(`token exchange failed: ${res.status} ${await res.text()}`);
	}
	return res.json();
}

/* ---------------- Carrier Service registration ---------------- */

export async function ensureCarrierService(
	env: Env,
	shop: string,
	accessToken: string,
): Promise<void> {
	const callbackUrl = `${env.APP_URL}/api/shopify/rates`;
	const base = `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/carrier_services`;

	const listRes = await shopifyFetch(
		`${base}.json`,
		accessToken,
	);
	if (listRes.ok) {
		const data = (await listRes.json()) as {
			carrier_services: Array<{ id: number; callback_url: string; name: string }>;
		};
		const existing = data.carrier_services.find(
			(c) => c.callback_url === callbackUrl || c.name === "Shipping Rules",
		);
		if (existing) {
			await shopifyFetch(`${base}/${existing.id}.json`, accessToken, {
				method: "PUT",
				body: JSON.stringify({
					carrier_service: {
						id: existing.id,
						name: "Shipping Rules",
						callback_url: callbackUrl,
						service_discovery: true,
						active: true,
					},
				}),
			});
			return;
		}
	}

	await shopifyFetch(`${base}.json`, accessToken, {
		method: "POST",
		body: JSON.stringify({
			carrier_service: {
				name: "Shipping Rules",
				callback_url: callbackUrl,
				service_discovery: true,
				active: true,
			},
		}),
	});
}

async function shopifyFetch(
	url: string,
	accessToken: string,
	init: RequestInit = {},
): Promise<Response> {
	return fetch(url, {
		...init,
		headers: {
			"X-Shopify-Access-Token": accessToken,
			"content-type": "application/json",
			...(init.headers ?? {}),
		},
	});
}

/* ---------------- installation flow ---------------- */

export async function completeInstall(
	env: Env,
	shop: string,
	code: string,
): Promise<void> {
	const { access_token, scope } = await exchangeCodeForToken(env, shop, code);
	await putShop(env, shop, {
		access_token,
		scope,
		installed_at: new Date().toISOString(),
	});
	await ensureCarrierService(env, shop, access_token);
}

export async function getAccessToken(
	env: Env,
	shop: string,
): Promise<string | null> {
	const rec = await getShop(env, shop);
	return rec?.access_token ?? null;
}

/* ---------------- product enrichment ---------------- */

/**
 * Fetch tags for each product_id in the cart via the Admin REST API.
 * Returns a map of product_id → tags[].
 */
export async function fetchProductTags(
	shop: string,
	accessToken: string,
	productIds: number[],
): Promise<Map<number, string[]>> {
	const out = new Map<number, string[]>();
	if (productIds.length === 0) return out;
	const ids = [...new Set(productIds)].join(",");
	const url = `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products.json?ids=${encodeURIComponent(
		ids,
	)}&fields=id,tags`;
	const res = await shopifyFetch(url, accessToken);
	if (!res.ok) return out;
	const data = (await res.json()) as {
		products: Array<{ id: number; tags: string }>;
	};
	for (const p of data.products) {
		const tags = (p.tags ?? "")
			.split(",")
			.map((t) => t.trim())
			.filter(Boolean);
		out.set(p.id, tags);
	}
	return out;
}
