-- 0004: least-privilege connector role and forced row-level security everywhere.

-- The role is created here, not in the Neon console: console-created roles join
-- neon_superuser and inherit BYPASSRLS, which would skip every policy below.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON customers, categories, products, orders, order_items TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON staging.flat_sales TO stockroom_connector;
-- Deliberately no TRUNCATE: row-level security does not apply to TRUNCATE.
-- Deliberately no CREATE / DDL: the connector cannot change the schema.

-- FORCE applies the policies even to the table owner, so seed and migration
-- scripts must set app.tenant_id the same way the tools do.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers','categories','products','orders','order_items','staging.flat_sales'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %s FOR ALL TO PUBLIC
      USING (org_id = current_setting('app.tenant_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true))
    $p$, t);
  END LOOP;
END $$;
