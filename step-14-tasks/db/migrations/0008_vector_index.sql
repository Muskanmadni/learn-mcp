-- 0008: HNSW index for large passage/product tables. At this demo size the
-- planner still prefers a sequential scan (fast and exact); the index is here
-- for when the tables grow. Verify with EXPLAIN before forcing it.
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops)
  WHERE description_embedding IS NOT NULL;
