use chrono::{DateTime, Utc};
use sqlx::{Row, SqlitePool};
use uuid::Uuid;
use warsha_core::{
    MergeGateStatus, ProjectId, PullRequestMergeMethod, PullRequestRecord, PullRequestState, RunId,
};

use crate::{Result, Store, StoreError};

fn parse_dt(field: &'static str, raw: &str) -> Result<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|e| StoreError::ParseError(field, e.to_string()))
}

fn parse_opt_dt(field: &'static str, raw: Option<String>) -> Result<Option<DateTime<Utc>>> {
    raw.map(|v| parse_dt(field, &v)).transpose()
}

fn decode_pr_row(row: &sqlx::sqlite::SqliteRow) -> Result<PullRequestRecord> {
    let id: String = row.try_get("id")?;
    let project_bytes: Vec<u8> = row.try_get("project_id")?;
    let project_uuid = Uuid::from_slice(&project_bytes).map_err(|e| StoreError::CorruptId {
        field: "project_id",
        value: format!("{project_bytes:?}: {e}"),
    })?;
    let run_str: String = row.try_get("run_id")?;
    let run_ulid = ulid::Ulid::from_string(&run_str).map_err(|_| StoreError::CorruptId {
        field: "run_id",
        value: run_str,
    })?;
    let pr_number_i64: i64 = row.try_get("pr_number")?;
    let pr_number = u64::try_from(pr_number_i64)
        .map_err(|e| StoreError::ParseError("pr_number", e.to_string()))?;
    let state_raw: String = row.try_get("state")?;
    let state = state_raw
        .parse::<PullRequestState>()
        .map_err(|e| StoreError::ParseError("state", e))?;
    let gate_raw: String = row.try_get("merge_gate_status")?;
    let merge_gate_status = gate_raw
        .parse::<MergeGateStatus>()
        .map_err(|e| StoreError::ParseError("merge_gate_status", e))?;
    let method_raw: String = row.try_get("merge_method")?;
    let merge_method = method_raw
        .parse::<PullRequestMergeMethod>()
        .map_err(|e| StoreError::ParseError("merge_method", e))?;
    let draft_i64: i64 = row.try_get("draft")?;

    Ok(PullRequestRecord {
        id,
        project_id: ProjectId(project_uuid),
        run_id: RunId(run_ulid),
        owner: row.try_get("owner")?,
        repo: row.try_get("repo")?,
        pr_number,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        head_branch: row.try_get("head_branch")?,
        base_branch: row.try_get("base_branch")?,
        html_url: row.try_get("html_url")?,
        draft: draft_i64 != 0,
        state,
        merge_gate_status,
        merge_method,
        approved_by: row.try_get("approved_by")?,
        approved_at: parse_opt_dt("approved_at", row.try_get("approved_at")?)?,
        rejected_reason: row.try_get("rejected_reason")?,
        merged_at: parse_opt_dt("merged_at", row.try_get("merged_at")?)?,
        created_at: parse_dt("created_at", &row.try_get::<String, _>("created_at")?)?,
        updated_at: parse_dt("updated_at", &row.try_get::<String, _>("updated_at")?)?,
    })
}

async fn fetch_one_pr(pool: &SqlitePool, id: &str) -> Result<Option<PullRequestRecord>> {
    let row = sqlx::query(
        "SELECT id, project_id, run_id, owner, repo, pr_number, title, body, \
                head_branch, base_branch, html_url, draft, state, merge_gate_status, \
                merge_method, approved_by, approved_at, rejected_reason, merged_at, \
                created_at, updated_at \
         FROM pull_requests WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;

    row.as_ref().map(decode_pr_row).transpose()
}

impl Store {
    /// Persist a newly opened pull request.
    pub async fn create_pull_request(&self, record: &PullRequestRecord) -> Result<()> {
        let pr_number_i64 = i64::try_from(record.pr_number)
            .map_err(|e| StoreError::ParseError("pr_number", e.to_string()))?;
        sqlx::query(
            "INSERT INTO pull_requests (
                id, project_id, run_id, owner, repo, pr_number, title, body,
                head_branch, base_branch, html_url, draft, state, merge_gate_status,
                merge_method, approved_by, approved_at, rejected_reason, merged_at,
                created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&record.id)
        .bind(record.project_id.0.as_bytes().as_slice())
        .bind(record.run_id.to_string())
        .bind(&record.owner)
        .bind(&record.repo)
        .bind(pr_number_i64)
        .bind(&record.title)
        .bind(&record.body)
        .bind(&record.head_branch)
        .bind(&record.base_branch)
        .bind(&record.html_url)
        .bind(if record.draft { 1_i64 } else { 0_i64 })
        .bind(record.state.as_str())
        .bind(record.merge_gate_status.as_str())
        .bind(record.merge_method.as_str())
        .bind(&record.approved_by)
        .bind(record.approved_at.map(|dt| dt.to_rfc3339()))
        .bind(&record.rejected_reason)
        .bind(record.merged_at.map(|dt| dt.to_rfc3339()))
        .bind(record.created_at.to_rfc3339())
        .bind(record.updated_at.to_rfc3339())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Look up one pull request by its Warsha record id.
    pub async fn get_pull_request(&self, id: &str) -> Result<Option<PullRequestRecord>> {
        fetch_one_pr(&self.pool, id).await
    }

    /// Look up the latest pull request associated with a run.
    pub async fn get_pull_request_for_run(
        &self,
        run_id: RunId,
    ) -> Result<Option<PullRequestRecord>> {
        let row = sqlx::query(
            "SELECT id, project_id, run_id, owner, repo, pr_number, title, body, \
                    head_branch, base_branch, html_url, draft, state, merge_gate_status, \
                    merge_method, approved_by, approved_at, rejected_reason, merged_at, \
                    created_at, updated_at \
             FROM pull_requests WHERE run_id = ? ORDER BY created_at DESC LIMIT 1",
        )
        .bind(run_id.to_string())
        .fetch_optional(&self.pool)
        .await?;

        row.as_ref().map(decode_pr_row).transpose()
    }

    /// List tracked pull requests, optionally scoped to one project.
    pub async fn list_pull_requests(
        &self,
        project_id: Option<ProjectId>,
    ) -> Result<Vec<PullRequestRecord>> {
        let rows = match project_id {
            Some(pid) => {
                sqlx::query(
                    "SELECT id, project_id, run_id, owner, repo, pr_number, title, body, \
                            head_branch, base_branch, html_url, draft, state, merge_gate_status, \
                            merge_method, approved_by, approved_at, rejected_reason, merged_at, \
                            created_at, updated_at \
                     FROM pull_requests WHERE project_id = ? ORDER BY created_at DESC",
                )
                .bind(pid.0.as_bytes().as_slice())
                .fetch_all(&self.pool)
                .await?
            }
            None => {
                sqlx::query(
                    "SELECT id, project_id, run_id, owner, repo, pr_number, title, body, \
                            head_branch, base_branch, html_url, draft, state, merge_gate_status, \
                            merge_method, approved_by, approved_at, rejected_reason, merged_at, \
                            created_at, updated_at \
                     FROM pull_requests ORDER BY created_at DESC",
                )
                .fetch_all(&self.pool)
                .await?
            }
        };

        rows.iter().map(decode_pr_row).collect()
    }

    /// Owner approves the merge gate for a tracked pull request.
    pub async fn approve_pull_request_merge(
        &self,
        id: &str,
        approved_by: &str,
        merge_method: Option<PullRequestMergeMethod>,
    ) -> Result<Option<PullRequestRecord>> {
        let Some(existing) = fetch_one_pr(&self.pool, id).await? else {
            return Ok(None);
        };
        let now = Utc::now().to_rfc3339();
        let method = merge_method.unwrap_or(existing.merge_method);
        sqlx::query(
            "UPDATE pull_requests
             SET merge_gate_status = 'approved',
                 merge_method = ?,
                 approved_by = ?,
                 approved_at = ?,
                 rejected_reason = NULL,
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(method.as_str())
        .bind(approved_by)
        .bind(&now)
        .bind(&now)
        .bind(id)
        .execute(&self.pool)
        .await?;

        fetch_one_pr(&self.pool, id).await
    }

    /// Owner rejects the merge gate for a tracked pull request.
    pub async fn reject_pull_request_merge(
        &self,
        id: &str,
        reason: Option<&str>,
    ) -> Result<Option<PullRequestRecord>> {
        if fetch_one_pr(&self.pool, id).await?.is_none() {
            return Ok(None);
        }
        let now = Utc::now().to_rfc3339();
        let cleaned_reason = reason
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        sqlx::query(
            "UPDATE pull_requests
             SET merge_gate_status = 'rejected',
                 rejected_reason = ?,
                 updated_at = ?
             WHERE id = ?",
        )
        .bind(cleaned_reason)
        .bind(&now)
        .bind(id)
        .execute(&self.pool)
        .await?;

        fetch_one_pr(&self.pool, id).await
    }

    /// Record that a pull request was merged on GitHub.
    pub async fn mark_pull_request_merged(
        &self,
        id: &str,
        merge_method: PullRequestMergeMethod,
    ) -> Result<Option<PullRequestRecord>> {
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE pull_requests
             SET state = 'merged',
                 merge_method = ?,
                 merged_at = ?,
                 updated_at = ?
             WHERE id = ? AND merge_gate_status = 'approved'",
        )
        .bind(merge_method.as_str())
        .bind(&now)
        .bind(&now)
        .bind(id)
        .execute(&self.pool)
        .await?;

        fetch_one_pr(&self.pool, id).await
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use ulid::Ulid;
    use warsha_core::{Project, Run, RunId, RunMode, RunStatus, Stage};

    async fn setup_store_with_run() -> (tempfile::TempDir, Store, Project, Run) {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = Store::open_at(dir.path().join("warsha.db"))
            .await
            .expect("open store");
        let project = Project {
            repo_url: Some("https://github.com/acme/demo.git".to_string()),
            ..Project::default()
        };
        store.create_project(&project).await.expect("project");
        let now = Utc::now();
        let run = Run {
            id: RunId::new(),
            project_id: project.id,
            current_stage: Stage::Release,
            gate_states: HashMap::new(),
            artifacts: HashMap::new(),
            created_at: now,
            updated_at: now,
            status: RunStatus::Running,
            budget_cents: None,
            spent_cents: 0,
            worktree_path: None,
            worktree_branch: None,
            confinement: None,
            run_mode: RunMode::default(),
        };
        store.create_run(&run).await.expect("run");
        (dir, store, project, run)
    }

    #[tokio::test]
    async fn pull_request_gate_enforces_owner_approval_before_marking_merged() {
        let (_dir, store, project, run) = setup_store_with_run().await;
        let now = Utc::now();
        let record = PullRequestRecord {
            id: Ulid::new().to_string(),
            project_id: project.id,
            run_id: run.id,
            owner: "acme".to_string(),
            repo: "demo".to_string(),
            pr_number: 42,
            title: "Ship feature".to_string(),
            body: "Summary".to_string(),
            head_branch: format!("warsha/{}", run.id),
            base_branch: "main".to_string(),
            html_url: "https://github.com/acme/demo/pull/42".to_string(),
            draft: false,
            state: PullRequestState::Open,
            merge_gate_status: MergeGateStatus::Pending,
            merge_method: PullRequestMergeMethod::Squash,
            approved_by: None,
            approved_at: None,
            rejected_reason: None,
            merged_at: None,
            created_at: now,
            updated_at: now,
        };
        store.create_pull_request(&record).await.expect("create");

        // Cannot mark merged while gate is still pending.
        let unapproved = store
            .mark_pull_request_merged(&record.id, PullRequestMergeMethod::Squash)
            .await
            .expect("query")
            .expect("exists");
        assert_eq!(unapproved.state, PullRequestState::Open);
        assert!(unapproved.merged_at.is_none());

        // Rejecting clears approval path.
        let rejected = store
            .reject_pull_request_merge(&record.id, Some("Hold for QA"))
            .await
            .expect("reject")
            .expect("exists");
        assert_eq!(rejected.merge_gate_status, MergeGateStatus::Rejected);
        assert_eq!(rejected.rejected_reason.as_deref(), Some("Hold for QA"));

        // Owner approves -> now mark_pull_request_merged succeeds.
        let approved = store
            .approve_pull_request_merge(
                &record.id,
                "device-owner",
                Some(PullRequestMergeMethod::Merge),
            )
            .await
            .expect("approve")
            .expect("exists");
        assert_eq!(approved.merge_gate_status, MergeGateStatus::Approved);
        assert_eq!(approved.approved_by.as_deref(), Some("device-owner"));
        assert_eq!(approved.merge_method, PullRequestMergeMethod::Merge);

        let merged = store
            .mark_pull_request_merged(&record.id, PullRequestMergeMethod::Merge)
            .await
            .expect("merge")
            .expect("exists");
        assert_eq!(merged.state, PullRequestState::Merged);
        assert!(merged.merged_at.is_some());

        let by_run = store
            .get_pull_request_for_run(run.id)
            .await
            .expect("get by run")
            .expect("present");
        assert_eq!(by_run.pr_number, 42);
        let _ = Stage::Release;
    }
}
