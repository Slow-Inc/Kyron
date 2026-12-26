import { z } from "zod";
import { isBareUrl, isSecureUrl } from "./secure-url.ts";
import { SERVICE_AUTH_PATTERN, SERVICE_AUTH_RULE } from "./service-auth.ts";

const HttpUrlSchema = z
  .string()
  .url("must be a valid URL")
  .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
    message: "must use http:// or https://",
  });

const SecureUrlSchema = z
  .string()
  .url("must be a valid URL")
  // Runs even when url() has failed, so it must not throw.
  .refine((value) => URL.canParse(value) && isSecureUrl(new URL(value)), {
    message: "must use https:// (http:// is allowed only for localhost)",
  });

const PostgresUrlSchema = z
  .string()
  .url("must be a valid database URL")
  .refine((value) => value.startsWith("postgres://") || value.startsWith("postgresql://"), {
    message: "must use postgres:// or postgresql://",
  });

const KyronEnvSchema = z.enum(["development", "test", "production"]);

const optionalText = () =>
  z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional());

const PortSchema = z.coerce
  .number()
  .int("must be an integer")
  .min(1, "must be between 1 and 65535")
  .max(65535, "must be between 1 and 65535");

const ApiConfigFields = z.object({
  KYRON_ENV: KyronEnvSchema.default("production"),
  KYRON_SESSION_SECRET: z.string().trim().min(32, "must be at least 32 characters"),
  KYRON_CALENDAR_ENCRYPTION_SECRET: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(32, "must be at least 32 characters").optional()),
  API_HOST: z.string().trim().min(1, "must not be empty").default("127.0.0.1"),
  API_PORT: PortSchema.default(4000),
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
  OPENCODE_BASE_URL: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(
      SecureUrlSchema.refine((value) => !URL.canParse(value) || isBareUrl(new URL(value)), {
        message: "must have no path, query, fragment or sign-in",
      }).optional(),
    ),
  OPENCODE_SERVICE_AUTH: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().regex(SERVICE_AUTH_PATTERN, SERVICE_AUTH_RULE).optional()),
  DISCORD_BOT_TOKEN: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
  GITHUB_WEBHOOK_SECRET: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(z.string().trim().min(1, "must not be blank").optional()),
  GITHUB_APP_ID: optionalText().refine((value) => !value || /^\d+$/.test(value), {
    message: "must be a number",
  }),
  GITHUB_APP_PRIVATE_KEY_PATH: optionalText(),
  GOOGLE_CLIENT_ID: optionalText(),
  GOOGLE_CLIENT_SECRET: optionalText(),
  GOOGLE_REDIRECT_URI: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(SecureUrlSchema.optional()),
  /** Keeps the local database here between starts. Not used with DATABASE_URL. */
  KYRON_LOCAL_DATA_DIR: optionalText(),
});

// Half a configuration would silently leave a service off.
const SUPABASE_SIGN_IN = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"] as const;
const SET_TOGETHER = [
  SUPABASE_SIGN_IN,
  ["OPENCODE_BASE_URL", "OPENCODE_SERVICE_AUTH"],
  ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY_PATH"],
  ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"],
] as const;

function requireTogether<Name extends string>(
  config: Partial<Record<Name, unknown>>,
  names: readonly Name[],
  context: z.RefinementCtx,
): void {
  const missing = names.filter((name) => !config[name]);
  if (missing.length === names.length) return;
  for (const name of missing) {
    context.addIssue({
      code: "custom",
      path: [name],
      message: `${names.slice(0, -1).join(", ")} and ${names.at(-1)} must be set together`,
    });
  }
}

export const ApiConfigSchema = ApiConfigFields.superRefine((config, context) => {
  // Development makes its own secret. Elsewhere KYRON could not keep anyone's calendar.
  const isDev = config.KYRON_ENV === "development";
  if (!isDev && config.GOOGLE_CLIENT_ID && !config.KYRON_CALENDAR_ENCRYPTION_SECRET) {
    context.addIssue({
      code: "custom",
      path: ["KYRON_CALENDAR_ENCRYPTION_SECRET"],
      message: "is required with Google Calendar outside development",
    });
  }
  for (const names of SET_TOGETHER) requireTogether(config, names, context);
});

export const WorkerConfigSchema = ApiConfigFields.pick({
  DATABASE_URL: true,
  DISCORD_BOT_TOKEN: true,
  GITHUB_APP_ID: true,
  GITHUB_APP_PRIVATE_KEY_PATH: true,
})
  .extend({
    // The local database of development belongs to one process, so a worker cannot share it.
    DATABASE_URL: z
      .string("is required, because the worker shares the database of the API")
      .pipe(PostgresUrlSchema),
    /** Where the health page is. */
    WORKER_HOST: ApiConfigFields.shape.API_HOST,
    WORKER_PORT: PortSchema.default(4001),
    GITHUB_SYNC_INTERVAL_MINUTES: z.coerce
      .number()
      .int("must be an integer")
      .min(1, "must be between 1 and 1440")
      .max(1440, "must be between 1 and 1440")
      .default(15),
  })
  .superRefine((config, context) =>
    requireTogether(config, ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY_PATH"], context),
  );

/** The web app sends this key to every browser, so a secret one must stop it. */
function isPublicSupabaseKey(key: string): boolean {
  if (key.startsWith("sb_publishable_")) return true;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(key.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    return (payload as { role?: unknown } | null)?.role === "anon";
  } catch {
    return false;
  }
}

const WebConfigFields = z.object({
  KYRON_ENV: KyronEnvSchema.default("production"),
  API_BASE_URL: HttpUrlSchema.default("http://127.0.0.1:4000"),
  /** With both, people sign in with a password. Otherwise only the sample accounts can. */
  SUPABASE_URL: ApiConfigFields.shape.SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: optionalText().refine((key) => !key || isPublicSupabaseKey(key), {
    message: "must be the publishable key, not a secret key",
  }),
  // Only a download button depends on it, so a bad value must not stop the web app.
  DESKTOP_DOWNLOAD_URL: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .pipe(SecureUrlSchema.optional())
    .catch(() => {
      console.warn(
        "DESKTOP_DOWNLOAD_URL is ignored: it must use https:// (http:// is allowed only for localhost)",
      );
      return undefined;
    }),
});

export const WebConfigSchema = WebConfigFields.superRefine((config, context) => {
  requireTogether(config, SUPABASE_SIGN_IN, context);
});

export type ApiConfig = z.infer<typeof ApiConfigSchema>;
export type WebConfig = z.infer<typeof WebConfigSchema>;
export type WorkerConfig = z.infer<typeof WorkerConfigSchema>;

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

export function parseWorkerConfig(env: Record<string, string | undefined>): WorkerConfig {
  const result = WorkerConfigSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError("Worker", toSafeIssues(result.error));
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
