import { randomUUID } from "node:crypto";
import {
  type AccessibleProject,
  AccessibleProjectSchema,
  type LinkedIdentity,
  type LinkIdentityRequest,
  PROVIDER_CATALOG,
  type ProjectIntegration,
  type ProviderId,
  type UpsertIntegrationRequest,
} from "@kyron/contracts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";

export class AccessDeniedError extends Error {
  constructor(message = "Access denied") {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export async function linkUserIdentity(
  db: SqlExecutor,
  userId: string,
  input: LinkIdentityRequest,
): Promise<{ id: string; provider: ProviderId; externalId: string }> {
  const id = `ident-${randomUUID()}`;
  try {
    return await withUserContext(db, userId, async (tx) => {
      const result = await tx.query<{ id: string; provider: ProviderId; external_id: string }>(
        `INSERT INTO user_identities (id, user_id, provider, external_id)
         VALUES ($1, $2, $3, $4)
         RETURNING id, provider, external_id`,
        [id, userId, input.provider, input.externalId],
      );
      const row = result.rows[0];
      if (!row) throw new AccessDeniedError("Unable to link identity");
      return { id: row.id, provider: row.provider, externalId: row.external_id };
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (/unique|duplicate/i.test(message)) {
      throw new ConflictError("External identity is already linked");
    }
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Cannot link identity for another user");
    }
    throw error;
  }
}

export async function listUserIdentities(
  db: SqlExecutor,
  userId: string,
): Promise<LinkedIdentity[]> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<LinkedIdentity>(
      `SELECT provider, external_id AS "externalId", verified_at IS NOT NULL AS verified
       FROM user_identities
       WHERE user_id = $1
       ORDER BY provider, external_id`,
      [userId],
    );
    return result.rows;
  });
}

export async function unlinkUserIdentity(
  db: SqlExecutor,
  userId: string,
  provider: ProviderId,
  externalId: string,
): Promise<boolean> {
  return withUserContext(db, userId, async (tx) => {
    const result = await tx.query<{ id: string }>(
      `DELETE FROM user_identities
       WHERE user_id = $1 AND provider = $2 AND external_id = $3
       RETURNING id`,
      [userId, provider, externalId],
    );
    return result.rows.length > 0;
  });
}

export async function resolveUserByIdentity(
  db: SqlExecutor,
  provider: ProviderId,
  externalId: string,
): Promise<{ id: string; email: string; displayName: string } | null> {
  return withUserContext(db, null, async (tx) => {
    const result = await tx.query<{ id: string; email: string; display_name: string }>(
      `SELECT id, email, display_name FROM kyron_resolve_user_by_identity($1, $2)`,
      [provider, externalId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { id: row.id, email: row.email, displayName: row.display_name };
  });
}

export async function findUserByEmail(
  db: SqlExecutor,
  email: string,
): Promise<{ id: string; email: string; displayName: string } | null> {
  const result = await db.query<{ id: string; email: string; display_name: string }>(
    // The database allows emails that differ only in capital letters. The oldest account wins.
    `SELECT id, email, display_name FROM users WHERE lower(email) = lower($1)
     ORDER BY created_at, id
     LIMIT 1`,
    [email],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { id: row.id, email: row.email, displayName: row.display_name };
}

/**
 * Finds the account of an email, or makes one with the email in lower case. Only for an email that
 * its owner has confirmed, or that a manager has typed: whoever confirms the email later gets this
 * account. The database itself keeps apart emails that differ only in capital letters, so every new
 * account has to be made here.
 */
export async function findOrCreateUser(
  tx: SqlExecutor,
  typedEmail: string,
): Promise<{ id: string; email: string; displayName: string }> {
  const email = typedEmail.trim().toLowerCase();
  const existing = await findUserByEmail(tx, email);
  if (existing) return existing;
  // Another request may make the same account now. Then this one waits for it and uses it.
  await tx.query(
    `INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING`,
    [`user-${randomUUID()}`, email, placeholderName(email)],
  );
  const user = await findUserByEmail(tx, email);
  if (!user) throw new Error("The new account was not found");
  return user;
}

const placeholderName = (email: string) => email.replace(/@.*$/, "");

/** The account of somebody who has proven an email, with the name that they gave if it has none. */
export async function openUserAccount(
  db: SqlExecutor,
  email: string,
  displayName: string,
): Promise<{ id: string; email: string; displayName: string }> {
  const user = await findOrCreateUser(db, email);
  if (!displayName || user.displayName !== placeholderName(user.email)) return user;
  const { rows } = await db.query<{ display_name: string }>(
    "UPDATE users SET display_name = $1 WHERE id = $2 AND display_name = $3 RETURNING display_name",
    [displayName, user.id, user.displayName],
  );
  // Another sign-in may have given the name first. Then that one stays.
  if (!rows[0]) return (await findUserByEmail(db, email)) ?? user;
  return { ...user, displayName: rows[0].display_name };
}

/**
 * True only when there is at least one person and all of them are in the project. The actor must be
 * in the project too, because only its members can see who else is.
 */
export async function areProjectMembers(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  userIds: readonly string[],
): Promise<boolean> {
  if (userIds.length === 0) return false;
  return withUserContext(db, actorUserId, async (tx) => {
    const result = await tx.query(
      `SELECT person.id
       FROM unnest($1::text[]) AS person(id)
       WHERE NOT EXISTS (
         SELECT 1 FROM project_memberships m
         WHERE m.project_id = $2 AND m.user_id = person.id AND m.revoked_at IS NULL
       )
       LIMIT 1`,
      [[...userIds], projectId],
    );
    return result.rows.length === 0;
  });
}

export async function listAccessibleProjects(
  db: SqlExecutor,
  userId: string,
): Promise<AccessibleProject[]> {
  return withUserContext(db, userId, async (tx) => {
    const projectRows = await tx.query<{
      id: string;
      workspace_id: string;
      slug: string;
      name: string;
      summary: string;
      role: string;
    }>(
      `SELECT p.id, p.workspace_id, p.slug, p.name, p.summary, pm.role
       FROM projects p
       JOIN project_memberships pm
         ON pm.project_id = p.id
        AND pm.user_id = kyron_current_user_id()
        AND pm.revoked_at IS NULL
       ORDER BY p.slug`,
    );

    if (projectRows.rows.length === 0) return [];

    const integrationRows = await tx.query<{
      id: string;
      project_id: string;
      provider: string;
      capabilities: string[];
      status: string;
      config: Record<string, unknown>;
    }>(
      `SELECT id, project_id, provider, capabilities, status, config
       FROM integrations
       ORDER BY provider`,
    );

    const byProject = new Map<string, ProjectIntegration[]>();
    for (const row of integrationRows.rows) {
      const list = byProject.get(row.project_id) ?? [];
      list.push({
        id: row.id,
        provider: row.provider as ProviderId,
        capabilities: row.capabilities as ProjectIntegration["capabilities"],
        status: row.status as ProjectIntegration["status"],
        config: row.config,
      });
      byProject.set(row.project_id, list);
    }

    return projectRows.rows.map((row) =>
      AccessibleProjectSchema.parse({
        id: row.id,
        workspaceId: row.workspace_id,
        slug: row.slug,
        name: row.name,
        summary: row.summary,
        role: row.role,
        integrations: byProject.get(row.id) ?? [],
      }),
    );
  });
}

export async function upsertProjectIntegration(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: UpsertIntegrationRequest,
): Promise<ProjectIntegration> {
  const catalogEntry = PROVIDER_CATALOG.find((entry) => entry.provider === input.provider);
  if (!catalogEntry) {
    throw new ValidationError(`Unknown provider: ${input.provider}`);
  }
  if (catalogEntry.adapterStatus !== "available") {
    throw new ValidationError(
      `Provider ${input.provider} is not available yet (adapterStatus: ${catalogEntry.adapterStatus})`,
    );
  }
  const unsupported = input.capabilities.filter(
    (capability) => !catalogEntry.supportedCapabilities.includes(capability),
  );
  if (unsupported.length > 0) {
    throw new ValidationError(
      `Provider ${input.provider} does not support capabilities: ${unsupported.join(", ")}`,
    );
  }

  try {
    return await withUserContext(db, userId, async (tx) => {
      const projectResult = await tx.query<{ workspace_id: string }>(
        `SELECT workspace_id FROM projects WHERE id = $1`,
        [projectId],
      );
      const project = projectResult.rows[0];
      if (!project) {
        throw new AccessDeniedError("Project not found or not accessible");
      }

      const id = `int-${randomUUID()}`;
      const result = await tx.query<{
        id: string;
        provider: ProviderId;
        capabilities: ProjectIntegration["capabilities"];
        status: ProjectIntegration["status"];
        config: Record<string, unknown>;
      }>(
        `INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (project_id, provider) DO UPDATE
           SET capabilities = EXCLUDED.capabilities,
               status = EXCLUDED.status,
               config = EXCLUDED.config,
               updated_at = now()
         RETURNING id, provider, capabilities, status, config`,
        [
          id,
          project.workspace_id,
          projectId,
          input.provider,
          input.capabilities,
          input.status,
          JSON.stringify(input.config),
        ],
      );

      const row = result.rows[0];
      if (!row) throw new AccessDeniedError("Unable to save integration");
      return row;
    });
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError || error instanceof ValidationError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Only project owners or maintainers can manage integrations");
    }
    throw error;
  }
}
