-- 0002: 1NF -> 2NF -> 3NF in one migration, with the company (org_id) in every key.
-- 1NF: each cell holds one value; product_cell is split into one order item per product.
-- 2NF: product_name and category depend on the product, so they move to products/categories;
--      customer details depend on the customer, so they move to customers.
-- 3NF: no non-key column depends on another non-key column. unit_price is kept on
--      order_items ON PURPOSE: the price at the time of sale belongs to the sale.

CREATE TABLE IF NOT EXISTS customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  PRIMARY KEY (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) > 0),
  category_id TEXT NOT NULL,
  list_price NUMERIC(10,2) NOT NULL CHECK (list_price > 0),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- One row per customer (the spreadsheet had the same customer with two cities).
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, lower(trim(customer_email)))
       org_id,
       'cust-' || md5(lower(trim(customer_email))),
       customer_name,
       lower(trim(customer_email)),
       customer_city
FROM staging.flat_sales
ORDER BY org_id, lower(trim(customer_email)), row_id;

INSERT INTO categories (org_id, category_id, name)
SELECT DISTINCT org_id, 'cat-' || md5(lower(category)), category
FROM staging.flat_sales;

-- One row per product, with the lowest observed price as the catalog list price.
WITH exploded AS (
  SELECT s.org_id, s.category, trim(p.name) AS product_name, s.unit_price
  FROM staging.flat_sales s
  CROSS JOIN LATERAL regexp_split_to_table(s.product_cell, ';') AS p(name)
)
INSERT INTO products (org_id, product_id, name, category_id, list_price)
SELECT org_id,
       'prod-' || md5(lower(product_name)),
       product_name,
       'cat-' || md5(lower(category)),
       MIN(unit_price)
FROM exploded
GROUP BY org_id, lower(product_name), product_name, category;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT DISTINCT ON (org_id, order_id)
       org_id, order_id,
       'cust-' || md5(lower(trim(customer_email))),
       order_date
FROM staging.flat_sales
ORDER BY org_id, order_id, row_id;

-- The deliberate copy: unit_price from the sale, not the current catalog price.
WITH exploded AS (
  SELECT s.org_id, s.order_id, s.row_id, trim(p.name) AS product_name, s.quantity, s.unit_price
  FROM staging.flat_sales s
  CROSS JOIN LATERAL regexp_split_to_table(s.product_cell, ';') AS p(name)
)
INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT org_id,
       order_id,
       ROW_NUMBER() OVER (PARTITION BY org_id, order_id ORDER BY row_id, product_name)::INTEGER,
       'prod-' || md5(lower(product_name)),
       quantity,
       unit_price
FROM exploded;
