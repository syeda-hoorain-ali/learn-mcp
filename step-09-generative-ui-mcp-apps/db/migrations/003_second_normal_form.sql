-- Second normal form (2NF): every column depends on the whole key.
-- sales_1nf has the key (org_id, order_ref, product_name), but some columns need
-- only part of it:
--   order_date and the customer columns depend on the order alone
--   category depends on the product alone
-- Only quantity and unit_price need both the order and the product.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_ref      text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_ref)
);

CREATE TABLE staging.products_2nf (
  org_id       text          NOT NULL,
  product_name text          NOT NULL,
  category     text          NOT NULL,
  -- Today's catalog price. The price a customer paid stays on the order line.
  list_price   numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_items_2nf (
  org_id       text          NOT NULL,
  order_ref    text          NOT NULL,
  product_name text          NOT NULL,
  quantity     integer       NOT NULL CHECK (quantity > 0),
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_ref, product_name),
  -- Foreign keys: a line must point at an order and a product that exist, and
  -- org_id is part of both, so they must belong to the same company.
  FOREIGN KEY (org_id, order_ref) REFERENCES staging.orders_2nf,
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf
);

-- DISTINCT keeps one row per order. If two lines of an order disagreed about the
-- customer, two rows would remain and the primary key would stop the migration.
INSERT INTO staging.orders_2nf
  (org_id, order_ref, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- One row per product. Its list price is the price on its newest order. A product
-- with two categories would make two rows, which the primary key also refuses.
INSERT INTO staging.products_2nf (org_id, product_name, category, list_price)
SELECT org_id, product_name, category,
       (array_agg(unit_price ORDER BY order_date DESC, order_ref DESC))[1]
FROM staging.sales_1nf
GROUP BY org_id, product_name, category;

INSERT INTO staging.order_items_2nf (org_id, order_ref, product_name, quantity, unit_price)
SELECT org_id, order_ref, product_name, quantity, unit_price
FROM staging.sales_1nf;
