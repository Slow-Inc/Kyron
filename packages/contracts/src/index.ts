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

export const AdapterStatusSchema = z.enum(["available", "coming_soon"]);

export const ProviderCatalogEntrySchema = z.object({
  provider: ProviderIdSchema,
  label: z.string().min(1),
  supportedCapabilities: z.array(IntegrationCapabilitySchema).min(1),
  adapterStatus: AdapterStatusSchema,
});

export const PROVIDER_CATALOG: readonly z.infer<typeof ProviderCatalogEntrySchema>[] = [
  {
    provider: "discord",
    label: "Discord",
    supportedCapabilities: ["chat_qa", "meeting_capture"],
    adapterStatus: "available",
  },
  {
    provider: "github",
    label: "GitHub",
    supportedCapabilities: ["repo_sync"],
    adapterStatus: "available",
  },
  {
    provider: "google_calendar",
    label: "Google Calendar",
    supportedCapabilities: ["calendar_scheduling"],
    adapterStatus: "available",
  },
  {
    provider: "teams",
    label: "Microsoft Teams",
    supportedCapabilities: ["chat_qa", "meeting_capture"],
    adapterStatus: "coming_soon",
  },
  {
    provider: "slack",
    label: "Slack",
    supportedCapabilities: ["chat_qa"],
    adapterStatus: "coming_soon",
  },
  {
    provider: "outlook",
    label: "Microsoft Outlook",
    supportedCapabilities: ["calendar_scheduling"],
    adapterStatus: "coming_soon",
  },
  {
    provider: "gitlab",
    label: "GitLab",
    supportedCapabilities: ["repo_sync"],
    adapterStatus: "coming_soon",
  },
] as const;

/** A Discord account is linked with a code instead, which proves who owns it. */
export const LinkIdentityRequestSchema = z.object({
  provider: ProviderIdSchema.exclude(["discord"]),
  externalId: z.string().trim().min(1),
});

/** An account that a person linked. Only a proven one lets them act through that service. */
export const LinkedIdentitySchema = z.object({
  provider: ProviderIdSchema,
  externalId: z.string().min(1),
  verified: z.boolean(),
});

/** Whether a service is really connected on this server, answers with sample data, or is off. */
export const ServiceModeSchema = z.enum(["live", "sample", "off"]);
export const ConnectionsSchema = z.object({
  assistant: ServiceModeSchema,
  discordBot: z.enum(["online", "offline", "off"]),
  github: ServiceModeSchema,
  googleCalendar: ServiceModeSchema,
  /** The data is lost when the API stops. */
  temporaryData: z.boolean(),
});

export const DiscordLinkCodeSchema = z.object({
  code: z.string().min(1),
  expiresAt: z.string().datetime(),
});

export const DiscordChannelBindingSchema = z.object({
  guildId: z.string().min(1),
  channelId: z.string().min(1),
  channelName: z.string().min(1),
});

export const UpsertIntegrationRequestSchema = z.object({
  provider: ProviderIdSchema,
  capabilities: z.array(IntegrationCapabilitySchema).min(1),
  status: IntegrationStatusSchema.default("connected"),
  config: z.record(z.string(), z.unknown()).default({}),
});

export const ProjectIntegrationSchema = z.object({
  id: z.string().min(1),
  provider: ProviderIdSchema,
  capabilities: z.array(IntegrationCapabilitySchema).min(1),
  status: IntegrationStatusSchema,
  config: z.record(z.string(), z.unknown()),
});

export const AccessibleProjectSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  summary: z.string(),
  role: ProjectRoleSchema,
  integrations: z.array(ProjectIntegrationSchema),
});

export const FeatureStatusSchema = z.enum([
  "planned",
  "in_progress",
  "in_review",
  "done",
  "blocked",
]);

export const TaskStatusSchema = z.enum(["todo", "in_progress", "done", "blocked"]);

export const FeatureSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  ownerId: z.string().min(1).nullable(),
  status: FeatureStatusSchema,
  version: z.number().int().min(1),
});

export const TaskSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  featureId: z.string().min(1),
  parentTaskId: z.string().min(1).nullable(),
  title: z.string().min(1),
  ownerId: z.string().min(1).nullable(),
  status: TaskStatusSchema,
  weight: z.number().int().min(1).max(100).default(1),
  version: z.number().int().min(1),
});

export const CreateFeatureRequestSchema = z.object({
  title: z.string().trim().min(1),
  description: z.string().default(""),
  ownerId: z.string().trim().min(1).nullable().optional(),
  status: FeatureStatusSchema.default("planned"),
});

export const UpdateFeatureRequestSchema = z.object({
  version: z.number().int().min(1),
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  ownerId: z.string().trim().min(1).nullable().optional(),
  status: FeatureStatusSchema.optional(),
});

export const CreateTaskRequestSchema = z.object({
  featureId: z.string().trim().min(1),
  parentTaskId: z.string().trim().min(1).nullable().optional(),
  title: z.string().trim().min(1),
  ownerId: z.string().trim().min(1).nullable().optional(),
  status: TaskStatusSchema.default("todo"),
  weight: z.number().int().min(1).max(100).default(1),
});

export const UpdateTaskRequestSchema = z.object({
  version: z.number().int().min(1),
  featureId: z.string().trim().min(1).optional(),
  parentTaskId: z.string().trim().min(1).nullable().optional(),
  title: z.string().trim().min(1).optional(),
  ownerId: z.string().trim().min(1).nullable().optional(),
  status: TaskStatusSchema.optional(),
  weight: z.number().int().min(1).max(100).optional(),
});

/** How the API's 409 starts when a save is based on an old version of an item. */
export const STALE_ITEM = "Stale";

/** The other services that people can sign in with, by the names that Supabase uses. */
export const SIGN_IN_PROVIDER_IDS = ["google", "azure", "github", "discord"] as const;
export type SignInProviderId = (typeof SIGN_IN_PROVIDER_IDS)[number];

/** The longest name that a person can give when they register. */
export const MAX_DISPLAY_NAME_LENGTH = 80;

/** The version that the reader saw before deleting an item. */
export const DeleteItemQuerySchema = z
  .object({ version: z.coerce.number().int().positive() })
  .strict();

/** The same for a feature or a task, with how many tasks go with it. */
export const DeleteWorkItemQuerySchema = DeleteItemQuerySchema.extend({
  // An empty text would count as 0 tasks with z.coerce.
  tasks: z.string().regex(/^\d+$/).transform(Number),
});

export const ApiEnvironmentSchema = z.enum(["development", "staging", "production"]);
export const HttpMethodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export const ApiEndpointPlanSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  featureId: z.string().min(1).nullable(),
  method: HttpMethodSchema,
  path: z.string().startsWith("/"),
  environment: ApiEnvironmentSchema,
  ownerId: z.string().min(1).nullable(),
  readiness: ReadinessStateSchema,
  version: z.number().int().min(1),
});

export const CreateApiPlanRequestSchema = z.object({
  featureId: z.string().trim().min(1).nullable().optional(),
  method: HttpMethodSchema,
  path: z.string().trim().startsWith("/"),
  environment: ApiEnvironmentSchema,
  ownerId: z.string().trim().min(1).nullable().optional(),
  readiness: ReadinessStateSchema.default("unknown"),
});

export const UpdateApiPlanRequestSchema = z.object({
  version: z.number().int().min(1),
  featureId: z.string().trim().min(1).nullable().optional(),
  method: HttpMethodSchema.optional(),
  path: z.string().trim().startsWith("/").optional(),
  environment: ApiEnvironmentSchema.optional(),
  ownerId: z.string().trim().min(1).nullable().optional(),
  readiness: ReadinessStateSchema.optional(),
});

export const AuditEntityTypeSchema = z.enum(["feature", "task", "api_plan"]);
export const AuditActionSchema = z.enum(["created", "updated", "deleted"]);
export const OutboxStatusSchema = z.enum(["pending", "processing", "delivered", "failed"]);

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  eventId: z.string().min(1),
  projectId: z.string().min(1),
  actorUserId: z.string().min(1),
  entityType: AuditEntityTypeSchema,
  entityId: z.string().min(1),
  action: AuditActionSchema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string().min(1),
});

export const OutboxEventSchema = z.object({
  id: z.string().min(1),
  eventId: z.string().min(1),
  projectId: z.string().min(1),
  topic: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatusSchema,
  attempts: z.number().int().min(0),
});

export const GitHubRepoBindingStatusSchema = z.enum(["active", "revoked"]);

export const GitHubRepoBindingSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  installationId: z.string().min(1),
  repositoryId: z.string().min(1),
  fullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  accessMode: z.literal("read_only"),
  status: GitHubRepoBindingStatusSchema,
});

export const BindGitHubRepoRequestSchema = z.object({
  /** The name is enough. IDs only make sure that it is still the same repository. */
  installationId: z.string().trim().min(1).optional(),
  repositoryId: z.string().trim().min(1).optional(),
  fullName: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be owner/repo"),
});

export const GitHubActivityKindSchema = z.enum(["pr", "issue", "commit"]);
export const GitHubSyncStatusSchema = z.enum(["idle", "syncing", "fresh", "stale"]);

export const GitHubActivityItemSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  repositoryId: z.string().min(1),
  kind: GitHubActivityKindSchema,
  externalId: z.string().min(1),
  number: z.number().int().nullable(),
  title: z.string().min(1),
  state: z.string().min(1),
  author: z.string().min(1),
  url: z.string().url(),
  sourceUpdatedAt: z.string().min(1),
  syncedAt: z.string().min(1),
});

export const GitHubSyncCursorSchema = z.object({
  repositoryId: z.string().min(1),
  kind: GitHubActivityKindSchema,
  nextPage: z.number().int().min(1),
  status: GitHubSyncStatusSchema,
  lastSyncedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});

export const ReadinessStageSchema = z.enum([
  "draft",
  "open",
  "merged",
  "implemented",
  "verified",
  "deployed",
]);

export const ReadinessSourceTypeSchema = z.enum([
  "github_pr",
  "ci_check",
  "deployment",
  "manual_verification",
]);

export const ReadinessEvidenceSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  apiPlanId: z.string().min(1),
  environment: ApiEnvironmentSchema,
  stage: ReadinessStageSchema,
  sourceType: ReadinessSourceTypeSchema,
  sourceRef: z.string().min(1),
  notes: z.string(),
  observedAt: z.string().min(1),
});

export const RecordReadinessEvidenceRequestSchema = z.object({
  environment: ApiEnvironmentSchema,
  stage: ReadinessStageSchema,
  sourceType: ReadinessSourceTypeSchema,
  sourceRef: z.string().trim().min(1),
  notes: z.string().default(""),
  observedAt: z.string().datetime().optional(),
});

export const ProgressScopeSchema = z.enum(["all_tasks", "top_level_only"]);
export const ProgressUncertaintySchema = z.enum(["zero_denominator", "stale_sync", "no_sync_yet"]);

export const FeatureProgressProjectionSchema = z.object({
  featureId: z.string().min(1),
  title: z.string().min(1),
  status: FeatureStatusSchema,
  ownerId: z.string().min(1).nullable(),
  completedTasks: z.number().int().min(0),
  totalTasks: z.number().int().min(0),
  progressPercent: z.number().int().min(0).max(100).nullable(),
  uncertainties: z.array(ProgressUncertaintySchema),
  inputs: z.object({
    taskIds: z.array(z.string()),
    completedTaskIds: z.array(z.string()),
    excludedSubtaskCount: z.number().int().min(0),
  }),
});

export const ProjectProgressProjectionSchema = z.object({
  projectId: z.string().min(1),
  scope: ProgressScopeSchema,
  completedTasks: z.number().int().min(0),
  totalTasks: z.number().int().min(0),
  progressPercent: z.number().int().min(0).max(100).nullable(),
  uncertainties: z.array(ProgressUncertaintySchema),
  freshness: z.object({
    status: GitHubSyncStatusSchema,
    isStale: z.boolean(),
    lastSyncedAt: z.string().nullable(),
  }),
  features: z.array(FeatureProgressProjectionSchema),
});

export const AllowedDocumentMimeSchema = z.enum([
  "text/markdown",
  "text/plain",
  "application/json",
  "application/pdf",
]);

export const DocumentRevisionStatusSchema = z.enum(["active", "revoked"]);

export const DocumentRevisionSchema = z.object({
  id: z.string().min(1),
  documentId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  revisionNumber: z.number().int().min(1),
  filename: z.string().min(1),
  mimeType: AllowedDocumentMimeSchema,
  sizeBytes: z.number().int().min(1),
  sha256: z.string().length(64),
  sourceLocator: z.string().min(1),
  content: z.string(),
  status: DocumentRevisionStatusSchema,
  uploadedBy: z.string().min(1),
  createdAt: z.string().min(1),
});

export const UploadDocumentRevisionRequestSchema = z.object({
  documentId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1),
  filename: z.string().trim().min(1),
  mimeType: z.string().trim().min(1),
  content: z.string(),
});

export const DecisionStatusSchema = z.enum(["draft", "confirmed", "superseded"]);

export const DecisionRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  decisionKey: z.string().min(1),
  revisionNumber: z.number().int().min(1),
  title: z.string().min(1),
  decision: z.string().min(1),
  rationale: z.string().min(1),
  alternatives: z.array(z.string()),
  sourceLocators: z.array(z.string()),
  status: DecisionStatusSchema,
  reviewerId: z.string().min(1).nullable(),
  /** Only in lists of decisions. */
  reviewerName: z.string().optional(),
  effectiveAt: z.string().nullable(),
  supersededById: z.string().min(1).nullable(),
  supersededAt: z.string().nullable(),
  createdBy: z.string().min(1),
  createdAt: z.string().min(1),
});

export const CreateDecisionDraftRequestSchema = z.object({
  decisionKey: z.string().trim().min(1),
  title: z.string().trim().min(1),
  decision: z.string().trim().min(1),
  rationale: z.string().trim().min(1),
  alternatives: z.array(z.string().trim().min(1)).default([]),
  sourceLocators: z.array(z.string().trim().min(1)).default([]),
});

export const ConfirmDecisionRequestSchema = z.object({
  reviewerId: z.string().trim().min(1),
  effectiveAt: z.string().datetime({ offset: true }).optional(),
  sourceLocators: z.array(z.string().trim().min(1)).optional(),
});

export const SupersedeDecisionRequestSchema = z.object({
  title: z.string().trim().min(1),
  decision: z.string().trim().min(1),
  rationale: z.string().trim().min(1),
  alternatives: z.array(z.string().trim().min(1)).default([]),
  sourceLocators: z.array(z.string().trim().min(1)).min(1),
  reviewerId: z.string().trim().min(1),
  effectiveAt: z.string().datetime({ offset: true }).optional(),
});

export const DocumentPassageHitSchema = z.object({
  passageId: z.string().min(1),
  documentId: z.string().min(1),
  revisionId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  revisionNumber: z.number().int().min(1),
  passageIndex: z.number().int().min(0),
  sourceLocator: z.string().min(1),
  passageLocator: z.string().min(1),
  snippet: z.string().min(1),
  charStart: z.number().int().min(0),
  charEnd: z.number().int().min(1),
  embeddingVersion: z.string().min(1),
  lexicalScore: z.number().min(0).max(1),
  vectorScore: z.number().min(0).max(1),
  hybridScore: z.number().min(0).max(1),
  createdAt: z.string().min(1),
});

export const DocumentSearchResponseSchema = z.object({
  projectId: z.string().min(1),
  query: z.string().min(1),
  embeddingVersion: z.string().min(1),
  searchMode: z.enum(["lexical", "hybrid"]),
  hits: z.array(DocumentPassageHitSchema),
});

export const ALLOWED_GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.freebusy",
  "https://www.googleapis.com/auth/calendar.events",
] as const;

export const CalendarConnectionStatusSchema = z.enum(["connected", "revoked"]);

export const CalendarConnectionSummarySchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  provider: z.enum(["google_calendar", "outlook_calendar"]),
  accountEmail: z.string().email(),
  scopes: z.array(z.string().min(1)),
  status: CalendarConnectionStatusSchema,
  connectedAt: z.string().min(1),
  revokedAt: z.string().nullable(),
});

export const ConnectGoogleCalendarRequestSchema = z.object({
  accountEmail: z.string().email(),
  scopes: z.array(z.string().trim().min(1)).min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.string().datetime().optional(),
});

/** What Google sends back after the person gave permission. */
export const FinishGoogleConsentRequestSchema = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().min(1).max(256),
});

export const FindMutualAvailabilityRequestSchema = z.object({
  participantIds: z.array(z.string().trim().min(1)).min(1),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  durationMinutes: z.number().int().min(15).max(240),
  stepMinutes: z.number().int().min(15).max(60).default(30),
  participantTimeZones: z.record(z.string(), z.string().trim().min(1)).default({}),
  workStartHour: z.number().int().min(0).max(23).default(9),
  workEndHour: z.number().int().min(1).max(24).default(17),
});

export const ParticipantAvailabilityStatusSchema = z.object({
  userId: z.string().min(1),
  status: z.enum(["available_checked", "disconnected", "provider_error"]),
  reason: z.string().optional(),
});

export const LocalSlotViewSchema = z.object({
  timeZone: z.string().min(1),
  startLocal: z.string().min(1),
  endLocal: z.string().min(1),
});

export const MutualSlotSchema = z.object({
  start: z.string().datetime(),
  end: z.string().datetime(),
  localViews: z.record(z.string(), LocalSlotViewSchema),
});

export const MutualAvailabilityResponseSchema = z.object({
  projectId: z.string().min(1),
  durationMinutes: z.number().int().min(15),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  complete: z.boolean(),
  unavailableParticipants: z.array(z.string()),
  participants: z.array(ParticipantAvailabilityStatusSchema),
  slots: z.array(MutualSlotSchema),
});

export const SchedulingRequestStatusSchema = z.enum([
  "pending",
  "approved",
  "discuss",
  "declined",
  "booked",
  "expired",
  "conflict",
]);

/** The names that people see on the web and on Discord cards. */
export const SCHEDULING_STATUS_LABELS: Record<
  z.infer<typeof SchedulingRequestStatusSchema>,
  string
> = {
  pending: "รอตอบรับ",
  approved: "ตอบรับครบแล้ว รอจอง",
  discuss: "ขอคุยเพิ่ม",
  declined: "ปฏิเสธ",
  booked: "จองแล้ว",
  expired: "หมดเวลาตอบ",
  conflict: "เวลาชนกัน",
};

/** The states that end a round of answers without a meeting. */
export const NEEDS_NEW_TIME: readonly z.infer<typeof SchedulingRequestStatusSchema>[] = [
  "discuss",
  "declined",
  "conflict",
  "expired",
];

/** The status now. Nothing changes a request by itself when its last day to answer passes. */
export function currentSchedulingStatus(
  request: { status: z.infer<typeof SchedulingRequestStatusSchema>; expiresAt: string },
  now: number = Date.now(),
): z.infer<typeof SchedulingRequestStatusSchema> {
  const isOpen = request.status === "pending" || request.status === "approved";
  return isOpen && now > Date.parse(request.expiresAt) ? "expired" : request.status;
}

export const SchedulingResponseActionSchema = z.enum(["accept", "discuss", "decline"]);

export const SchedulingResponseSchema = z.object({
  id: z.string().min(1),
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  actorUserId: z.string().min(1),
  requestVersion: z.number().int().min(1),
  action: SchedulingResponseActionSchema,
  reason: z.string().nullable(),
  createdAt: z.string().min(1),
});

export const SchedulingRequestSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  organizerId: z.string().min(1),
  title: z.string().min(1),
  slotStart: z.string().datetime(),
  slotEnd: z.string().datetime(),
  participantIds: z.array(z.string().min(1)).min(1),
  status: SchedulingRequestStatusSchema,
  version: z.number().int().min(1),
  expiresAt: z.string().datetime(),
  bookingKey: z.string().min(1),
  externalEventId: z.string().nullable(),
  responses: z.array(SchedulingResponseSchema),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const CreateSchedulingRequestSchema = z.object({
  title: z.string().trim().min(1),
  slotStart: z.string().datetime(),
  slotEnd: z.string().datetime(),
  participantIds: z.array(z.string().trim().min(1)).min(1),
  expiresAt: z.string().datetime(),
});

export const RescheduleRequestSchema = CreateSchedulingRequestSchema.pick({
  slotStart: true,
  slotEnd: true,
  expiresAt: true,
}).extend({ expectedVersion: z.number().int().min(1) });

export const RespondSchedulingCardRequestSchema = z.object({
  action: SchedulingResponseActionSchema,
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().optional(),
  idempotencyKey: z.string().trim().min(1).optional(),
});

export const SchedulingDeliveryChannelSchema = z.enum(["web_inbox", "discord_card", "email"]);

export const DeliverSchedulingCardsRequestSchema = z.object({
  channels: z.array(SchedulingDeliveryChannelSchema).min(1).optional(),
});

export const SchedulingDeliveryStatusSchema = z.enum(["pending", "delivered", "failed"]);

export const SchedulingDeliveryRecordSchema = z.object({
  id: z.string().min(1),
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  recipientUserId: z.string().min(1),
  channel: SchedulingDeliveryChannelSchema,
  requestVersion: z.number().int().min(1),
  deliveryKey: z.string().min(1),
  externalMessageId: z.string().nullable(),
  status: SchedulingDeliveryStatusSchema,
  attempts: z.number().int().min(0),
  lastError: z.string().nullable(),
  deliveredAt: z.string().nullable(),
});

export const SchedulingInboxItemSchema = z.object({
  requestId: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  organizerId: z.string().min(1),
  slotStart: z.string().datetime(),
  slotEnd: z.string().datetime(),
  status: SchedulingRequestStatusSchema,
  version: z.number().int().min(1),
  expiresAt: z.string().datetime(),
  externalEventId: z.string().nullable(),
  role: z.enum(["organizer", "participant"]),
  myResponse: SchedulingResponseSchema.nullable(),
  needsAction: z.boolean(),
  deliveries: z.array(SchedulingDeliveryRecordSchema),
});

export const MyWorkTaskItemSchema = z.object({
  taskId: z.string().min(1),
  projectId: z.string().min(1),
  featureId: z.string().min(1),
  parentTaskId: z.string().min(1).nullable(),
  title: z.string().min(1),
  status: TaskStatusSchema,
  weight: z.number().int().min(1).max(100),
  countedInTotal: z.boolean(),
  excludedReason: z.enum(["subtasks_counted"]).nullable(),
});

export const MyWorkProjectionSchema = z.object({
  userId: z.string().min(1),
  projectId: z.string().min(1).nullable(),
  assignedTaskCount: z.number().int().min(0),
  countedTaskCount: z.number().int().min(0),
  excludedParentCount: z.number().int().min(0),
  totalWeight: z.number().int().min(0),
  completedWeight: z.number().int().min(0),
  progressPercent: z.number().int().min(0).max(100).nullable(),
  tasks: z.array(MyWorkTaskItemSchema),
  ownedFeatures: z.array(FeatureSchema),
  ownedApiPlans: z.array(ApiEndpointPlanSchema),
});

export const TeamMemberSummarySchema = z.object({
  userId: z.string().min(1),
  email: z.string().email(),
  displayName: z.string().min(1),
  role: ProjectRoleSchema,
  status: z.enum(["active", "revoked"]),
  revokedAt: z.string().nullable(),
});

export const AssignTeamMemberRequestSchema = z.strictObject({
  userId: z.string().trim().min(1),
  role: ProjectRoleSchema,
});

/** An email in the one form in which KYRON saves it. */
export const EmailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const AddTeamMemberRequestSchema = z.strictObject({
  email: EmailSchema,
  role: ProjectRoleSchema,
});

/** Changes the role of an account, or adds a person by email. */
export const SaveTeamMemberRequestSchema = z.union([
  AssignTeamMemberRequestSchema,
  AddTeamMemberRequestSchema,
]);

export const IntegrationHealthStatusSchema = z.enum([
  "healthy",
  "degraded",
  "disconnected",
  "revoked",
]);

export const IntegrationHealthItemSchema = z.object({
  provider: ProviderIdSchema,
  status: IntegrationHealthStatusSchema,
  detail: z.string().min(1),
  lastObservedAt: z.string().nullable(),
  capabilities: z.array(IntegrationCapabilitySchema),
});

export const TeamAdminOverviewSchema = z.object({
  projectId: z.string().min(1),
  members: z.array(TeamMemberSummarySchema),
  integrationHealth: z.array(IntegrationHealthItemSchema),
});

export const MeetingSourceKindSchema = z.enum(["live_capture", "manual_import"]);
export const MeetingCaptureStateSchema = z.enum([
  "awaiting_consent",
  "capturing",
  "blocked_revalidation",
  "finalized",
  "aborted",
]);
export const MeetingConsentEventTypeSchema = z.enum([
  "grant",
  "refuse",
  "withdraw",
  "member_joined",
  "reconnected",
]);
export const TranscriptLanguageSchema = z.enum(["th", "en", "mixed"]);
export const MeetingMinutesStatusSchema = z.enum([
  "draft",
  "published",
  "rejected",
  "retracted",
  "expired",
]);

export const CreateMeetingSessionRequestSchema = z.object({
  title: z.string().trim().min(1),
  purpose: z.string().trim().min(1),
  audience: z.string().trim().min(1),
  retentionDays: z.number().int().min(1).max(365),
  stopControl: z.string().trim().min(1),
  sourceKind: MeetingSourceKindSchema.default("live_capture"),
  expectedParticipantIds: z.array(z.string().trim().min(1)).min(1),
});

export const RecordMeetingConsentRequestSchema = z.object({
  eventType: MeetingConsentEventTypeSchema,
  reason: z.string().trim().optional(),
  targetUserId: z.string().trim().min(1).optional(),
});

export const MeetingTrackInputSchema = z.object({
  speakerUserId: z.string().trim().min(1),
  startOffsetMs: z.number().int().min(0),
  endOffsetMs: z.number().int().min(1),
  gapBeforeMs: z.number().int().min(0).default(0),
});

export const FinalizeMeetingTracksRequestSchema = z.object({
  tracks: z.array(MeetingTrackInputSchema).min(1),
});

export const IngestTranscriptSegmentSchema = z.object({
  segmentKey: z.string().trim().min(1),
  language: TranscriptLanguageSchema,
  speakerUserId: z.string().trim().min(1).nullable().optional(),
  speakerUncertain: z.boolean().default(false),
  startOffsetMs: z.number().int().min(0),
  endOffsetMs: z.number().int().min(1),
  text: z.string().trim().min(1),
  idempotencyKey: z.string().trim().min(1),
});

export const CorrectTranscriptSegmentRequestSchema = z.object({
  segmentKey: z.string().trim().min(1),
  language: TranscriptLanguageSchema.optional(),
  speakerUserId: z.string().trim().min(1).nullable().optional(),
  speakerUncertain: z.boolean().optional(),
  text: z.string().trim().min(1),
});

export const MinutesProposalSchema = z.object({
  decisionKey: z.string().trim().min(1),
  title: z.string().trim().min(1),
  proposal: z.string().trim().min(1),
  rationale: z.string().trim().min(1),
  sourceLocators: z.array(z.string().trim().min(1)).default([]),
});

export const DraftMeetingMinutesRequestSchema = z.object({
  summary: z.string().trim().min(1),
  proposals: z.array(MinutesProposalSchema).default([]),
  linkedDocumentLocators: z.array(z.string().trim().min(1)).default([]),
  linkedSegmentIds: z.array(z.string().trim().min(1)).default([]),
  expiresAt: z.string().datetime().optional(),
});

export const ReviewMeetingMinutesRequestSchema = z.object({
  action: z.enum(["publish", "reject", "retract", "expire"]),
  reviewerId: z.string().trim().min(1),
});

export const MeetingSessionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  hostUserId: z.string().min(1),
  title: z.string().min(1),
  purpose: z.string().min(1),
  audience: z.string().min(1),
  retentionDays: z.number().int().min(1),
  stopControl: z.string().min(1),
  sourceKind: MeetingSourceKindSchema,
  expectedParticipantIds: z.array(z.string().min(1)),
  consentRound: z.number().int().min(1),
  captureState: MeetingCaptureStateSchema,
  blockReason: z.string().nullable(),
  consentedUserIds: z.array(z.string()),
  createdAt: z.string().min(1),
});

export const MeetingTrackSchema = z.object({
  id: z.string().min(1),
  meetingId: z.string().min(1),
  speakerUserId: z.string().min(1),
  consentRound: z.number().int().min(1),
  startOffsetMs: z.number().int().min(0),
  endOffsetMs: z.number().int().min(1),
  gapBeforeMs: z.number().int().min(0),
  status: z.enum(["finalized", "discarded"]),
});

export const TranscriptSegmentSchema = z.object({
  id: z.string().min(1),
  meetingId: z.string().min(1),
  segmentKey: z.string().min(1),
  revisionNumber: z.number().int().min(1),
  language: TranscriptLanguageSchema,
  speakerUserId: z.string().nullable(),
  speakerUncertain: z.boolean(),
  startOffsetMs: z.number().int().min(0),
  endOffsetMs: z.number().int().min(1),
  text: z.string().min(1),
  createdAt: z.string().min(1),
});

export const MeetingMinutesSchema = z.object({
  id: z.string().min(1),
  meetingId: z.string().min(1),
  projectId: z.string().min(1),
  revisionNumber: z.number().int().min(1),
  summary: z.string().min(1),
  proposals: z.array(
    MinutesProposalSchema.extend({
      status: z.enum(["draft_decision_created", "uncited_proposal"]),
      draftDecisionId: z.string().nullable(),
    }),
  ),
  linkedDocumentLocators: z.array(z.string()),
  linkedSegmentIds: z.array(z.string()),
  linkedDecisionIds: z.array(z.string()),
  status: MeetingMinutesStatusSchema,
  reviewerId: z.string().nullable(),
  publishedDocumentRevisionId: z.string().nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string().min(1),
});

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
export type AdapterStatus = z.infer<typeof AdapterStatusSchema>;
export type ProviderCatalogEntry = z.infer<typeof ProviderCatalogEntrySchema>;
export type LinkedIdentity = z.infer<typeof LinkedIdentitySchema>;
export type ServiceMode = z.infer<typeof ServiceModeSchema>;
export type Connections = z.infer<typeof ConnectionsSchema>;
export type LinkIdentityRequest = z.infer<typeof LinkIdentityRequestSchema>;
export type DiscordLinkCode = z.infer<typeof DiscordLinkCodeSchema>;
export type DiscordChannelBinding = z.infer<typeof DiscordChannelBindingSchema>;
export type UpsertIntegrationRequest = z.infer<typeof UpsertIntegrationRequestSchema>;
export type ProjectIntegration = z.infer<typeof ProjectIntegrationSchema>;
export type AccessibleProject = z.infer<typeof AccessibleProjectSchema>;
export type FeatureStatus = z.infer<typeof FeatureStatusSchema>;
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type Feature = z.infer<typeof FeatureSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type CreateFeatureRequest = z.infer<typeof CreateFeatureRequestSchema>;
export type UpdateFeatureRequest = z.infer<typeof UpdateFeatureRequestSchema>;
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;
export type DeleteItemQuery = z.infer<typeof DeleteItemQuerySchema>;
export type DeleteWorkItemQuery = z.infer<typeof DeleteWorkItemQuerySchema>;
export type ApiEnvironment = z.infer<typeof ApiEnvironmentSchema>;
export type HttpMethod = z.infer<typeof HttpMethodSchema>;
export type ApiEndpointPlan = z.infer<typeof ApiEndpointPlanSchema>;
export type CreateApiPlanRequest = z.infer<typeof CreateApiPlanRequestSchema>;
export type UpdateApiPlanRequest = z.infer<typeof UpdateApiPlanRequestSchema>;
export type AuditEntityType = z.infer<typeof AuditEntityTypeSchema>;
export type AuditAction = z.infer<typeof AuditActionSchema>;
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;
export type AuditEvent = z.infer<typeof AuditEventSchema>;
export type OutboxEvent = z.infer<typeof OutboxEventSchema>;
export type GitHubRepoBindingStatus = z.infer<typeof GitHubRepoBindingStatusSchema>;
export type GitHubRepoBinding = z.infer<typeof GitHubRepoBindingSchema>;
export type BindGitHubRepoRequest = z.infer<typeof BindGitHubRepoRequestSchema>;
export type GitHubActivityKind = z.infer<typeof GitHubActivityKindSchema>;
export type GitHubSyncStatus = z.infer<typeof GitHubSyncStatusSchema>;
export type GitHubActivityItem = z.infer<typeof GitHubActivityItemSchema>;
export type GitHubSyncCursor = z.infer<typeof GitHubSyncCursorSchema>;
export type ReadinessStage = z.infer<typeof ReadinessStageSchema>;
export type ReadinessSourceType = z.infer<typeof ReadinessSourceTypeSchema>;
export type ReadinessEvidence = z.infer<typeof ReadinessEvidenceSchema>;
export type RecordReadinessEvidenceRequest = z.infer<typeof RecordReadinessEvidenceRequestSchema>;
export type ProgressScope = z.infer<typeof ProgressScopeSchema>;
export type ProgressUncertainty = z.infer<typeof ProgressUncertaintySchema>;
export type FeatureProgressProjection = z.infer<typeof FeatureProgressProjectionSchema>;
export type ProjectProgressProjection = z.infer<typeof ProjectProgressProjectionSchema>;
export type AllowedDocumentMime = z.infer<typeof AllowedDocumentMimeSchema>;
export type DocumentRevisionStatus = z.infer<typeof DocumentRevisionStatusSchema>;
export type DocumentRevision = z.infer<typeof DocumentRevisionSchema>;
export type UploadDocumentRevisionRequest = z.infer<typeof UploadDocumentRevisionRequestSchema>;
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;
export type CreateDecisionDraftRequest = z.infer<typeof CreateDecisionDraftRequestSchema>;
export type ConfirmDecisionRequest = z.infer<typeof ConfirmDecisionRequestSchema>;
export type SupersedeDecisionRequest = z.infer<typeof SupersedeDecisionRequestSchema>;
export type DocumentPassageHit = z.infer<typeof DocumentPassageHitSchema>;
export type DocumentSearchResponse = z.infer<typeof DocumentSearchResponseSchema>;
export type CalendarConnectionStatus = z.infer<typeof CalendarConnectionStatusSchema>;
export type CalendarConnectionSummary = z.infer<typeof CalendarConnectionSummarySchema>;
export type ConnectGoogleCalendarRequest = z.infer<typeof ConnectGoogleCalendarRequestSchema>;
export type FindMutualAvailabilityRequest = z.infer<typeof FindMutualAvailabilityRequestSchema>;
export type ParticipantAvailabilityStatus = z.infer<typeof ParticipantAvailabilityStatusSchema>;
export type LocalSlotView = z.infer<typeof LocalSlotViewSchema>;
export type MutualSlot = z.infer<typeof MutualSlotSchema>;
export type MutualAvailabilityResponse = z.infer<typeof MutualAvailabilityResponseSchema>;
export type SchedulingRequestStatus = z.infer<typeof SchedulingRequestStatusSchema>;
export type SchedulingResponseAction = z.infer<typeof SchedulingResponseActionSchema>;
export type SchedulingResponseRecord = z.infer<typeof SchedulingResponseSchema>;
export type SchedulingRequestRecord = z.infer<typeof SchedulingRequestSchema>;
export type CreateSchedulingRequest = z.infer<typeof CreateSchedulingRequestSchema>;
export type RescheduleRequest = z.infer<typeof RescheduleRequestSchema>;
export type RespondSchedulingCardRequest = z.infer<typeof RespondSchedulingCardRequestSchema>;
export type SchedulingDeliveryChannel = z.infer<typeof SchedulingDeliveryChannelSchema>;
export type SchedulingDeliveryStatus = z.infer<typeof SchedulingDeliveryStatusSchema>;
export type SchedulingDeliveryRecord = z.infer<typeof SchedulingDeliveryRecordSchema>;
export type SchedulingInboxItem = z.infer<typeof SchedulingInboxItemSchema>;
export type MyWorkTaskItem = z.infer<typeof MyWorkTaskItemSchema>;
export type MyWorkProjection = z.infer<typeof MyWorkProjectionSchema>;
export type TeamMemberSummary = z.infer<typeof TeamMemberSummarySchema>;
export type AssignTeamMemberRequest = z.infer<typeof AssignTeamMemberRequestSchema>;
export type AddTeamMemberRequest = z.infer<typeof AddTeamMemberRequestSchema>;
export type IntegrationHealthStatus = z.infer<typeof IntegrationHealthStatusSchema>;
export type IntegrationHealthItem = z.infer<typeof IntegrationHealthItemSchema>;
export type TeamAdminOverview = z.infer<typeof TeamAdminOverviewSchema>;
export type MeetingSourceKind = z.infer<typeof MeetingSourceKindSchema>;
export type MeetingCaptureState = z.infer<typeof MeetingCaptureStateSchema>;
export type MeetingConsentEventType = z.infer<typeof MeetingConsentEventTypeSchema>;
export type TranscriptLanguage = z.infer<typeof TranscriptLanguageSchema>;
export type MeetingMinutesStatus = z.infer<typeof MeetingMinutesStatusSchema>;
export type CreateMeetingSessionRequest = z.infer<typeof CreateMeetingSessionRequestSchema>;
export type RecordMeetingConsentRequest = z.infer<typeof RecordMeetingConsentRequestSchema>;
export type FinalizeMeetingTracksRequest = z.infer<typeof FinalizeMeetingTracksRequestSchema>;
export type IngestTranscriptSegment = z.infer<typeof IngestTranscriptSegmentSchema>;
export type CorrectTranscriptSegmentRequest = z.infer<typeof CorrectTranscriptSegmentRequestSchema>;
export type DraftMeetingMinutesRequest = z.infer<typeof DraftMeetingMinutesRequestSchema>;
export type ReviewMeetingMinutesRequest = z.infer<typeof ReviewMeetingMinutesRequestSchema>;
export type MeetingSession = z.infer<typeof MeetingSessionSchema>;
export type MeetingTrack = z.infer<typeof MeetingTrackSchema>;
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;
export type MeetingMinutes = z.infer<typeof MeetingMinutesSchema>;
export type SeededProject = z.infer<typeof SeededProjectSchema>;
export type SeededWorkspace = z.infer<typeof SeededWorkspaceSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
