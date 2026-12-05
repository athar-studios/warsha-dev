-- 021_pull_requests.sql
-- Tracked GitHub pull requests and their mandatory in-app owner merge approval gate.
CREATE TABLE IF NOT EXISTS pull_requests (
    id TEXT PRIMARY KEY,
    project_id BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    repo TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    head_branch TEXT NOT NULL,
    base_branch TEXT NOT NULL,
    html_url TEXT NOT NULL,
    draft INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'closed')),
    merge_gate_status TEXT NOT NULL DEFAULT 'pending' CHECK (merge_gate_status IN ('pending', 'approved', 'rejected')),
    merge_method TEXT NOT NULL DEFAULT 'squash' CHECK (merge_method IN ('merge', 'squash', 'rebase')),
    approved_by TEXT,
    approved_at TEXT,
    rejected_reason TEXT,
    merged_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pull_requests_project ON pull_requests(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pull_requests_run ON pull_requests(run_id);
CREATE INDEX IF NOT EXISTS idx_pull_requests_gate ON pull_requests(merge_gate_status, state);
