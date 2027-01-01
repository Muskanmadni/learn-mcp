-- The connector writes into staging.flat_sales, whose BIGSERIAL default needs
-- sequence usage. Without this, seeding a new company fails under least privilege.
GRANT USAGE, SELECT ON SEQUENCE staging.flat_sales_row_id_seq TO stockroom_connector;
