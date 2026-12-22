-- P4-03 (#44): Immutable Decision Memory revisions with reviewer, rationale, alternatives, and source evidence under RLS.

CREATE TABLE decisions (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  decision_key text NOT NULL,
  revision_number integer NOT NULL CHECK (revision_number >= 1),
  title text NOT NULL,
  decision text NOT NULL,
  rationale text NOT NULL,
  alternatives text[] NOT NULL DEFAULT ARRAY[]::text[],
  source_locators text[] NOT NULL DEFAULT ARRAY[]::text[],
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'superseded')),
  reviewer_id text REFERENCES users(id) ON DELETE RESTRICT,
  effective_at timestamptz,
  superseded_by_id text,
  superseded_at timestamptz,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT decisions_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT decisions_project_key_rev_unique UNIQUE (project_id, decision_key, revision_number),
  CONSTRAINT decisions_confirmed_requires_reviewer_and_source CHECK (
    status = 'draft'
    OR (reviewer_id IS NOT NULL AND array_length(source_locators, 1) >= 1)
  )
);

CREATE UNIQUE INDEX decisions_one_confirmed_per_key_idx
  ON decisions (project_id, decision_key)
  WHERE status = 'confirmed';

GRANT SELECT, INSERT, UPDATE ON decisions TO kyron_app;

CREATE OR REPLACE FUNCTION kyron_enforce_decision_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.decision_key IS DISTINCT FROM OLD.decision_key
     OR NEW.revision_number IS DISTINCT FROM OLD.revision_number
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.decision IS DISTINCT FROM OLD.decision
     OR NEW.rationale IS DISTINCT FROM OLD.rationale
     OR NEW.alternatives IS DISTINCT FROM OLD.alternatives
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'decisions immutable columns cannot be modified';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status <> 'confirmed' THEN
      RAISE EXCEPTION 'draft decisions can only transition to confirmed';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'confirmed' THEN
    IF NEW.status <> 'superseded'
       OR NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id
       OR NEW.source_locators IS DISTINCT FROM OLD.source_locators
       OR NEW.effective_at IS DISTINCT FROM OLD.effective_at THEN
      RAISE EXCEPTION 'confirmed decisions can only transition to superseded without mutating evidence';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'superseded decisions are immutable';
END;
$$;

CREATE TRIGGER decisions_immutability_trg
  BEFORE UPDATE ON decisions
  FOR EACH ROW
  EXECUTE FUNCTION kyron_enforce_decision_immutability();

ALTER TABLE decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE decisions FORCE ROW LEVEL SECURITY;

CREATE POLICY decisions_member_select ON decisions
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY decisions_editor_write ON decisions
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
