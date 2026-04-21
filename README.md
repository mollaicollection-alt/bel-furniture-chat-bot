# Shopify Shipping Rules

A Shopify app — built on Cloudflare Workers — that lets a merchant define
shipping rules with **nested AND/OR conditions** based on:

- **Product price** (per item or cart total)
- **Product tag** (any item or all items)
- **Product vendor**
- **Destination zip code**

Each rule produces a shipping rate (or blocks rates) that is surfaced at
Shopify checkout through the [Carrier Service API](https://shopify.dev/docs/api/admin-rest/2024-10/resources/carrierservice).

## Architecture

```
public/
  index.html        Admin UI — merchant connects a shop and manages rules
  app.js            Condition-tree editor (AND/OR groups, leaf predicates)
src/
  index.ts          Worker entry — routes
  types.ts          Rule, Condition, ShippingAction, EvalContext types
  evaluator.ts      Nested condition evaluator
  store.ts          KV-backed rule + access-token storage
  shopify.ts        OAuth, HMAC verification, Carrier Service registration,
                    product-tag enrichment
  rates.ts          POST /api/shopify/rates — Carrier Service callback
  rules_api.ts      CRUD for /api/rules/:id   (bearer-token protected)
```

### Routes

| Method | Path                         | Purpose                                   |
|--------|------------------------------|-------------------------------------------|
| GET    | `/api/shopify/install`       | Start OAuth install                       |
| GET    | `/api/shopify/callback`      | Finish OAuth + register carrier service   |
| POST   | `/api/shopify/rates`         | Carrier Service rate callback (Shopify)   |
| GET    | `/api/rules?shop=…`          | List rules for a shop                     |
| POST   | `/api/rules?shop=…`          | Create a rule                             |
| GET    | `/api/rules/:id?shop=…`      | Read a rule                               |
| PUT    | `/api/rules/:id?shop=…`      | Update a rule                             |
| DELETE | `/api/rules/:id?shop=…`      | Delete a rule                             |
| GET    | `/`                          | Admin UI                                  |

Admin routes require `Authorization: Bearer <ADMIN_TOKEN>`.

## Rule model

```jsonc
{
  "id": "uuid",
  "name": "Furniture > $500 to CA",
  "enabled": true,
  "priority": 10,
  "condition": {
    "type": "group",
    "logic": "AND",
    "children": [
      {
        "type": "group",
        "logic": "OR",
        "children": [
          { "type": "product_tag",    "scope": "any_item", "operator": "in",       "value": ["sofa","bed"] },
          { "type": "product_vendor", "scope": "any_item", "operator": "equals",   "value": "Bel Furniture" }
        ]
      },
      { "type": "product_price", "scope": "cart_total", "operator": "greater_or_equal", "value": 50000 },
      { "type": "zip_code",       "operator": "starts_with", "value": "9" }
    ]
  },
  "action": {
    "type": "add_rate",
    "service_name": "White-Glove Delivery",
    "price_cents": 9900,
    "currency": "USD",
    "min_delivery_days": 3,
    "max_delivery_days": 7
  }
}
```

Condition leaves:

| Type              | Scopes                              | Operators |
|-------------------|-------------------------------------|-----------|
| `product_price`   | `any_item`, `all_items`, `cart_total` | equals, not_equals, greater_than, greater_or_equal, less_than, less_or_equal |
| `product_tag`     | `any_item`, `all_items`             | equals, not_equals, contains, not_contains, starts_with, ends_with, in, not_in, matches |
| `product_vendor`  | `any_item`, `all_items`             | (same as tag) |
| `zip_code`        | —                                   | (same as tag) |

Groups: `{ type: "group", logic: "AND" | "OR", children: [...] }`, nestable.

Action types:
- `add_rate` — surface a rate at checkout with the given price/name/delivery window.
- `block`    — omit rates; combine with other rules to hide shipping when a
  cart matches (e.g. oversized item to an unsupported zip).

When multiple rules match, rates are returned in ascending `priority` order.

## Setup

1. **Create a Shopify app** in the Partners dashboard; enable the scopes
   `read_products,write_shipping`.
2. **Provision KV**:
   ```bash
   wrangler kv namespace create SHIPPING_RULES
   ```
   Paste the returned `id` into `wrangler.jsonc` under `kv_namespaces`.
3. **Set secrets**:
   ```bash
   wrangler secret put SHOPIFY_API_KEY
   wrangler secret put SHOPIFY_API_SECRET
   wrangler secret put SHOPIFY_SCOPES     # e.g. read_products,write_shipping
   wrangler secret put APP_URL            # e.g. https://my-app.workers.dev
   wrangler secret put ADMIN_TOKEN        # random string used by the UI
   ```
4. **Deploy**:
   ```bash
   npm install
   npm run deploy
   ```
5. In the Shopify Partners dashboard, set the app's redirect URL to
   `${APP_URL}/api/shopify/callback`.
6. Install on a dev store by navigating to
   `${APP_URL}/api/shopify/install?shop=your-store.myshopify.com`.
   The callback registers a Carrier Service pointing at
   `${APP_URL}/api/shopify/rates`.

## Developing

```bash
npm run dev      # wrangler dev (local)
npm run check    # tsc + deploy dry-run
```

Open `http://localhost:8787/`, enter your shop and admin token, click
**Connect**, then build rules.

## How rating works

1. At checkout Shopify POSTs `{ rate: { origin, destination, items, currency } }`
   to `/api/shopify/rates`, signed with `X-Shopify-Hmac-SHA256`.
2. The worker verifies the HMAC, looks up rules for the shop, and enriches
   items with product tags via the Admin REST API (tags aren't in the rate
   payload).
3. Each enabled rule's condition tree is evaluated against the cart. Matching
   `add_rate` rules yield shipping rates; `block` rules suppress output if no
   other rule yielded one.
