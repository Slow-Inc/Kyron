-- P7-01 (#59): Add task weight for My Work scope projection without double counting subtasks.

ALTER TABLE tasks
  ADD COLUMN weight integer NOT NULL DEFAULT 1 CHECK (weight >= 1 AND weight <= 100);
