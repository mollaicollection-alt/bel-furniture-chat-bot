/**
 * Type definitions for the Shopify Shipping Rules app.
 */

export interface Env {
	ASSETS: { fetch: (request: Request) => Promise<Response> };

	/** KV namespace that stores rules per shop and the OAuth access token per shop. */
	RULES: KVNamespace;

	/** Shopify app credentials (configure via `wrangler secret`). */
	SHOPIFY_API_KEY: string;
	SHOPIFY_API_SECRET: string;

	/** Comma-separated scopes, e.g. "read_products,write_shipping". */
	SHOPIFY_SCOPES: string;

	/** Public host of this worker, e.g. "https://my-app.workers.dev". */
	APP_URL: string;

	/** Shared secret used to authenticate admin API requests from the UI. */
	ADMIN_TOKEN: string;
}

/* ------------------------------------------------------------------ */
/* Rule & condition model                                              */
/* ------------------------------------------------------------------ */

export type Logic = "AND" | "OR";

export type StringOperator =
	| "equals"
	| "not_equals"
	| "contains"
	| "not_contains"
	| "starts_with"
	| "ends_with"
	| "in"
	| "not_in"
	| "matches";

export type NumberOperator =
	| "equals"
	| "not_equals"
	| "greater_than"
	| "greater_or_equal"
	| "less_than"
	| "less_or_equal";

export type Scope = "any_item" | "all_items" | "cart_total";

export interface GroupCondition {
	type: "group";
	logic: Logic;
	children: Condition[];
}

export interface ProductPriceCondition {
	type: "product_price";
	scope: Scope;
	operator: NumberOperator;
	/** Cents. */
	value: number;
}

export interface ProductTagCondition {
	type: "product_tag";
	scope: "any_item" | "all_items";
	operator: StringOperator;
	value: string | string[];
}

export interface ProductVendorCondition {
	type: "product_vendor";
	scope: "any_item" | "all_items";
	operator: StringOperator;
	value: string | string[];
}

export interface ZipCodeCondition {
	type: "zip_code";
	operator: StringOperator;
	value: string | string[];
}

export type Condition =
	| GroupCondition
	| ProductPriceCondition
	| ProductTagCondition
	| ProductVendorCondition
	| ZipCodeCondition;

export interface ShippingAction {
	/**
	 * add_rate   → surface a shipping rate in checkout with this price.
	 * block      → omit any rates for this rule (if no other rule returns a rate
	 *              for the cart, Shopify shows "no rates available").
	 */
	type: "add_rate" | "block";
	service_name?: string;
	service_code?: string;
	description?: string;
	/** Price in cents; required for add_rate. */
	price_cents?: number;
	currency?: string;
	/** Optional delivery window in business days. */
	min_delivery_days?: number;
	max_delivery_days?: number;
}

export interface Rule {
	id: string;
	name: string;
	enabled: boolean;
	/** Lower runs first when multiple rules match; ties broken by id. */
	priority: number;
	condition: Condition;
	action: ShippingAction;
	created_at: string;
	updated_at: string;
}

/* ------------------------------------------------------------------ */
/* Shopify Carrier Service rate callback                               */
/* ------------------------------------------------------------------ */

export interface ShopifyAddress {
	country?: string;
	postal_code?: string;
	province?: string;
	city?: string;
	name?: string;
	address1?: string;
	address2?: string;
	phone?: string;
}

export interface ShopifyRateItem {
	name: string;
	sku?: string;
	quantity: number;
	/** Cents. */
	price: number;
	vendor?: string;
	requires_shipping?: boolean;
	taxable?: boolean;
	grams?: number;
	product_id?: number;
	variant_id?: number;
	/** Shopify sends tags as comma-separated string on some payloads. */
	properties?: Record<string, unknown>;
}

export interface ShopifyRateRequest {
	rate: {
		origin: ShopifyAddress;
		destination: ShopifyAddress;
		items: ShopifyRateItem[];
		currency: string;
		locale?: string;
	};
}

export interface ShopifyRateResponseItem {
	service_name: string;
	service_code: string;
	description: string;
	currency: string;
	/** Cents. */
	total_price: number;
	phone_required?: boolean;
	min_delivery_date?: string;
	max_delivery_date?: string;
}

export interface ShopifyRateResponse {
	rates: ShopifyRateResponseItem[];
}

/* ------------------------------------------------------------------ */
/* Enriched item used by the evaluator                                 */
/* ------------------------------------------------------------------ */

export interface EvalItem {
	name: string;
	price_cents: number;
	quantity: number;
	vendor: string;
	tags: string[];
	product_id?: number;
}

export interface EvalContext {
	items: EvalItem[];
	destination: ShopifyAddress;
	currency: string;
	cart_total_cents: number;
}
