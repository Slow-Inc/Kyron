import { GitHubActivityKindSchema, ProgressScopeSchema } from "@kyron/contracts";
import {
  AccessDeniedError,
  getApiPlanReadiness,
  getConfirmedDecisionsAsOf,
  getProjectProgressProjection,
  listGitHubActivity,
  type SqlExecutor,
  searchDocumentPassages,
} from "@kyron/database";
import type { GrantStore } from "@kyron/opencode-client";
import { z } from "zod";

export const MCP_TOOL_NAMES = [
  "kyron_project_get_progress",
  "kyron_api_get_readiness",
  "kyron_github_list_activity",
  "kyron_decisions_get_history",
  "kyron_knowledge_search",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

const ProgressInputSchema = z.strictObject({
  projectId: z.string().trim().min(1),
  scope: ProgressScopeSchema.optional(),
});

const ReadinessInputSchema = z.strictObject({
  projectId: z.string().trim().min(1),
  apiPlanId: z.string().trim().min(1),
});

const ActivityInputSchema = z.strictObject({
  projectId: z.string().trim().min(1),
  kind: GitHubActivityKindSchema.optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const DecisionsHistoryInputSchema = z.strictObject({
  projectId: z.string().trim().min(1),
  decisionKey: z.string().trim().min(1).optional(),
  asOf: z.string().datetime({ offset: true }).optional(),
});

const KnowledgeSearchInputSchema = z.strictObject({
  projectId: z.string().trim().min(1),
  query: z.string().trim().min(1),
  documentId: z.string().trim().min(1).optional(),
  asOf: z.string().datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const GITHUB_KINDS = { pr: "PR", issue: "Issue", commit: "Commit" } as const;
const GITHUB_STATES = new Map([
  ["open", "เปิดอยู่"],
  ["closed", "ปิดแล้ว"],
  ["merged", "merge แล้ว"],
]);

export interface ToolCitation {
  id: string;
  /** What the source is and its state, in words for the reader of an answer. */
  label: string;
  url: string;
  observedAt: string;
}

export interface McpToolSuccess<T = unknown> {
  ok: true;
  tool: McpToolName;
  observedAt: string;
  data: T;
  citations: ToolCitation[];
}

export type McpErrorCode =
  "unknown_tool" | "unauthorized_grant" | "invalid_arguments" | "forbidden_scope" | "access_denied";

export interface McpToolFailure {
  ok: false;
  code: McpErrorCode;
  message: string;
}

export type McpToolResponse<T = unknown> = McpToolSuccess<T> | McpToolFailure;

export class KyronMcpGateway {
  private readonly db: SqlExecutor;
  private readonly grants: GrantStore;

  constructor(db: SqlExecutor, grants: GrantStore) {
    this.db = db;
    this.grants = grants;
  }

  async callTool(grantToken: string, toolName: string, rawArgs: unknown): Promise<McpToolResponse> {
    if (!MCP_TOOL_NAMES.includes(toolName as McpToolName)) {
      return { ok: false, code: "unknown_tool", message: `Tool not allowed: ${toolName}` };
    }

    const grantCheck = this.grants.consumeToolCall(grantToken);
    if (!grantCheck.ok) {
      return {
        ok: false,
        code: "unauthorized_grant",
        message: `Grant rejected (${grantCheck.reason})`,
      };
    }

    const { actorUserId, projectId: grantedProjectId } = grantCheck.scope;
    const nowIso = new Date().toISOString();

    try {
      if (toolName === "kyron_project_get_progress") {
        const parsed = ProgressInputSchema.safeParse(rawArgs);
        if (!parsed.success) {
          return {
            ok: false,
            code: "invalid_arguments",
            message: "Invalid progress tool selector",
          };
        }
        if (parsed.data.projectId !== grantedProjectId) {
          return {
            ok: false,
            code: "forbidden_scope",
            message: "Requested projectId is outside grant scope",
          };
        }
        const projection = await getProjectProgressProjection(
          this.db,
          actorUserId,
          parsed.data.projectId,
          { scope: parsed.data.scope },
        );
        const citations: ToolCitation[] = projection.features.map((feature) => ({
          id: `feature:${feature.featureId}`,
          label: `${feature.title} · ${
            feature.totalTasks
              ? `เสร็จ ${feature.completedTasks} จาก ${feature.totalTasks} งาน`
              : "ยังไม่มีงานย่อย"
          }`,
          url: `kyron://projects/${projection.projectId}/features/${feature.featureId}`,
          observedAt: projection.freshness.lastSyncedAt ?? nowIso,
        }));
        return {
          ok: true,
          tool: "kyron_project_get_progress",
          observedAt: projection.freshness.lastSyncedAt ?? nowIso,
          data: projection,
          citations,
        };
      }

      if (toolName === "kyron_api_get_readiness") {
        const parsed = ReadinessInputSchema.safeParse(rawArgs);
        if (!parsed.success) {
          return {
            ok: false,
            code: "invalid_arguments",
            message: "Invalid readiness tool selector",
          };
        }
        if (parsed.data.projectId !== grantedProjectId) {
          return {
            ok: false,
            code: "forbidden_scope",
            message: "Requested projectId is outside grant scope",
          };
        }
        const report = await getApiPlanReadiness(
          this.db,
          actorUserId,
          parsed.data.projectId,
          parsed.data.apiPlanId,
        );
        const citations: ToolCitation[] = Object.values(report.byEnvironment).flatMap((envReport) =>
          envReport.evidence.map((ev) => ({
            id: `evidence:${ev.id}`,
            label: `${report.method} ${report.path} [${ev.environment}:${ev.stage}]`,
            url: ev.sourceRef,
            observedAt: ev.observedAt,
          })),
        );
        return {
          ok: true,
          tool: "kyron_api_get_readiness",
          observedAt: nowIso,
          data: report,
          citations,
        };
      }

      if (toolName === "kyron_github_list_activity") {
        const parsed = ActivityInputSchema.safeParse(rawArgs);
        if (!parsed.success) {
          return {
            ok: false,
            code: "invalid_arguments",
            message: "Invalid activity tool selector",
          };
        }
        if (parsed.data.projectId !== grantedProjectId) {
          return {
            ok: false,
            code: "forbidden_scope",
            message: "Requested projectId is outside grant scope",
          };
        }
        const feed = await listGitHubActivity(this.db, actorUserId, parsed.data.projectId, {
          kind: parsed.data.kind,
          page: 1,
          pageSize: parsed.data.limit ?? 10,
        });
        const citations: ToolCitation[] = feed.items.map((item) => ({
          id: `github:${item.externalId}`,
          label: `${GITHUB_KINDS[item.kind]} ${item.number ? `#${item.number} ` : ""}${item.title} · ${GITHUB_STATES.get(item.state) ?? item.state}`,
          url: item.url,
          observedAt: item.sourceUpdatedAt,
        }));
        return {
          ok: true,
          tool: "kyron_github_list_activity",
          observedAt: feed.freshness.lastSyncedAt ?? nowIso,
          data: feed,
          citations,
        };
      }

      if (toolName === "kyron_decisions_get_history") {
        const parsed = DecisionsHistoryInputSchema.safeParse(rawArgs);
        if (!parsed.success) {
          return {
            ok: false,
            code: "invalid_arguments",
            message: "Invalid decision history tool selector",
          };
        }
        if (parsed.data.projectId !== grantedProjectId) {
          return {
            ok: false,
            code: "forbidden_scope",
            message: "Requested projectId is outside grant scope",
          };
        }
        const timeline = await getConfirmedDecisionsAsOf(
          this.db,
          actorUserId,
          parsed.data.projectId,
          {
            decisionKey: parsed.data.decisionKey,
            asOf: parsed.data.asOf,
          },
        );
        const citations: ToolCitation[] = timeline.applicable.map((record) => ({
          id: `decision:${record.decisionKey}:r${record.revisionNumber}`,
          label: `${record.title} · รุ่น ${record.revisionNumber} ${
            record.reviewerName ? `ยืนยันโดย ${record.reviewerName}` : "ยืนยันแล้ว"
          }${record.status === "superseded" ? " (ถูกแทนที่แล้ว)" : ""}`,
          url:
            record.sourceLocators[0] ??
            `kyron://projects/${record.projectId}/decisions/${record.id}`,
          observedAt: record.effectiveAt ?? record.createdAt,
        }));
        return {
          ok: true,
          tool: "kyron_decisions_get_history",
          observedAt: nowIso,
          data: timeline,
          citations,
        };
      }

      const parsed = KnowledgeSearchInputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          ok: false,
          code: "invalid_arguments",
          message: "Invalid knowledge search tool selector",
        };
      }
      if (parsed.data.projectId !== grantedProjectId) {
        return {
          ok: false,
          code: "forbidden_scope",
          message: "Requested projectId is outside grant scope",
        };
      }
      const searchResult = await searchDocumentPassages(
        this.db,
        actorUserId,
        parsed.data.projectId,
        {
          query: parsed.data.query,
          documentId: parsed.data.documentId,
          asOf: parsed.data.asOf,
          limit: parsed.data.limit ?? 5,
        },
      );
      const citations: ToolCitation[] = searchResult.hits.map((hit) => ({
        id: `passage:${hit.documentId}:r${hit.revisionNumber}:p${hit.passageIndex}`,
        label: `${hit.title} · รุ่น ${hit.revisionNumber} ส่วนที่ ${hit.passageIndex + 1}`,
        url: hit.passageLocator,
        observedAt: hit.createdAt,
      }));
      return {
        ok: true,
        tool: "kyron_knowledge_search",
        observedAt: nowIso,
        data: searchResult,
        citations,
      };
    } catch (error) {
      if (error instanceof AccessDeniedError) {
        return { ok: false, code: "access_denied", message: error.message };
      }
      throw error;
    }
  }
}
