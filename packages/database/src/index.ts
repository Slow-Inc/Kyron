export {
  AccessDeniedError,
  areProjectMembers,
  ConflictError,
  findUserByEmail,
  linkUserIdentity,
  listAccessibleProjects,
  listUserIdentities,
  openUserAccount,
  resolveUserByIdentity,
  unlinkUserIdentity,
  upsertProjectIntegration,
  ValidationError,
} from "./access.ts";
export {
  createApiPlan,
  deleteApiPlan,
  getProjectApiPlan,
  listProjectApiPlans,
  updateApiPlan,
} from "./api-plans.ts";
export {
  type ClaimedOutboxEvent,
  deliverPendingOutbox,
  type FailedOutboxEvent,
  FinalDeliveryError,
  listFailedOutboxEvents,
  listProjectAuditEvents,
  type RecordAuditParams,
  recordAuditAndOutbox,
  replayFailedOutboxEvent,
} from "./audit-outbox.ts";
export {
  type BusyTimeBlock,
  type FreeBusyLookupResult,
  type FreeBusyProvider,
  findMutualAvailability,
  intersectMutualSlots,
} from "./availability.ts";
export { type QueueStatus, readQueueStatus, syncDueRepository } from "./background-jobs.ts";
export {
  assertActiveCalendarCredentials,
  type CalendarTokenRefresher,
  CalendarUnavailableError,
  connectGoogleCalendar,
  decryptCalendarTokens,
  encryptCalendarTokens,
  getCalendarConnectionStatus,
  revokeCalendarConnection,
  type StoredCalendarTokens,
  validateMinimalGoogleCalendarScopes,
} from "./calendar-connections.ts";
export {
  confirmDecisionDraft,
  createDecisionDraft,
  type DecisionTimelineResult,
  getConfirmedDecisionsAsOf,
  listProjectDecisions,
  supersedeDecision,
} from "./decisions.ts";
export {
  connectDiscordChannel,
  createDiscordLinkCode,
  type DiscordSchedulingCard,
  disconnectDiscordChannel,
  disconnectProjectDiscordChannel,
  findDiscordChannelProject,
  findDiscordSchedulingCard,
  listProjectDiscordChannels,
  redeemDiscordLinkCode,
  resolveDiscordUsers,
} from "./discord.ts";
export {
  chunkDocumentContent,
  createFixtureLexicalEmbedder,
  type EmbeddingProvider,
  FIXTURE_LEXICAL_EMBEDDER,
  indexRevisionPassages,
  type SearchDocumentPassagesOptions,
  searchDocumentPassages,
  type TextPassageChunk,
} from "./document-search.ts";
export {
  buildDocumentStoragePath,
  createSupabaseDocumentStorage,
  type DocumentBlobStorage,
  type SupabaseDocumentStorageOptions,
} from "./document-storage.ts";
export {
  getDocumentRevision,
  listDocumentRevisions,
  revokeDocumentRevision,
  uploadDocumentRevision,
  validateSafeDocumentUpload,
} from "./documents.ts";
export {
  type EmbeddingGateConfig,
  resolveEmbeddingProvider,
} from "./embedding-gate.ts";
export {
  assertApprovedGitHubRepoAccess,
  bindGitHubRepository,
  type GitHubInstallationVerifier,
  type GitHubRepositoryLister,
  listApprovedGitHubRepositories,
  listAvailableGitHubRepositories,
  revokeGitHubRepository,
} from "./github-bindings.ts";
export {
  type GitHubActivitySourceRecord,
  type GitHubSyncSource,
  type ListGitHubActivityResult,
  listGitHubActivity,
  type SyncRepositoryResult,
  syncGitHubRepository,
} from "./github-sync.ts";
export {
  type ReconcileGitHubWebhookInput,
  type ReconcileGitHubWebhookStatus,
  reconcileGitHubWebhook,
  verifyGitHubWebhookSignature,
} from "./github-webhooks.ts";
export {
  correctTranscriptSegment,
  createMeetingSession,
  draftMeetingMinutes,
  finalizePrivateMeetingTracks,
  handleMeetingSuggestionRequest,
  ingestBilingualTranscriptSegments,
  listProjectMeetingHistory,
  recordMeetingConsentEvent,
  reviewMeetingMinutes,
} from "./meetings.ts";
export {
  applyMigrations,
  rollbackMigrations,
  type SqlExecutor,
  withUserContext,
} from "./migrate.ts";
export { getMyWorkProjection } from "./my-work.ts";
export {
  createPostgresPoolExecutor,
  type ManagedSqlExecutor,
  requiresRemoteSsl,
  resolveSslConfig,
} from "./pg-pool.ts";
export {
  calculateFeatureProgress,
  getProjectProgressProjection,
  type ProgressFeatureInput,
  type ProgressTaskInput,
} from "./progress.ts";
export {
  type ApiPlanReadinessReport,
  computeEnvironmentReadiness,
  type EnvironmentReadinessReport,
  getApiPlanReadiness,
  recordReadinessEvidence,
} from "./readiness.ts";
export {
  type BookingOptions,
  type BookSchedulingOutcome,
  bookApprovedSchedulingRequest,
  type CalendarBookingProvider,
  createSchedulingRequest,
  listSchedulingRequests,
  rescheduleRequest,
  respondToSchedulingCard,
  UncertainBookingError,
} from "./scheduling.ts";
export {
  type CardDeliveryTransport,
  deliverDueSchedulingCard,
  deliverPendingSchedulingCards,
  enqueueSchedulingDeliveries,
  listUserSchedulingInbox,
} from "./scheduling-inbox.ts";
export * from "./schema.ts";
export {
  addTeamMember,
  assignOrUpdateTeamMember,
  listTeamAndIntegrationHealth,
  revokeTeamMember,
} from "./team-admin.ts";
export {
  createFeature,
  createTask,
  deleteFeature,
  deleteTask,
  listProjectFeatures,
  listProjectTasks,
  updateFeature,
  updateTask,
} from "./work-items.ts";
