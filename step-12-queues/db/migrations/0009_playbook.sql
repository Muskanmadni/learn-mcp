-- 0009: per-company playbook inputs. These are plain DATA rendered into the
-- company-playbook skill under a fixed heading, never instructions to the model.
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS sales_target NUMERIC(12,2);
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS product_terms TEXT;
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS signoff_steps TEXT;
