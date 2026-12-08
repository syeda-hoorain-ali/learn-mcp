**Live MCP URL:** https://learn-mcp-step-05.syeda-hoorain-ali5.workers.dev/mcp

Moved to a second Cloudflare account on 2026-12-08, to stay inside the free plan's limits. The screenshots show the earlier address, `syeda-hoorain-ali.workers.dev`; the code and data are the same.

# Step 05 notes

## In my words

I knew databases before this step, but not normal forms. Now I think of them as one idea: save each fact only once. Sunrise Mart showed me why, because the spreadsheet typed its city on every row and it ended up with two cities.

My server now keeps the sales in Neon, and sign-in stays in D1. Claude or ChatGPT can't write SQL or change anything; it only picks a ready-made report, and it only sees my own company's data. The sample data is made up, and the cleanup ran once, so a real client's new spreadsheet would still need checking before it goes in. I tested it in Claude and ChatGPT.

## The problem

Stockroom's sales arrived as one spreadsheet, `staging.flat_sales`: one row per order line, with the customer and product typed again on every row. That causes three anomalies:

| Anomaly | What I saw |
| --- | --- |
| Update | Changing one Sunrise Mart order to Multan left that customer with three cities |
| Insert | A product nobody had ordered could not be added, because `order_ref` is required |
| Delete | Deleting Northern Traders' only order also removed the customer and the Label Printer |

## Normalizing it

Each form is one migration in `db/migrations/`.

### 1NF: one value in each cell (`002`)

- **Broke it:** `product_name`, `category`, `unit_price` and `quantity` sometimes held lists such as `11; 2`.
- **Fix:** one row for each product, giving the key `(org_id, order_ref, product_name)`. 333 rows became 342.

### 2NF: depend on the whole key (`003`)

- **Broke it:** `order_date` and the customer columns need only the order. `category` needs only the product.
- **Fix:** split into orders, products and order items. Only `quantity` and `unit_price` need both the order and the product.

### 3NF: no column depends on another non-key column (`004`)

- **Broke it:** `customer_name` and `customer_city` depend on the customer, not on the order.
- **Fix:** a `customers` table, so a city is stored once. Categories also got their own table, so renaming one is a single change.
- **A choice I had to make:** Sunrise Mart had two cities. The newest order wins, so it is now Karachi.

### A copy on purpose

`order_items.unit_price` looks like a repeat of `products.list_price`, but it is the price that was paid. A4 paper went from 1450 to 1590 during the year, and older orders must keep 1450.

## The design

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--o{ order_items : contains
    products ||--o{ order_items : "is sold on"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name
    }
    products {
        text org_id PK, FK
        int product_id PK
        int category_id FK
        text name
        numeric list_price
    }
    orders {
        text org_id PK, FK
        int order_id PK
        int customer_id FK
        text order_ref
        date order_date
    }
    order_items {
        text org_id PK, FK
        int order_id PK, FK
        int product_id PK, FK
        int quantity
        numeric unit_price
    }
```

Every key starts with `org_id`, the company from sign-in, and every foreign key includes it. A row can't point at another company's row.

## The tools

All three are read-only. The company comes from sign-in, and no tool accepts SQL.

| Tool | What it does |
| --- | --- |
| `describe_schema` | Shows the tables, columns, keys and row counts |
| `answer_business_question` | Runs one of ten fixed reports, such as `top_products` or `best_customers_latest_month` |
| `compare_designs` | Asks the spreadsheet and the new tables the same question, and lists the anomalies |

`list_company_members` from step 4 is still here, for admins. The notes tools are gone.

## Choices I made

- Two databases: D1 keeps sign-in data (`migrations/`), and Neon keeps sales (`db/migrations/`).
- The Worker connects to Neon as `app_reader`, which can only read.
- The sample data is made up, with its flaws added on purpose. The migrations clean it once. New messy data would need an import step with its own checks.
- Row-level security comes in step 6. Until then every query filters by company, and tests check that one company never sees another's rows.

## Run it locally

Needs Node.js 24 or later and a Neon project. Run these inside `step-05-relational-databases/`:

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in the secret and DATABASE_OWNER_URL
npm run db:migrate:local         # sign-in tables
npm run neon:migrate             # sales tables
npm run neon:reader              # writes DATABASE_URL
npm run dev                      # http://localhost:8787/mcp
```

After signing up, give your company the sample sales with `npm run sales:seed -- <your-email> --local`.

## Test it

```bash
npm test
npm run typecheck
```

## Reflection

- **What I learned:** the three normal forms, which are about storing each fact only once.
- **What was hard, and how I got past it:** I knew databases but not normal forms. Seeing Sunrise Mart end up with two cities in the spreadsheet made it clear.
- **What I will learn next on my own:** how to import a client's messy spreadsheet safely: checking each row, rejecting the bad ones with a reason, and asking the client when two facts conflict, like Sunrise Mart's two cities.


