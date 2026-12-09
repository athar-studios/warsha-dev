-- Mark projects created specifically for a pending interview start so a failed
-- `interview.start` (e.g., provider 404/401/503) never leaves an empty orphan
-- project in `projects.list` (`Chain RAA`, Item 5).
ALTER TABLE projects ADD COLUMN pending_interview INTEGER NOT NULL DEFAULT 0;
