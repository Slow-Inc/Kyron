import { createHash, randomUUID } from "node:crypto";
import {
  AllowedDocumentMimeSchema,
  type DocumentRevision,
  DocumentRevisionSchema,
  type UploadDocumentRevisionRequest,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, ValidationError } from "./access.ts";
import { type EmbeddingProvider, indexRevisionPassages } from "./document-search.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { requireProjectEditor } from "./project-helpers.ts";

const MAX_DOCUMENT_BYTES = 512 * 1024;
const ALLOWED_EXTENSIONS = new Set([".md", ".txt", ".json", ".pdf"]);

interface DocumentRevisionRow {
  id: string;
  document_id: string;
  project_id: string;
  title: string;
  revision_number: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  source_locator: string;
  content: string;
  status: string;
  uploaded_by: string;
  created_at: Date | string;
}

function mapRevision(row: DocumentRevisionRow): DocumentRevision {
  return DocumentRevisionSchema.parse({
    id: row.id,
    documentId: row.document_id,
    projectId: row.project_id,
    title: row.title,
    revisionNumber: row.revision_number,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    sourceLocator: row.source_locator,
    content: row.content,
    status: row.status,
    uploadedBy: row.uploaded_by,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  });
}

export function validateSafeDocumentUpload(input: UploadDocumentRevisionRequest): {
  mimeType: DocumentRevision["mimeType"];
  sizeBytes: number;
  sha256: string;
} {
  const filename = input.filename.trim();
  if (
    !filename ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0")
  ) {
    throw new ValidationError("Unsafe filename detected");
  }

  const dotIdx = filename.lastIndexOf(".");
  const ext = dotIdx >= 0 ? filename.slice(dotIdx).toLowerCase() : "";
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new ValidationError(`File extension not allowed: ${ext || "(none)"}`);
  }

  const parsedMime = AllowedDocumentMimeSchema.safeParse(input.mimeType);
  if (!parsedMime.success) {
    throw new ValidationError(`MIME type not allowed: ${input.mimeType}`);
  }

  const bytes = Buffer.from(input.content, "utf8");
  if (bytes.length === 0) {
    throw new ValidationError("Document content must not be empty");
  }
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    throw new ValidationError("Document exceeds maximum allowed size (512 KiB)");
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { mimeType: parsedMime.data, sizeBytes: bytes.length, sha256 };
}

export async function uploadDocumentRevisionInTx(
  tx: SqlExecutor,
  userId: string,
  projectId: string,
  input: UploadDocumentRevisionRequest,
  embedder?: EmbeddingProvider,
): Promise<DocumentRevision> {
  const checked = validateSafeDocumentUpload(input);
  await requireProjectEditor(tx, projectId);
  const projRes = await tx.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM projects WHERE id = $1`,
    [projectId],
  );
  const project = projRes.rows[0];
  if (!project) throw new AccessDeniedError("Project not found or not accessible");

  let documentId = input.documentId;
  let title = input.title;
  if (documentId) {
    const existingDoc = await tx.query<{ id: string; title: string }>(
      `SELECT id, title FROM documents WHERE id = $1 AND project_id = $2 FOR UPDATE`,
      [documentId, projectId],
    );
    if (!existingDoc.rows[0]) {
      throw new AccessDeniedError("Document not found in this project");
    }
    title = existingDoc.rows[0].title;
  } else {
    documentId = `doc-${randomUUID()}`;
    await tx.query(
      `INSERT INTO documents (id, workspace_id, project_id, title, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [documentId, project.workspace_id, projectId, title, userId],
    );
  }

  const maxRevRes = await tx.query<{ max_rev: number | null }>(
    `SELECT max(revision_number) AS max_rev
     FROM document_revisions
     WHERE document_id = $1 AND project_id = $2`,
    [documentId, projectId],
  );
  const nextRevision = (maxRevRes.rows[0]?.max_rev ?? 0) + 1;
  const revisionId = `rev-${randomUUID()}`;
  const sourceLocator = `kyron://projects/${projectId}/documents/${documentId}/revisions/${nextRevision}`;

  const inserted = await tx.query<Omit<DocumentRevisionRow, "title">>(
    `INSERT INTO document_revisions
       (id, workspace_id, project_id, document_id, revision_number, filename, mime_type, size_bytes, sha256, source_locator, content, status, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', $12)
     RETURNING id, document_id, project_id, revision_number, filename, mime_type, size_bytes, sha256, source_locator, content, status, uploaded_by, created_at`,
    [
      revisionId,
      project.workspace_id,
      projectId,
      documentId,
      nextRevision,
      input.filename.trim(),
      checked.mimeType,
      checked.sizeBytes,
      checked.sha256,
      sourceLocator,
      input.content,
      userId,
    ],
  );

  const row = inserted.rows[0];
  if (!row) throw new AccessDeniedError("Unable to store document revision");
  await indexRevisionPassages(tx, {
    workspaceId: project.workspace_id,
    projectId,
    documentId,
    revisionId,
    sourceLocator,
    content: input.content,
    embedder,
  });
  return mapRevision({ ...row, title });
}

export async function uploadDocumentRevision(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: UploadDocumentRevisionRequest,
  embedder?: EmbeddingProvider,
): Promise<DocumentRevision> {
  validateSafeDocumentUpload(input);
  try {
    return await withUserContext(db, userId, (tx) =>
      uploadDocumentRevisionInTx(tx, userId, projectId, input, embedder),
    );
  } catch (error: unknown) {
    if (
      error instanceof AccessDeniedError ||
      error instanceof ValidationError ||
      error instanceof ConflictError
    ) {
      throw error;
    }
    const pgCode = (error as { code?: string } | null)?.code;
    if (pgCode === "23505") {
      throw new ConflictError("Concurrent document revision conflict; please retry");
    }
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Insufficient permissions to upload document revisions");
    }
    throw error;
  }
}

export async function listDocumentRevisions(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  documentId?: string,
): Promise<DocumentRevision[]> {
  return withUserContext(db, userId, async (tx) => {
    const projRes = await tx.query<{ id: string }>(`SELECT id FROM projects WHERE id = $1`, [
      projectId,
    ]);
    if (projRes.rows.length === 0) {
      throw new AccessDeniedError("Project not found or not accessible");
    }

    const params: unknown[] = [projectId];
    let filter = "r.project_id = $1 AND r.status = 'active'";
    if (documentId) {
      params.push(documentId);
      filter += ` AND r.document_id = $${params.length}`;
    }

    const result = await tx.query<DocumentRevisionRow>(
      `SELECT r.id, r.document_id, r.project_id, d.title, r.revision_number, r.filename,
              r.mime_type, r.size_bytes, r.sha256, r.source_locator, r.content, r.status,
              r.uploaded_by, r.created_at
       FROM document_revisions r
       JOIN documents d ON d.id = r.document_id AND d.project_id = r.project_id
       WHERE ${filter}
       ORDER BY r.created_at ASC, r.revision_number ASC`,
      params,
    );
    return result.rows.map(mapRevision);
  });
}

export async function getDocumentRevision(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  revisionId: string,
): Promise<DocumentRevision> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<DocumentRevisionRow>(
      `SELECT r.id, r.document_id, r.project_id, d.title, r.revision_number, r.filename,
              r.mime_type, r.size_bytes, r.sha256, r.source_locator, r.content, r.status,
              r.uploaded_by, r.created_at
       FROM document_revisions r
       JOIN documents d ON d.id = r.document_id AND d.project_id = r.project_id
       WHERE r.id = $1 AND r.project_id = $2 AND r.status = 'active'`,
      [revisionId, projectId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new AccessDeniedError("Document revision not found, revoked, or not accessible");
    }
    return mapRevision(row);
  });
}

export async function revokeDocumentRevisionInTx(
  tx: SqlExecutor,
  projectId: string,
  revisionId: string,
): Promise<boolean> {
  await requireProjectEditor(tx, projectId);
  const result = await tx.query<{ id: string }>(
    `UPDATE document_revisions
     SET status = 'revoked', revoked_at = now()
     WHERE id = $1 AND project_id = $2 AND status = 'active'
     RETURNING id`,
    [revisionId, projectId],
  );
  return result.rows.length > 0;
}

export async function revokeDocumentRevision(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  revisionId: string,
): Promise<boolean> {
  try {
    return await withUserContext(db, userId, (tx) =>
      revokeDocumentRevisionInTx(tx, projectId, revisionId),
    );
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Insufficient permissions to revoke document revision");
    }
    throw error;
  }
}
