import { randomUUID } from "node:crypto";
import {
  type DocumentPassageHit,
  DocumentPassageHitSchema,
  type DocumentSearchResponse,
  DocumentSearchResponseSchema,
} from "@kyron/contracts";
import { AccessDeniedError, ValidationError } from "./access.ts";
import { resolveEmbeddingProvider } from "./embedding-gate.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

export interface EmbeddingProvider {
  readonly version: string;
  embed(text: string): Promise<number[]> | number[];
}

export interface TextPassageChunk {
  passageIndex: number;
  content: string;
  charStart: number;
  charEnd: number;
}

const EMBEDDING_DIMS = 64;
/** Bounds indexing work per upload; 512 KiB of ordinary prose stays well below this. */
const MAX_PASSAGES_PER_REVISION = 5_000;

function tokenizeForSearch(text: string): string[] {
  const normalized = text.toLowerCase().normalize("NFKC");
  const words = normalized.match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const tokens: string[] = [];
  for (const word of words) {
    if (word.length === 0) continue;
    tokens.push(word);
    // Add character bigrams for Thai / CJK scripts so unspaced Thai words match reliably.
    if (/[\u0E00-\u0E7F\u3040-\u30FF\u4E00-\u9FFF]/.test(word) && word.length >= 2) {
      for (let i = 0; i < word.length - 1; i += 1) {
        tokens.push(word.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function fnv1aHash(token: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function createFixtureLexicalEmbedder(version = "fixture-lexical-v1"): EmbeddingProvider {
  return {
    version,
    embed(text: string): number[] {
      const vec = new Array<number>(EMBEDDING_DIMS).fill(0);
      const tokens = tokenizeForSearch(text);
      for (const token of tokens) {
        const h = fnv1aHash(token);
        const bucket = h % EMBEDDING_DIMS;
        const sign = (h & 1) === 0 ? 1 : -1;
        vec[bucket] = (vec[bucket] ?? 0) + sign;
      }
      let normSq = 0;
      for (const v of vec) normSq += v * v;
      if (normSq === 0) return vec;
      const invNorm = 1 / Math.sqrt(normSq);
      return vec.map((v) => Number((v * invNorm).toFixed(6)));
    },
  };
}

export const FIXTURE_LEXICAL_EMBEDDER: EmbeddingProvider = createFixtureLexicalEmbedder();

export function chunkDocumentContent(content: string, maxChunkChars = 480): TextPassageChunk[] {
  if (maxChunkChars < 2) {
    throw new RangeError("maxChunkChars must be at least 2 so that an emoji fits in one chunk");
  }
  const chunks: TextPassageChunk[] = [];
  const regex = /[^\r\n]+(?:\r?\n(?![ \t]*\r?\n)[^\r\n]+)*/g;
  let match: RegExpExecArray | null = regex.exec(content);

  while (match !== null) {
    const rawBlock = match[0];
    const blockStart = match.index;
    const trimmed = rawBlock.trim();
    if (trimmed.length > 0) {
      const leadingWs = rawBlock.indexOf(trimmed);
      let cursor = 0;
      while (cursor < trimmed.length) {
        let sliceEnd = Math.min(trimmed.length, cursor + maxChunkChars);
        // Leave a surrogate pair (such as an emoji) that straddles the limit for the next chunk.
        if ((trimmed.codePointAt(sliceEnd - 1) ?? 0) > 0xffff) {
          sliceEnd -= 1;
        }
        const piece = trimmed.slice(cursor, sliceEnd).trim();
        if (piece.length > 0) {
          const pieceOffset = trimmed.indexOf(piece, cursor);
          const charStart = blockStart + leadingWs + pieceOffset;
          chunks.push({
            passageIndex: chunks.length,
            content: piece,
            charStart,
            charEnd: charStart + piece.length,
          });
        }
        cursor = sliceEnd;
      }
    }
    match = regex.exec(content);
  }

  if (chunks.length === 0 && content.length > 0) {
    chunks.push({
      passageIndex: 0,
      content: content.trim() || content,
      charStart: 0,
      charEnd: content.length,
    });
  }
  return chunks;
}

export interface IndexRevisionPassagesParams {
  workspaceId: string;
  projectId: string;
  documentId: string;
  revisionId: string;
  sourceLocator: string;
  content: string;
  embedder?: EmbeddingProvider;
}

export async function indexRevisionPassages(
  tx: SqlExecutor,
  params: IndexRevisionPassagesParams,
): Promise<number> {
  const embedder = params.embedder ?? resolveEmbeddingProvider().provider;
  const chunks = chunkDocumentContent(params.content);

  if (chunks.length > MAX_PASSAGES_PER_REVISION) {
    throw new ValidationError(
      `Document splits into too many passages (${chunks.length}, maximum ${MAX_PASSAGES_PER_REVISION})`,
    );
  }

  const vectors: string[] = [];
  for (const chunk of chunks) {
    // Array literals, because unnest() would flatten a two-dimensional array parameter.
    vectors.push(`{${(await embedder.embed(chunk.content)).join(",")}}`);
  }

  // One statement for the whole revision: a round trip per passage stalls every other request.
  await tx.query(
    `INSERT INTO document_passages
       (id, workspace_id, project_id, document_id, revision_id, passage_index, passage_locator,
        content, char_start, char_end, embedding_version, embedding_vector)
     SELECT p.id, $1, $2, $3, $4, p.passage_index, p.passage_locator,
            p.content, p.char_start, p.char_end, $5, p.embedding_vector::double precision[]
     FROM unnest($6::text[], $7::int[], $8::text[], $9::text[], $10::int[], $11::int[], $12::text[])
       AS p(id, passage_index, passage_locator, content, char_start, char_end, embedding_vector)`,
    [
      params.workspaceId,
      params.projectId,
      params.documentId,
      params.revisionId,
      embedder.version,
      chunks.map(() => `psg-${randomUUID()}`),
      chunks.map((chunk) => chunk.passageIndex),
      chunks.map((chunk) => `${params.sourceLocator}#p=${chunk.passageIndex}`),
      chunks.map((chunk) => chunk.content),
      chunks.map((chunk) => chunk.charStart),
      chunks.map((chunk) => chunk.charEnd),
      vectors,
    ],
  );

  return chunks.length;
}

function computeLexicalScore(query: string, passageContent: string, title: string): number {
  const queryNorm = query.toLowerCase().normalize("NFKC").trim();
  const haystack = `${title}\n${passageContent}`.toLowerCase().normalize("NFKC");
  if (!queryNorm) return 0;

  if (haystack.includes(queryNorm)) {
    return 1;
  }

  const queryTokens = Array.from(new Set(tokenizeForSearch(queryNorm)));
  if (queryTokens.length === 0) return 0;

  let matched = 0;
  for (const token of queryTokens) {
    if (haystack.includes(token)) matched += 1;
  }
  return Number((matched / queryTokens.length).toFixed(4));
}

function computeCosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number(Math.max(0, Math.min(1, raw)).toFixed(4));
}

interface PassageSearchRow {
  passage_id: string;
  document_id: string;
  revision_id: string;
  project_id: string;
  title: string;
  revision_number: number;
  passage_index: number;
  source_locator: string;
  passage_locator: string;
  content: string;
  char_start: number;
  char_end: number;
  embedding_version: string;
  embedding_vector: number[];
  created_at: Date | string;
}

export interface SearchDocumentPassagesOptions {
  query: string;
  documentId?: string;
  limit?: number;
  asOf?: string;
  /**
   * Vector/hybrid search is disabled by default in G4 per docs/VERSIONS.md:325-327
   * until embedding benchmarks and data-policy confirmation complete in Phase 5.
   */
  enableVectorSearch?: boolean;
  embedder?: EmbeddingProvider;
}

export async function searchDocumentPassages(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  options: SearchDocumentPassagesOptions,
): Promise<DocumentSearchResponse> {
  const query = options.query.trim();
  if (!query) {
    throw new ValidationError("Search query must not be empty");
  }
  const limit = Math.max(1, Math.min(50, options.limit ?? 10));
  const useVector = options.enableVectorSearch === true;
  const embedder = options.embedder ?? resolveEmbeddingProvider().provider;
  const queryVector = useVector ? await embedder.embed(query) : null;

  return withUserContext(db, userId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const params: unknown[] = [projectId];
    let filter = "p.project_id = $1 AND r.status = 'active'";
    if (options.documentId) {
      params.push(options.documentId.trim());
      filter += ` AND p.document_id = $${params.length}`;
    }
    if (options.asOf) {
      params.push(options.asOf);
      filter += ` AND r.created_at <= $${params.length}::timestamptz`;
    }

    const result = await tx.query<PassageSearchRow>(
      `SELECT p.id AS passage_id, p.document_id, p.revision_id, p.project_id, d.title,
              r.revision_number, p.passage_index, r.source_locator, p.passage_locator,
              p.content, p.char_start, p.char_end, p.embedding_version, p.embedding_vector,
              p.created_at
       FROM document_passages p
       JOIN document_revisions r ON r.id = p.revision_id AND r.project_id = p.project_id
       JOIN documents d ON d.id = p.document_id AND d.project_id = p.project_id
       WHERE ${filter}`,
      params,
    );

    const scored: DocumentPassageHit[] = [];
    for (const row of result.rows) {
      const lexicalScore = computeLexicalScore(query, row.content, row.title);
      const vectorScore =
        useVector && queryVector && row.embedding_version === embedder.version
          ? computeCosineSimilarity(queryVector, row.embedding_vector)
          : 0;
      if (useVector) {
        if (lexicalScore === 0 && vectorScore < 0.25) continue;
      } else if (lexicalScore === 0) {
        continue;
      }

      const hybridScore = useVector
        ? Number((0.6 * lexicalScore + 0.4 * vectorScore).toFixed(4))
        : lexicalScore;
      scored.push(
        DocumentPassageHitSchema.parse({
          passageId: row.passage_id,
          documentId: row.document_id,
          revisionId: row.revision_id,
          projectId: row.project_id,
          title: row.title,
          revisionNumber: row.revision_number,
          passageIndex: row.passage_index,
          sourceLocator: row.source_locator,
          passageLocator: row.passage_locator,
          snippet: row.content,
          charStart: row.char_start,
          charEnd: row.char_end,
          embeddingVersion: row.embedding_version,
          lexicalScore,
          vectorScore,
          hybridScore,
          createdAt:
            row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        }),
      );
    }

    scored.sort((a, b) => {
      if (b.hybridScore !== a.hybridScore) return b.hybridScore - a.hybridScore;
      if (b.revisionNumber !== a.revisionNumber) return b.revisionNumber - a.revisionNumber;
      return a.passageIndex - b.passageIndex;
    });

    return DocumentSearchResponseSchema.parse({
      projectId,
      query,
      embeddingVersion: useVector ? embedder.version : "lexical-only",
      searchMode: useVector ? "hybrid" : "lexical",
      hits: scored.slice(0, limit),
    });
  });
}
