Live MCP URL: https://learn-mcp-step-05.muskanmadni153.workers.dev/mcp

# Step 05 Notes: Relational Databases and Normal Forms

## What I Built

- **Worker:** `learn-mcp-step-05`, Streamable HTTP at `/mcp`, deployed beside steps 01–04.
- **Auth unchanged:** Better Auth + D1 (`learn-mcp-step-05-auth`, id `4c3c255e-33b4-4c9a-b549-9276f578ab95`) from step 04. The KV notes tools and binding are gone; business data now lives in Neon.
- **Neon:** project `learn-mcp-step-05` (id `crimson-frost-54633115`, org `data-base`), branch `step-05` for this step and `step-05-dev` for experiments. The connection string is a Wrangler secret (`DATABASE_URL`) and a git-ignored `.dev.vars` entry — never committed.
- **Driver:** `pg` (node-postgres, the driver Neon recommends with Hyperdrive in step 6), one short-lived `Client` per query with an `error` listener attached so a dropped connection is logged, not an unhandled crash.
- **Migrations:** `scripts/migrate.mjs` applies `db/migrations/*.sql` in order, once each, recording them in `schema_migrations`. Applied to both `step-05-dev` and `step-05`.
- **Auto seed:** a newly signed-in company gets a copy of the demo sales data on its first request (`src/seed.ts`), so the tools answer immediately; existing data is never overwritten. `scripts/seed.mjs` can copy it manually too.

## The flat spreadsheet and its anomalies

`staging.flat_sales` has one row per order line, repeating the customer's name/email/city and the product's name/category/price on every row. It already shows all three problems:

- **Update anomaly:** `Karachi Foods` is `Karachi` on some rows and `Lahore` on another — changing a city means editing many rows, and some get missed.
- **Insert anomaly:** a new product/customer cannot be recorded without inventing an order.
- **Delete anomaly:** deleting the only order for a customer deletes the only record that we know that customer existed.
- Two rows hold `Notepad; Pen Set` in one cell — a repeating group.

## 1NF → 2NF → 3NF walkthrough

**1NF — one value per cell, no repeating groups.** The break is `product_cell` containing `Notepad; Pen Set`. Migration `0002_normalized.sql` uses `regexp_split_to_table(product_cell, ';')` and gives each resulting product its own `order_items` row with a proper `line_no`.

**2NF — every non-key column depends on the whole key.** In the flat table, `product_name` and `category` depend on the product, not on the order line; `customer_name/email/city` depend on the customer, not on the line. Migration 0002 moves them to `products` + `categories` and `customers`, and `orders` now holds only `order_date` and a customer key.

**3NF — no non-key column depends on another non-key column.** Once the product name is in `products`, its `list_price` lives there once. `orders` no longer repeats customer city. Each fact has one home, so an update happens in one row.

**A copy on purpose:** `order_items.unit_price` deliberately breaks 3NF. The price at the moment of sale is a fact about *that sale*; if the catalog price rises later, last year's invoice must not change. The SQL keeps the sale price on the line and the current price in `products.list_price`.

**Tenant safety in the keys:** every table has `org_id` in its primary key, and every foreign key includes `org_id`, so a row cannot point at another company's row. `CHECK (quantity > 0)`, `CHECK (unit_price > 0)`, `NOT NULL` and `UNIQUE (org_id, email)` enforce the rules in the database, not just in tools.

## ER diagram

```mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : "org_id + customer_id"
  CATEGORIES ||--o{ PRODUCTS : "org_id + category_id"
  PRODUCTS ||--o{ ORDER_ITEMS : "org_id + product_id"
  ORDERS ||--o{ ORDER_ITEMS : "org_id + order_id"
  CUSTOMERS {
    text org_id PK
    text customer_id PK
    text name
    text email
    text city
  }
  CATEGORIES {
    text org_id PK
    text category_id PK
    text name
  }
  PRODUCTS {
    text org_id PK
    text product_id PK
    text name
    text category_id FK
    numeric list_price
  }
  ORDERS {
    text org_id PK
    text order_id PK
    text customer_id FK
    date order_date
  }
  ORDER_ITEMS {
    text org_id PK
    text order_id PK
    int line_no PK
    text product_id FK
    int quantity
    numeric unit_price
  }
```

## Read-only tools

- `describe_schema` — the five tables, their columns, primary keys and foreign keys; no sample rows, so the answer stays small.
- `answer_business_question` — an enum of ten named questions (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `orders_per_month`, `average_order_value`, `top_cities`, `recent_orders`, `product_count_by_category`, `customer_count_by_month`). Each runs a fixed, parameterized query with `$1 = org_id` from the verified token. The model never writes SQL.
- `compare_designs` — runs the same question against `staging.flat_sales` and the normalized tables and reports the customer-with-two-cities and product-with-two-prices anomalies.

## Commands

Run inside `step-05-relational-databases/`:

```bash
npm install
npm run typecheck
npm test                 # 6 tests against the real Neon branch, not a mock
npm run db:migrate       # apply db/migrations/*.sql in order, once each
node scripts/seed.mjs <your-org-id>   # optional manual seed
npm run dev
npm run deploy
```

To recreate resources in another account: create a Neon project/branch, put its connection string in `DATABASE_URL` (Wrangler secret + `.dev.vars`), and create the D1 auth database with the schema in `db/auth/0001_auth.sql`.

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 6/6 passed against the real Neon branch — unauthenticated `/mcp` → 401; five normalized tables present; all ten named questions return rows; a random other company gets zero rows for every question; both anomaly groups found; at least one sale kept a different `unit_price` from `list_price`.
- Migrations applied cleanly to `step-05-dev` first, then `step-05`.
- Live: `/sign-in`, protected-resource metadata and authorization-server metadata → 200; unauthenticated `POST /mcp` → 401.

## Prompts to try in Claude and ChatGPT

1. "Explain our sales schema and why it is normalized."
2. "What was the monthly revenue this year?"
3. "Who are our top products by revenue?"
4. "Which city earns the most?"
5. "The old spreadsheet gave Karachi Foods two different cities — why?"

## Screenshots

- `claude.png` / `claude-step05.png` — the model explaining the schema and answering a business question in Claude.
- `claude-mcp-05.png` — the step 05 MCP connector and its tools in Claude.

## Reflection

_What I learned · what was hard and how I got past it · what I will learn next on my own._

## Status

Step 05 complete.
