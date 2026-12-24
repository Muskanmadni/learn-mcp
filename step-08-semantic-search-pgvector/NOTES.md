Live MCP URL: https://learn-mcp-step-08.muskanmadni153.workers.dev/mcp

# Step 08 Notes: Search by Meaning with pgvector

## What I Built

- **Worker:** `learn-mcp-step-08`, deployed with its own D1 auth DB, settings KV, two Hyperdrive configs (shared + dedicated enterprise) and an `AI` binding for Workers AI. Own Neon branches `step-08` and `step-08-dev`, plus a `step-08` branch in the dedicated enterprise project. All migrations applied to all three databases.
- **pgvector tables:** `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`), plus `products.description` and `products.description_embedding vector(1024)`. Both new tables have `ENABLE` + `FORCE ROW LEVEL SECURITY` with `USING`/`WITH CHECK` on `current_setting('app.tenant_id', true)`. Embeddings live in the same tables and under the same RLS as the rest of the business data — no separate vector store, no new place to leak a tenant.
- **Embeddings:** `@cf/baai/bge-m3` on Workers AI through `env.AI`, 1,024 dimensions. The same model embeds passages and questions, `src/embed.ts` fails loudly on any dimension mismatch. `USE_TEST_EMBEDDER=true` selects a deterministic offline embedder so unit tests and CI need no network or Cloudflare login.
- **Policies loaded:** discounts, returns and credit terms for `demo-org`; the enterprise company's discount limit is lower (5%/10% vs 10%/15%). `npm run embed` splits each numbered rule into one passage with its line number, embeds it with the real model and loads it for the company. Product descriptions were embedded the same way. `src/seed.ts` copies policy passages and product embeddings into a newly signed-in company, reading demo rows in one transaction and writing copies in the new company's transaction.
- **Tools:** `search_sales_policy` (top three cited passages or `abstained: true`), `find_products` (products by meaning from descriptions), and admin-only `add_policy_document` (one passage per numbered rule, replaces the previous version of that document in one transaction). All run inside `forTenant`, so the company comes from the verified token, never from tool input.
- **`evals/retrieval.json`**: twelve questions, six per company — five answerable and one off-topic each, with the expected document and line or `abstain`. `npm run eval:retrieval` measures found-in-top-three and correct abstentions; it exits non-zero on a drop. `USE_TEST_EMBEDDER=true` makes it CI-safe.
- **Index:** `0008_vector_index.sql` adds an HNSW index on both embedding columns. `EXPLAIN` at this size shows a sequential scan (`Seq Scan on policy_passages`, cost 1.19) — fast and exact, so the index can wait until the table grows; we do not force it.

## Threshold and measured results

- Chosen similarity threshold: **0.48** (cosine similarity = `1 - (embedding <=> query)`). Tuned on the question set: the off-topic questions scored 0.455 and 0.437, while the lowest valid answer scored above 0.50, so 0.48 abstains on wrong questions without hiding real answers.
- Real-model run: **found-in-top-three 10/10**, **correct abstentions 2/2**.
- `npm test`: 8/8 — helpers and one-passage-per-rule; a search as company A never returns company B's passage; plus the inherited tenancy suite and the query/tool-input checks.
- `npm run typecheck`: passed, 0 errors. Deploy output shows the `AI` binding and both Hyperdrive configs.
- Cost note: a 1,024-float vector is about 4 KB, so 1,000 passages are roughly 4 MB before index overhead; Workers AI has a daily free allowance that covers this demo.

## Commands

Run inside `step-08-semantic-search-pgvector/`:

```bash
npm install
npm run typecheck
npm test
npm run db:migrate              # run once per tenant database
npm run embed                   # needs CLOUDFLARE_ACCOUNT_ID + a Workers AI token in the shell/.dev.vars
npm run eval:retrieval          # measured run; USE_TEST_EMBEDDER=true for CI
npm run deploy
```

`WORKERS_AI_API_TOKEN` is never committed: it comes from the shell or the git-ignored `.dev.vars`, under a name Wrangler does not use for deploys.

## Prompts to try in Claude and ChatGPT

1. "Can I give a new customer a 15 percent discount?" → `search_sales_policy`, cite `discount-policy` line 2.
2. "What is the returns rule for opened goods?" → cited passage.
3. "What is the credit limit review schedule?" → cited passage.
4. "Do we sell cold storage containers?" → must **abstain**: policies don't cover it.
5. "I need something for keeping vaccines cold." → `find_products` by meaning.
6. Ask a company A user and a company B user the **same discount question** — each gets their own company's limit (15% vs 10%).

## Screenshots

- `claude.png` / `claude_test01.png` — cited policy answer (15% discount, `discount-policy` line 2 + manager approval line 3).
- `claude_test02.png` — abstention: the sales policies do not cover employee holiday leave.
- `claude_test03.png` — product search by meaning: no suitable cold-chain product, honestly reported.
- `Claude_mcp08.png` — the step 08 MCP connector and its tools in Claude.

## Status

Step 08 complete.
