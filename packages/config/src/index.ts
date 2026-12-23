import { z } from "zod";

const HttpUrlSchema = z
  .string()
  .url("must be a valid URL")
  .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
    message: "must use http:// or https://",
  });

// https anywhere, http only on this computer.
const SecureUrlSchema = z
  .string()
  .url("must be a valid URL")
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        if (parsed.protocol === "https:") return true;
        const host = parsed.hostname.toLowerCase();
        return (
          parsed.protocol === "http:" &&
          (host === "localhost" || host === "127.0.0.1" || host === "[::1]")
        );
      } catch {
        return false;
      }
    },
    { message: "must use https:// (http:// is allowed only for localhost)" },
  );

const PostgresUrlSchema = z
  .string()
  .url("must be a valid database URL")
  .refine((value) => value.startsWith("postgres://") || value.startsWith("postgresql://"), {
    message: "must use postgres:// or postgresql://",
  });

const KyronEnvSchema = z.enum(["development", "test", "production"]);

export const ApiConfigSchema = z.object({
  KYRON_ENV: KyronEnvSchema.default("production"),
  KYRON_SESSION_SECRET: z.string().trim().min(32, "must be at least 32 characters"),
  KYRON_CALENDAR_ENCRYPTION_SECRET: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(32, "must be at least 32 characters").optional()),
  API_HOST: z.string().trim().min(1, "must not be empty").default("127.0.0.1"),
  API_PORT: z.coerce
    .number()
    .int("must be an integer")
    .min(1, "must be between 1 and 65535")
    .max(65535, "must be between 1 and 65535")
    .default(4000),
  WEB_ORIGIN: HttpUrlSchema.default("http://127.0.0.1:3000"),
  DATABASE_URL: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(PostgresUrlSchema.optional()),
  SUPABASE_URL: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(SecureUrlSchema.optional()),
  SUPABASE_PUBLISHABLE_KEY: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
  SUPABASE_STORAGE_BUCKET: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
  OPENCODE_GO_API_KEY: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
  GITHUB_WEBHOOK_SECRET: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
});

export const WebConfigSchema = z.object({
  KYRON_ENV: KyronEnvSchema.default("production"),
  API_BASE_URL: HttpUrlSchema.default("http://127.0.0.1:4000"),
  DESKTOP_DOWNLOAD_URL: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(SecureUrlSchema.optional()),
});

export type ApiConfig = z.infer<typeof ApiConfigSchema>;
export type WebConfig = z.infer<typeof WebConfigSchema>;

export interface SafeConfigIssue {
  field: string;
  reason: string;
}

export class ConfigError extends Error {
  readonly issues: SafeConfigIssue[];

  constructor(scope: string, issues: SafeConfigIssue[]) {
    const details = issues.map((issue) => `${issue.field}: ${issue.reason}`).join("; ");
    super(`Invalid ${scope} configuration (${details})`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function toSafeIssues(error: z.ZodError): SafeConfigIssue[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "config",
    reason: issue.message,
  }));
}

export function parseApiConfig(env: Record<string, string | undefined>): ApiConfig {
  const result = ApiConfigSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError("API", toSafeIssues(result.error));
  }
  return result.data;
}

export function parseWebConfig(env: Record<string, string | undefined>): WebConfig {
  const result = WebConfigSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError("Web", toSafeIssues(result.error));
  }
  return result.data;
}
