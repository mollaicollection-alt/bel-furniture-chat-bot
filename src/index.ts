/**
 * Shopify Shipping Rules — main Worker entry.
 *
 * Routes:
 *   GET  /api/shopify/install?shop=...        OAuth install redirect
 *   GET  /api/shopify/callback                OAuth callback
 *   POST /api/shopify/rates                   Carrier Service rate callback
 *
 *   GET  /api/rules?shop=...                  List rules        (admin)
 *   POST /api/rules?shop=...                  Create rule       (admin)
 *   GET  /api/rules/:id?shop=...              Read rule         (admin)
 *   PUT  /api/rules/:id?shop=...              Update rule       (admin)
 *   DEL  /api/rules/:id?shop=...              Delete rule       (admin)
 *
 *   *    /                                    Admin UI (static)
 */
import { handleRates } from "./rates";
import { handleRulesApi } from "./rules_api";
import {
	buildInstallRedirect,
	completeInstall,
	isValidShop,
	verifyOAuthHmac,
	verifyWebhookHmac,
} from "./shopify";
import type { Env } from "./types";

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;

		// Shopify endpoints
		if (path === "/api/shopify/install") return onInstall(request, env, url);
		if (path === "/api/shopify/callback") return onCallback(request, env, url);
		if (path === "/api/shopify/rates") return onRates(request, env, url);

		// Rule management
		if (path.startsWith("/api/rules")) return handleRulesApi(request, env, url);

		// Static admin UI
		if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;

/* ---------------- OAuth install ---------------- */

async function onInstall(_req: Request, env: Env, url: URL): Promise<Response> {
	const shop = url.searchParams.get("shop");
	if (!isValidShop(shop)) return new Response("invalid shop", { status: 400 });
	const state = crypto.randomUUID();
	const redirect = buildInstallRedirect(env, shop, state);
	const headers = new Headers({ Location: redirect });
	// State is returned on the callback; stash it in a short-lived cookie to verify.
	headers.append(
		"Set-Cookie",
		`shopify_oauth_state=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
	);
	return new Response(null, { status: 302, headers });
}

async function onCallback(
	request: Request,
	env: Env,
	url: URL,
): Promise<Response> {
	const params = url.searchParams;
	const shop = params.get("shop");
	const code = params.get("code");
	const state = params.get("state");
	if (!isValidShop(shop) || !code || !state) {
		return new Response("invalid callback", { status: 400 });
	}
	const cookieState = readCookie(request, "shopify_oauth_state");
	if (!cookieState || cookieState !== state) {
		return new Response("state mismatch", { status: 400 });
	}
	const hmacOk = await verifyOAuthHmac(params, env.SHOPIFY_API_SECRET);
	if (!hmacOk) return new Response("hmac mismatch", { status: 400 });

	await completeInstall(env, shop, code);

	// Redirect merchant back to the admin UI with the shop context.
	const dest = `${env.APP_URL}/?shop=${encodeURIComponent(shop)}`;
	return new Response(null, { status: 302, headers: { Location: dest } });
}

/* ---------------- rate callback ---------------- */

async function onRates(
	request: Request,
	env: Env,
	url: URL,
): Promise<Response> {
	if (request.method !== "POST") {
		return new Response("method not allowed", { status: 405 });
	}
	// Shopify identifies the shop via the `X-Shopify-Shop-Domain` header.
	const shop =
		request.headers.get("x-shopify-shop-domain") ??
		url.searchParams.get("shop") ??
		"";
	if (!isValidShop(shop)) {
		return new Response(JSON.stringify({ rates: [] }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}
	const { ok, body } = await verifyWebhookHmac(request, env.SHOPIFY_API_SECRET);
	if (!ok) return new Response("hmac mismatch", { status: 401 });
	return handleRates(shop, env, body);
}

/* ---------------- helpers ---------------- */

function readCookie(request: Request, name: string): string | null {
	const raw = request.headers.get("cookie") ?? "";
	for (const part of raw.split(/;\s*/)) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		if (part.slice(0, eq) === name) return decodeURIComponent(part.slice(eq + 1));
	}
	return null;
}
