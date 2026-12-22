-- P1-04a (#29): Scoped features and tasks with 1-level subtasks, optimistic versioning, and RLS.

CREATE TABLE features (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'in_review', 'done', 'blocked')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT features_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT features_id_project_unique UNIQUE (id, project_id)
);

CREATE TABLE tasks (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  feature_id text NOT NULL,
  parent_task_id text,
  title text NOT NULL,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done', 'blocked')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tasks_project_workspace_fk
    FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT tasks_feature_project_fk
    FOREIGN KEY (feature_id, project_id) REFERENCES features(id, project_id) ON DELETE CASCADE,
  CONSTRAINT tasks_id_project_unique UNIQUE (id, project_id),
  CONSTRAINT tasks_parent_project_fk
    FOREIGN KEY (parent_task_id, project_id) REFERENCES tasks(id, project_id) ON DELETE CASCADE,
  CONSTRAINT tasks_no_self_parent CHECK (parent_task_id IS NULL OR parent_task_id <> id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON features, tasks TO kyron_app;

CREATE OR REPLACE FUNCTION kyron_is_project_editor(target_project_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM project_memberships pm
    WHERE pm.project_id = target_project_id
      AND pm.user_id = kyron_current_user_id()
      AND pm.revoked_at IS NULL
      AND pm.role IN ('owner', 'maintainer', 'member')
  );
$$;

REVOKE ALL ON FUNCTION kyron_is_project_editor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kyron_is_project_editor(text) TO kyron_app;

CREATE OR REPLACE FUNCTION kyron_enforce_single_subtask_level() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_parent_id text;
  parent_feature_id text;
BEGIN
  IF NEW.parent_task_id IS NOT NULL THEN
    SELECT parent_task_id, feature_id
      INTO parent_parent_id, parent_feature_id
      FROM tasks
     WHERE id = NEW.parent_task_id AND project_id = NEW.project_id;

    IF parent_feature_id IS DISTINCT FROM NEW.feature_id THEN
      RAISE EXCEPTION 'Subtask must belong to the same feature as its parent task';
    END IF;

    IF parent_parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'Only one subtask level is allowed';
    END IF;

    IF EXISTS (SELECT 1 FROM tasks WHERE parent_task_id = NEW.id) THEN
      RAISE EXCEPTION 'Only one subtask level is allowed';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tasks_single_subtask_level_trg
  BEFORE INSERT OR UPDATE OF parent_task_id, feature_id ON tasks
  FOR EACH ROW
  EXECUTE FUNCTION kyron_enforce_single_subtask_level();

ALTER TABLE features ENABLE ROW LEVEL SECURITY;
ALTER TABLE features FORCE ROW LEVEL SECURITY;

ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;

CREATE POLICY features_member_select ON features
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY features_editor_write ON features
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));

CREATE POLICY tasks_member_select ON tasks
  FOR SELECT TO kyron_app
  USING (kyron_is_project_member(project_id));

CREATE POLICY tasks_editor_write ON tasks
  FOR ALL TO kyron_app
  USING (kyron_is_project_editor(project_id))
  WITH CHECK (kyron_is_project_editor(project_id));
