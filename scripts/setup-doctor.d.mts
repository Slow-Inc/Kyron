export interface PrerequisiteCheck {
  name: string;
  ok: boolean;
  optional?: boolean;
  detail: string;
  recovery: string;
}

export interface PrerequisiteCheckResult {
  ok: boolean;
  checks: PrerequisiteCheck[];
  missingRequired: PrerequisiteCheck[];
}

export function checkPrerequisites(options?: {
  cwd?: string;
  nodeVersion?: string;
  bunVersion?: string | null;
}): PrerequisiteCheckResult;
