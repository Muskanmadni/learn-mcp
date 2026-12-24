-- 0003: indexes for the fixed, tenant-scoped questions the tools ask.
CREATE INDEX IF NOT EXISTS idx_orders_org_date ON orders (org_id, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_org_product ON order_items (org_id, product_id);
CREATE INDEX IF NOT EXISTS idx_flat_sales_org_date ON staging.flat_sales (org_id, order_date DESC);

COMMENT ON COLUMN order_items.unit_price IS
  'Deliberate 3NF exception: price at the time of sale, not the catalog price.';
