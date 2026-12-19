import { z } from "zod";

export const ReadinessStateSchema = z.enum(["ready", "pending_checks", "blocked", "unknown"]);

export const ProviderIdSchema = z.enum([
  "discord",
  "teams",
  "slack",
  "github",
  "gitlab",
  "google_calendar",
  "outlook",
]);

export const IntegrationCapabilitySchema = z.enum([
  "chat_qa",
  "repo_sync",
  "calendar_scheduling",
  "meeting_capture",
]);

export const IntegrationStatusSchema = z.enum(["connected", "disconnected", "revoked", "error"]);

export const ProjectRoleSchema = z.enum(["owner", "maintainer", "member", "viewer"]);

export const SeededProjectSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  summary: z.string().min(1),
  owner: z.string().min(1),
  progressPercent: z.number().int().min(0).max(100),
  completedTasks: z.number().int().min(0),
  totalTasks: z.number().int().min(0),
  readiness: ReadinessStateSchema,
  pendingChecks: z.array(z.string().min(1)),
  observedAt: z.string().datetime(),
});

export const SeededWorkspaceSchema = z.object({
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  mode: z.literal("seeded"),
  generatedAt: z.string().datetime(),
  projects: z.array(SeededProjectSchema).min(1),
});

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("kyron-api"),
  mode: z.literal("seeded"),
  env: z.enum(["development", "test", "production"]),
  timestamp: z.string().datetime(),
});

export type ReadinessState = z.infer<typeof ReadinessStateSchema>;
export type ProviderId = z.infer<typeof ProviderIdSchema>;
export type IntegrationCapability = z.infer<typeof IntegrationCapabilitySchema>;
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;
export type ProjectRole = z.infer<typeof ProjectRoleSchema>;
export type SeededProject = z.infer<typeof SeededProjectSchema>;
export type SeededWorkspace = z.infer<typeof SeededWorkspaceSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
