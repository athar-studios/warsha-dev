-- Owner preferences and definitions, separate from the immutable shipped catalog.
CREATE TABLE expert_preferences (
    expert_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1))
);
CREATE TABLE expert_definitions (
    expert_id TEXT PRIMARY KEY,
    definition_json TEXT NOT NULL
);
CREATE TABLE expert_team_definitions (
    team_id TEXT PRIMARY KEY,
    definition_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1))
);
-- A proposal is versioned. Approval always refers to the exact proposal the owner saw.
CREATE TABLE project_rosters (
    project_id BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    proposal_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed', 'approved')),
    updated_at TEXT NOT NULL
);
CREATE TABLE expert_summons (
    id TEXT PRIMARY KEY,
    project_id BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    expert_id TEXT NOT NULL,
    request TEXT NOT NULL,
    response TEXT NOT NULL,
    created_at TEXT NOT NULL
);
