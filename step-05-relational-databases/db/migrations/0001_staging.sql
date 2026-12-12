-- 0001: the messy spreadsheet, one row per order line, exactly as it arrived.
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id BIGSERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_cell TEXT NOT NULL,          -- sometimes several products in one cell (breaks 1NF)
  category TEXT NOT NULL,
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);

INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity)
VALUES
  ('demo-org','ORD-1001','2026-01-05','Karachi Foods','ali@karachifoods.example','Karachi','Widget A','Widgets',100.00,2),
  ('demo-org','ORD-1001','2026-01-05','Karachi Foods','ali@karachifoods.example','Karachi','Notepad','Stationery',20.00,5),
  ('demo-org','ORD-1002','2026-01-19','Lahore Retail','sana@lahoreretail.example','Lahore','Widget B','Widgets',150.00,1),
  ('demo-org','ORD-1003','2026-02-03','Karachi Foods','ali@karachifoods.example','Lahore','Widget A','Widgets',120.00,3),  -- update anomaly: city changed here
  ('demo-org','ORD-1004','2026-02-14','Quetta Distributors','omar@quetta.example','Quetta','Notepad; Pen Set','Stationery',20.00,4), -- repeating group (1NF)
  ('demo-org','ORD-1005','2026-03-08','Islamabad Mart','hina@islamabadmart.example','Islamabad','Widget C','Widgets',200.00,2),
  ('demo-org','ORD-1006','2026-03-21','Lahore Retail','sana@lahoreretail.example','Lahore','Pen Set','Stationery',15.00,10),
  ('demo-org','ORD-1007','2026-04-02','Karachi Foods','ali@karachifoods.example','Karachi','Widget B','Widgets',150.00,2),
  ('demo-org','ORD-1008','2026-04-17','Peshawar Goods',' Yusuf@peshawar.example','Peshawar','Widget A','Widgets',110.00,6),
  ('demo-org','ORD-1009','2026-05-06','Islamabad Mart','hina@islamabadmart.example','Islamabad','Notepad','Stationery',22.00,8),
  ('demo-org','ORD-1010','2026-05-28','Quetta Distributors','omar@quetta.example','Quetta','Widget C','Widgets',210.00,1),
  ('demo-org','ORD-1011','2026-06-11','Lahore Retail','sana@lahoreretail.example','Lahore','Widget A','Widgets',100.00,4),
  ('demo-org','ORD-1012','2026-06-30','Karachi Foods','ali@karachifoods.example','Karachi','Pen Set','Stationery',15.00,12),
  ('demo-org','ORD-1013','2026-07-09','Multan Supply','rehan@multan.example','Multan','Widget B','Widgets',155.00,3),
  ('demo-org','ORD-1014','2026-07-24','Islamabad Mart','hina@islamabadmart.example','Islamabad','Widget C','Widgets',200.00,5),
  ('demo-org','ORD-1015','2026-08-15','Karachi Foods','ali@karachifoods.example','Karachi','Widget A','Widgets',100.00,7),
  ('demo-org','ORD-1016','2026-09-04','Peshawar Goods','yusuf@peshawar.example','Peshawar','Notepad','Stationery',20.00,9),
  ('demo-org','ORD-1017','2026-09-27','Lahore Retail','sana@lahoreretail.example','Lahore','Widget C','Widgets',205.00,2),
  ('demo-org','ORD-1018','2026-10-12','Quetta Distributors','omar@quetta.example','Quetta','Widget A','Widgets',110.00,4),
  ('demo-org','ORD-1019','2026-11-03','Multan Supply','rehan@multan.example','Multan','Pen Set','Stationery',16.00,10),
  ('demo-org','ORD-1020','2026-12-18','Karachi Foods','ali@karachifoods.example','Karachi','Widget B','Widgets',150.00,3);
