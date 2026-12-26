import { randomUUID } from "node:crypto";
import {
  type BindGitHubRepoRequest,
  type GitHubRepoBinding,
  GitHubRepoBindingSchema,
} from "@kyron/contracts";
import { AccessDeniedError } from "./access.ts";
import { type SqlExecutor, withUserContext } from "./migrate.ts";
import { requireProjectManager, requireProjectWorkspace } from "./project-helpers.ts";

/** Checks that the GitHub App may read the repository, and says which one it is. */
export type GitHubInstallationVerifier = (
  input: BindGitHubRepoRequest,
) => Promise<{ approved: boolean; repository?: Required<BindGitHubRepoRequest> }>;

/** The names of all repositories that the GitHub App may read. */
export type GitHubRepositoryLister = () => Promise<string[]>;

interface GitHubBindingRow {
  id: string;
  project_id: string;
  installation_id: string;
  repository_id: string;
  full_name: string;
  access_mode: string;
  status: string;
}

function mapBinding(row: GitHubBindingRow): GitHubRepoBinding {
  return GitHubRepoBindingSchema.parse({
    id: row.id,
    projectId: row.project_id,
    installationId: row.installation_id,
    repositoryId: row.repository_id,
    fullName: row.full_name,
    accessMode: row.access_mode,
    status: row.status,
  });
}

export async function bindGitHubRepository(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  input: BindGitHubRepoRequest,
  verifyInstallation?: GitHubInstallationVerifier,
): Promise<GitHubRepoBinding> {
  // Check project access and manager role BEFORE invoking any external installation verifier.
  await withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    await requireProjectManager(tx, projectId);
  });

  if (!verifyInstallation) {
    throw new AccessDeniedError("GitHub installation verifier is not configured");
  }

  const verification = await verifyInstallation(input);
  const repository = { ...input, ...verification.repository };
  if (!verification.approved || !repository.installationId || !repository.repositoryId) {
    throw new AccessDeniedError("Repository is not approved for this GitHub installation");
  }

  try {
    return await withUserContext(db, userId, async (tx) => {
      const workspaceId = await requireProjectWorkspace(tx, projectId);
      await requireProjectManager(tx, projectId);
      const id = `ghb-${randomUUID()}`;
      const result = await tx.query<GitHubBindingRow>(
        `INSERT INTO github_repo_bindings
           (id, workspace_id, project_id, installation_id, repository_id, full_name, access_mode, status, revoked_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'read_only', 'active', NULL)
         ON CONFLICT (project_id, repository_id) DO UPDATE
           SET installation_id = EXCLUDED.installation_id,
               full_name = EXCLUDED.full_name,
               status = 'active',
               revoked_at = NULL
         RETURNING id, project_id, installation_id, repository_id, full_name, access_mode, status`,
        [
          id,
          workspaceId,
          projectId,
          repository.installationId,
          repository.repositoryId,
          repository.fullName,
        ],
      );

      // Keep ADR 0002 Provider Registry in sync when GitHub repo is bound.
      await tx.query(
        `INSERT INTO integrations (id, workspace_id, project_id, provider, capabilities, status, config)
         VALUES ($1, $2, $3, 'github', ARRAY['repo_sync'], 'connected', $4::jsonb)
         ON CONFLICT (project_id, provider) DO UPDATE
           SET status = 'connected',
               config = EXCLUDED.config,
               updated_at = now()`,
        [
          `int-${randomUUID()}`,
          workspaceId,
          projectId,
          JSON.stringify({ installationId: repository.installationId }),
        ],
      );

      const row = result.rows[0];
      if (!row) throw new AccessDeniedError("Unable to bind repository");
      return mapBinding(row);
    });
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError(
        "Only project owners or maintainers can bind GitHub repositories",
      );
    }
    throw error;
  }
}

/** The names can include private repositories, so only someone who may connect one sees them. */
export async function listAvailableGitHubRepositories(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  listRepositories: GitHubRepositoryLister,
): Promise<string[]> {
  await withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    await requireProjectManager(tx, projectId);
  });
  return listRepositories();
}

export async function listApprovedGitHubRepositories(
  db: SqlExecutor,
  userId: string,
  projectId: string,
): Promise<GitHubRepoBinding[]> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<GitHubBindingRow>(
      `SELECT id, project_id, installation_id, repository_id, full_name, access_mode, status
       FROM github_repo_bindings
       WHERE project_id = $1 AND status = 'active'
       ORDER BY full_name`,
      [projectId],
    );
    return result.rows.map(mapBinding);
  });
}

export async function revokeGitHubRepository(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  bindingId: string,
): Promise<boolean> {
  try {
    return await withUserContext(db, userId, async (tx) => {
      await requireProjectWorkspace(tx, projectId);
      await requireProjectManager(tx, projectId);
      const result = await tx.query<{ id: string }>(
        `UPDATE github_repo_bindings
         SET status = 'revoked', revoked_at = now()
         WHERE id = $1 AND project_id = $2 AND status = 'active'
         RETURNING id`,
        [bindingId, projectId],
      );
      // Keeps the project's GitHub label true once its last repository is gone.
      await tx.query(
        `UPDATE integrations SET status = 'disconnected', updated_at = now()
         WHERE project_id = $1 AND provider = 'github' AND NOT EXISTS (
           SELECT 1 FROM github_repo_bindings WHERE project_id = $1 AND status = 'active'
         )`,
        [projectId],
      );
      return result.rows.length > 0;
    });
  } catch (error: unknown) {
    if (error instanceof AccessDeniedError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/row-level security/i.test(message)) {
      throw new AccessDeniedError("Only project owners or maintainers can revoke GitHub bindings");
    }
    throw error;
  }
}

export async function assertApprovedGitHubRepoAccess(
  db: SqlExecutor,
  userId: string,
  projectId: string,
  repositoryId: string,
): Promise<GitHubRepoBinding> {
  return withUserContext(db, userId, async (tx) => {
    await requireProjectWorkspace(tx, projectId);
    const result = await tx.query<GitHubBindingRow>(
      `SELECT id, project_id, installation_id, repository_id, full_name, access_mode, status
       FROM github_repo_bindings
       WHERE project_id = $1 AND repository_id = $2 AND status = 'active'`,
      [projectId, repositoryId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new AccessDeniedError("Repository access is not approved or has been revoked");
    }
    return mapBinding(row);
  });
}
