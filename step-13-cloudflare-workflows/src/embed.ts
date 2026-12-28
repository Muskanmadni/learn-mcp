/** The same model embeds passages and questions, so the vectors are comparable. */

export const EMBEDDING_DIMENSIONS = 1024;
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

function check(vectors: number[][], expected: number): number[][] {
  if (vectors.length !== expected) {
    throw new Error(`Expected ${expected} embeddings, got ${vectors.length}.`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`Expected ${EMBEDDING_DIMENSIONS} dimensions, got ${vector?.length ?? 0}.`);
    }
  }
  return vectors;
}

/** Deterministic, offline embedder for tests and CI — no network or Cloudflare login. */
export function testEmbed(texts: string[]): number[][] {
  return check(
    texts.map((text) => {
      const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
      for (const word of text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
        let hash = 2166136261;
        for (const char of word) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
        vector[(hash >>> 0) % EMBEDDING_DIMENSIONS] += 1;
      }
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
      return vector.map((value) => value / norm);
    }),
    texts.length
  );
}

/** Real embeddings through the Worker's AI binding. */
export async function aiEmbed(env: Env, texts: string[]): Promise<number[][]> {
  const raw: unknown = await env.AI.run(EMBEDDING_MODEL, { text: texts });
  const result = raw as { data?: number[][] };
  const vectors = Array.isArray(raw) ? (raw as number[][]) : result.data;
  if (!vectors) throw new Error("Workers AI returned no embedding data.");
  return check(vectors, texts.length);
}

export function embed(env: Env, texts: string[]): Promise<number[][]> {
  return String(env.USE_TEST_EMBEDDER) === "true" ? Promise.resolve(testEmbed(texts)) : aiEmbed(env, texts);
}

/** pgvector's literal form for a parameter cast to ::vector. */
export function vectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
