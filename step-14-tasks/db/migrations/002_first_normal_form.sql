-- First normal form (1NF): one value in each cell.
-- flat_sales stays as it arrived, so the two designs can be compared later.
CREATE TABLE staging.sales_1nf (
  org_id         text          NOT NULL,
  order_ref      text          NOT NULL,
  product_name   text          NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  category       text          NOT NULL,
  -- With one value per cell, these can be real numbers.
  unit_price     numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer       NOT NULL CHECK (quantity > 0),
  -- One row for each product on each order.
  PRIMARY KEY (org_id, order_ref, product_name)
);

-- string_to_array turns "11; 2" into a list, and unnest turns four lists into
-- rows side by side. A cell with one value becomes one row. If the four lists in
-- a row had different lengths, a NULL would appear and NOT NULL would stop the
-- whole migration.
INSERT INTO staging.sales_1nf
  (org_id, order_ref, product_name, order_date, customer_name, customer_email,
   customer_city, category, unit_price, quantity)
SELECT
  f.org_id, f.order_ref, item.product_name, f.order_date, f.customer_name,
  f.customer_email, f.customer_city, item.category,
  item.unit_price::numeric(10,2), item.quantity::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, '; '),
  string_to_array(f.category, '; '),
  string_to_array(f.unit_price, '; '),
  string_to_array(f.quantity, '; ')
) AS item(product_name, category, unit_price, quantity);
