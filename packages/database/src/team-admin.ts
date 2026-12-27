import { randomUUID } from "node:crypto";
import {
  type AddTeamMemberRequest,
  type AssignTeamMemberRequest,
  type IntegrationHealthItem,
  IntegrationHealthItemSchema,
  type IntegrationHealthStatus,
  type ProjectRole,
  type ProviderId,
  type TeamAdminOverview,
  TeamAdminOverviewSchema,
  type TeamMemberSummary,
  TeamMemberSummarySchema,
} from "@kyron/contracts";
import { AccessDeniedError, ConflictError, findOrCreateUser, ValidationError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { lockProject } from "./project-helpers.ts";

interface MemberRow {
  user_id: string;
  email: string;
  display_name: string;
  role: string;
  revoked_at: Date | string | null;
}

function toIsoOrNull(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapMember(row: MemberRow): TeamMemberSummary {
  return TeamMemberSummarySchema.parse({
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.revoked_at === null ? "active" : "revoked",
    revokedAt: toIsoOrNull(row.revoked_at),
  });
}

async function assertProjectManager(
  tx: SqlExecutor,
  projectId: string,
  actorUserId: string,
): Promise<{ workspaceId: string; role: "owner" | "maintainer" }> {
  const projRes = await tx.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM projects WHERE id = $1`,
    [projectId],
  );
  const project = projRes.rows[0];
  if (!project) {
    throw new AccessDeniedError("Project not found or not accessible");
  }

  const roleRes = await tx.query<{ role: string }>(
    `SELECT role
     FROM project_memberships
     WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [projectId, actorUserId],
  );
  const role = roleRes.rows[0]?.role;
  if (role !== "owner" && role !== "maintainer") {
    throw new AccessDeniedError("Only project owners or maintainers can administer the team");
  }

  return { workspaceId: project.workspace_id, role };
}

/**
 * Makes team changes in a project wait for each other, so that two owners changing each other at
 * once cannot both count a spare owner. Checks the actor before locking, so that only managers can
 * hold the lock, and again after, because their role may have changed while waiting.
 */
async function lockTeamAsManager(
  tx: SqlExecutor,
  projectId: string,
  actorUserId: string,
): ReturnType<typeof assertProjectManager> {
  await assertProjectManager(tx, projectId, actorUserId);
  await lockProject(tx, "team", projectId);
  return assertProjectManager(tx, projectId, actorUserId);
}

export async function listTeamAndIntegrationHealth(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
): Promise<TeamAdminOverview> {
  return withUserContext(db, actorUserId, async (tx) => {
    await assertProjectManager(tx, projectId, actorUserId);

    const [membersRes, integrationsRes, bindingsRes, cursorsRes] = await Promise.all([
      tx.query<MemberRow>(
        `SELECT pm.user_id, u.email, u.display_name, pm.role, pm.revoked_at
         FROM project_memberships pm
         JOIN users u ON u.id = pm.user_id
         WHERE pm.project_id = $1
         ORDER BY pm.revoked_at NULLS FIRST, pm.role ASC, u.email ASC`,
        [projectId],
      ),
      tx.query<{
        provider: ProviderId;
        capabilities: string[];
        status: string;
        updated_at: Date | string;
      }>(
        `SELECT provider, capabilities, status, updated_at
         FROM integrations
         WHERE project_id = $1
         ORDER BY provider ASC`,
        [projectId],
      ),
      tx.query<{ status: string; full_name: string }>(
        `SELECT status, full_name FROM github_repo_bindings WHERE project_id = $1`,
        [projectId],
      ),
      tx.query<{ status: string; last_synced_at: Date | string | null }>(
        `SELECT status, last_synced_at FROM github_sync_cursors WHERE project_id = $1`,
        [projectId],
      ),
    ]);

    const integrationHealth: IntegrationHealthItem[] = integrationsRes.rows.map((row) => {
      let healthStatus: IntegrationHealthStatus =
        row.status === "connected"
          ? "healthy"
          : row.status === "error"
            ? "degraded"
            : "disconnected";
      let detail =
        row.status === "connected"
          ? "Connected and active"
          : row.status === "error"
            ? "Integration reported an error"
            : "Disconnected";
      let lastObservedAt = toIsoOrNull(row.updated_at);

      if (row.provider === "github" && row.status === "connected") {
        const activeBindings = bindingsRes.rows.filter((b) => b.status === "active");
        const revokedBindings = bindingsRes.rows.filter((b) => b.status === "revoked");
        const hasStaleOrError = cursorsRes.rows.some(
          (c) => c.status === "stale" || c.status === "error",
        );
        const latestSync = cursorsRes.rows
          .map((c) => toIsoOrNull(c.last_synced_at))
          .filter((v): v is string => v !== null)
          .sort()
          .pop();
        if (latestSync) lastObservedAt = latestSync;

        if (activeBindings.length === 0 && revokedBindings.length > 0) {
          healthStatus = "revoked";
          detail = "All GitHub repository bindings have been revoked";
        } else if (hasStaleOrError) {
          healthStatus = "degraded";
          detail = "GitHub sync cursor is stale or errored";
        } else if (activeBindings.length > 0) {
          healthStatus = "healthy";
          detail = `${activeBindings.length} active read-only repository binding(s)`;
        }
      }

      return IntegrationHealthItemSchema.parse({
        provider: row.provider,
        status: healthStatus,
        detail,
        lastObservedAt,
        capabilities: row.capabilities,
      });
    });

    return TeamAdminOverviewSchema.parse({
      projectId,
      members: membersRes.rows.map(mapMember),
      integrationHealth,
    });
  });
}

function requireOwnerForOwnerRole(actorRole: ProjectRole, role: ProjectRole): void {
  if (role === "owner" && actorRole !== "owner") {
    throw new AccessDeniedError("Only project owners can assign the owner role");
  }
}

/** Gives a person this role in the project, also after their access was removed. */
async function saveMembership(
  tx: SqlExecutor,
  workspaceId: string,
  projectId: string,
  user: { id: string; email: string; displayName: string },
  role: ProjectRole,
): Promise<TeamMemberSummary> {
  const saved = await tx.query<{ role: string; revoked_at: Date | string | null }>(
    `INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role, revoked_at)
     VALUES ($1, $2, $3, $4, $5, NULL)
     ON CONFLICT (project_id, user_id) DO UPDATE
       SET role = EXCLUDED.role,
           revoked_at = NULL
     RETURNING role, revoked_at`,
    [`mem-${randomUUID()}`, workspaceId, projectId, user.id, role],
  );
  const row = saved.rows[0];
  if (!row) throw new AccessDeniedError("Unable to assign project member");
  return mapMember({
    user_id: user.id,
    email: user.email,
    display_name: user.displayName,
    ...row,
  });
}

/** Adds a person by email. Their account is made here when they have none yet. */
export async function addTeamMember(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  input: AddTeamMemberRequest,
): Promise<TeamMemberSummary> {
  return withUserContext(db, actorUserId, async (tx) => {
    const { workspaceId, role: actorRole } = await lockTeamAsManager(tx, projectId, actorUserId);
    requireOwnerForOwnerRole(actorRole, input.role);
    const user = await findOrCreateUser(tx, input.email);
    const active = await tx.query(
      `SELECT 1 FROM project_memberships
       WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [projectId, user.id],
    );
    if (active.rows.length > 0) throw new ConflictError("This person is in the project already");
    return saveMembership(tx, workspaceId, projectId, user, input.role);
  });
}

export async function assignOrUpdateTeamMember(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  input: AssignTeamMemberRequest,
): Promise<TeamMemberSummary> {
  try {
    return await withUserContext(db, actorUserId, async (tx) => {
      const { workspaceId, role: actorRole } = await lockTeamAsManager(tx, projectId, actorUserId);
      requireOwnerForOwnerRole(actorRole, input.role);

      const existingTarget = await tx.query<{ role: string }>(
        `SELECT role FROM project_memberships
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [projectId, input.userId],
      );
      if (existingTarget.rows[0]?.role === "owner" && actorRole !== "owner") {
        throw new AccessDeniedError("Only project owners can modify an existing owner");
      }
      if (existingTarget.rows[0]?.role === "owner" && input.role !== "owner") {
        const ownersCount = await tx.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt
           FROM project_memberships
           WHERE project_id = $1 AND role = 'owner' AND revoked_at IS NULL`,
          [projectId],
        );
        if ((ownersCount.rows[0]?.cnt ?? 0) <= 1) {
          throw new ValidationError("Cannot demote the last active owner of this project");
        }
      }

      const userRes = await tx.query<{ id: string; email: string; display_name: string }>(
        `SELECT id, email, display_name FROM users WHERE id = $1`,
        [input.userId],
      );
      const targetUser = userRes.rows[0];
      if (!targetUser) {
        throw new ValidationError(`User not found: ${input.userId}`);
      }

      const user = {
        id: targetUser.id,
        email: targetUser.email,
        displayName: targetUser.display_name,
      };
      return saveMembership(tx, workspaceId, projectId, user, input.role);
    });
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError || error instanceof ValidationError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Only project owners or maintainers can assign team members");
    }
    throw error;
  }
}

export async function revokeTeamMember(
  db: SqlExecutor,
  actorUserId: string,
  projectId: string,
  targetUserId: string,
): Promise<boolean> {
  try {
    return await withUserContext(db, actorUserId, async (tx) => {
      const { role: actorRole } = await lockTeamAsManager(tx, projectId, actorUserId);

      const targetRes = await tx.query<{ role: string }>(
        `SELECT role FROM project_memberships
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [projectId, targetUserId],
      );
      const target = targetRes.rows[0];
      if (!target) return false;
      if (target.role === "owner" && actorRole !== "owner") {
        throw new AccessDeniedError("Only project owners can revoke an existing owner");
      }

      if (target.role === "owner") {
        const ownersRes = await tx.query<{ user_id: string }>(
          `SELECT user_id FROM project_memberships
           WHERE project_id = $1 AND role = 'owner' AND revoked_at IS NULL`,
          [projectId],
        );
        if (ownersRes.rows.length <= 1) {
          throw new ValidationError("Cannot revoke the last remaining project owner");
        }
      }

      const revoked = await tx.query<{ id: string }>(
        `UPDATE project_memberships
         SET revoked_at = now()
         WHERE project_id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [projectId, targetUserId],
      );
      return revoked.rows.length > 0;
    });
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError || error instanceof ValidationError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Only project owners or maintainers can revoke team members");
    }
    throw error;
  }
}
