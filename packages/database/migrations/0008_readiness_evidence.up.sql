-- P2-04 (#35): Per-environment API readiness evidence trail under PostgreSQL RLS.

ALTER TABLE api_plans
  ADD CONSTRAINT api_plans_id_project_unique UNIQUE (id, project_id);

CREATE TABLE api_readiness_evidence (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  api_plan_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('development', 'staging', 'production')),
  stage text NOT NULL CHECK (stage IN ('draft', 'open', 'merged', 'implemented', 'verified', 'deployed')),
  source_type text NOT NULL CHECK (source_type IN ('github_pr', 'ci_check', 'deployment', 'manual_verification')),
  source_ref text NOT NULL,
  notes text NOT NULL DEFAULT '',
  observed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT api_readiness_evidence_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT api_readiness_evidence_plan_project_fk
    FOREIGN KEY (api_plan_id, project_id) REFERENCES api_plans(id, project_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE, DELETE ON api_readiness_evidence TO kyron_app;

ALTER TABLE api_readiness_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_readiness_evidence FORCE ROW LEVEL SECURITY;

CREATE POLICY api_readiness_evidence_member_select ON api_readiness_evidence
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY api_readiness_evidence_editor_write ON api_readiness_evidence
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
