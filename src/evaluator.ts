/**
 * Nested condition evaluator for shipping rules.
 *
 * A rule's condition is a tree of groups (AND/OR) and leaf predicates.
 * Leaves can inspect product price, product tag, vendor, or destination zip code.
 */
import type {
	Condition,
	EvalContext,
	EvalItem,
	NumberOperator,
	ProductPriceCondition,
	ProductTagCondition,
	ProductVendorCondition,
	Scope,
	StringOperator,
	ZipCodeCondition,
} from "./types";

export function evaluate(condition: Condition, ctx: EvalContext): boolean {
	switch (condition.type) {
		case "group":
			return evalGroup(condition.logic, condition.children, ctx);
		case "product_price":
			return evalPrice(condition, ctx);
		case "product_tag":
			return evalTag(condition, ctx);
		case "product_vendor":
			return evalVendor(condition, ctx);
		case "zip_code":
			return evalZip(condition, ctx);
	}
}

function evalGroup(
	logic: "AND" | "OR",
	children: Condition[],
	ctx: EvalContext,
): boolean {
	if (children.length === 0) return true;
	if (logic === "AND") return children.every((c) => evaluate(c, ctx));
	return children.some((c) => evaluate(c, ctx));
}

function evalPrice(c: ProductPriceCondition, ctx: EvalContext): boolean {
	if (c.scope === "cart_total") {
		return compareNumber(ctx.cart_total_cents, c.operator, c.value);
	}
	return matchItems(ctx.items, c.scope, (item) =>
		compareNumber(item.price_cents, c.operator, c.value),
	);
}

function evalTag(c: ProductTagCondition, ctx: EvalContext): boolean {
	return matchItems(ctx.items, c.scope, (item) => {
		// A tag predicate is true if any of the item's tags satisfies the operator.
		if (c.operator === "in" || c.operator === "not_in") {
			const values = toArray(c.value).map(norm);
			const has = item.tags.some((t) => values.includes(norm(t)));
			return c.operator === "in" ? has : !has;
		}
		return item.tags.some((t) => compareString(t, c.operator, c.value));
	});
}

function evalVendor(c: ProductVendorCondition, ctx: EvalContext): boolean {
	return matchItems(ctx.items, c.scope, (item) =>
		compareString(item.vendor, c.operator, c.value),
	);
}

function evalZip(c: ZipCodeCondition, ctx: EvalContext): boolean {
	const zip = (ctx.destination.postal_code ?? "").trim();
	return compareString(zip, c.operator, c.value);
}

/* ---------------- helpers ---------------- */

function matchItems(
	items: EvalItem[],
	scope: Scope | "any_item" | "all_items",
	predicate: (item: EvalItem) => boolean,
): boolean {
	if (items.length === 0) return false;
	if (scope === "all_items") return items.every(predicate);
	// default and any_item
	return items.some(predicate);
}

function compareNumber(
	left: number,
	op: NumberOperator,
	right: number | string | string[],
): boolean {
	const r = typeof right === "number" ? right : Number(right);
	if (Number.isNaN(r)) return false;
	switch (op) {
		case "equals":
			return left === r;
		case "not_equals":
			return left !== r;
		case "greater_than":
			return left > r;
		case "greater_or_equal":
			return left >= r;
		case "less_than":
			return left < r;
		case "less_or_equal":
			return left <= r;
	}
}

function compareString(
	left: string,
	op: StringOperator,
	right: string | number | string[],
): boolean {
	const L = norm(left);
	if (op === "in" || op === "not_in") {
		const values = toArray(right).map(norm);
		const has = values.includes(L);
		return op === "in" ? has : !has;
	}
	if (op === "matches") {
		try {
			return new RegExp(String(right), "i").test(left);
		} catch {
			return false;
		}
	}
	const R = norm(String(Array.isArray(right) ? right[0] ?? "" : right));
	switch (op) {
		case "equals":
			return L === R;
		case "not_equals":
			return L !== R;
		case "contains":
			return L.includes(R);
		case "not_contains":
			return !L.includes(R);
		case "starts_with":
			return L.startsWith(R);
		case "ends_with":
			return L.endsWith(R);
	}
	return false;
}

function norm(s: string): string {
	return (s ?? "").trim().toLowerCase();
}

function toArray(v: unknown): string[] {
	if (Array.isArray(v)) return v.map(String);
	if (v == null) return [];
	return String(v)
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}
