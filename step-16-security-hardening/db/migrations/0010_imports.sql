-- 0010: background order imports, their per-row results, and batch completion.
-- Every table carries org_id and forced row-level security, like all business tables.

CREATE TABLE IF NOT EXISTS imports (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  started_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','completed','completed_with_errors','refused')),
  total_rows INTEGER NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  rows_done INTEGER NOT NULL DEFAULT 0 CHECK (rows_done >= 0),
  rows_failed INTEGER NOT NULL DEFAULT 0 CHECK (rows_failed >= 0),
  batches_total INTEGER NOT NULL DEFAULT 0 CHECK (batches_total >= 0),
  batches_done INTEGER NOT NULL DEFAULT 0 CHECK (batches_done >= 0),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

-- One row per queued message, so a retried or dead-lettered message is counted once.
CREATE TABLE IF NOT EXISTS import_batches (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  batch_index INTEGER NOT NULL CHECK (batch_index >= 0),
  state TEXT NOT NULL DEFAULT 'done' CHECK (state IN ('done','dead_letter')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, batch_index),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);

-- (org_id, import_id, row_no) is the idempotency key for every imported CSV row.
CREATE TABLE IF NOT EXISTS import_rows (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  row_no INTEGER NOT NULL CHECK (row_no > 0),
  status TEXT NOT NULL CHECK (status IN ('done','failed')),
  order_id TEXT,
  error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['imports','import_batches','import_rows'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation'
    ) THEN
      EXECUTE format($p$
        CREATE POLICY tenant_isolation ON %s FOR ALL TO PUBLIC
        USING (org_id = current_setting('app.tenant_id', true))
        WITH CHECK (org_id = current_setting('app.tenant_id', true))
      $p$, t);
    END IF;
  END LOOP;
END $$;

-- Hyperdrive connects as `stockroom_test` on both shared and dedicated branches;
-- `stockroom_connector` is kept for consistency with 0004_rls.sql.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_test') THEN
    CREATE ROLE stockroom_test NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON imports, import_batches, import_rows
  TO stockroom_connector, stockroom_test;
