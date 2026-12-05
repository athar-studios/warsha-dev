//! Mutable expert preferences and revision-bound staffing approval.
use crate::{Result, Store};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use warsha_core::ProjectId;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredRoster {
    pub project_id: ProjectId,
    pub proposal: serde_json::Value,
    pub revision: i64,
    pub status: String,
}

impl Store {
    pub async fn set_expert_enabled(&self, id: &str, enabled: bool) -> Result<()> {
        sqlx::query("INSERT INTO expert_preferences (expert_id, enabled) VALUES (?, ?) ON CONFLICT(expert_id) DO UPDATE SET enabled = excluded.enabled")
            .bind(id).bind(enabled).execute(self.pool()).await?;
        Ok(())
    }

    pub async fn expert_preferences(&self) -> Result<Vec<(String, bool)>> {
        Ok(
            sqlx::query_as("SELECT expert_id, enabled FROM expert_preferences ORDER BY expert_id")
                .fetch_all(self.pool())
                .await?,
        )
    }

    pub async fn save_expert_definition(
        &self,
        id: &str,
        definition: &serde_json::Value,
    ) -> Result<()> {
        sqlx::query("INSERT INTO expert_definitions (expert_id, definition_json) VALUES (?, ?) ON CONFLICT(expert_id) DO UPDATE SET definition_json = excluded.definition_json")
            .bind(id).bind(serde_json::to_string(definition)?).execute(self.pool()).await?;
        Ok(())
    }

    pub async fn expert_definitions(&self) -> Result<Vec<serde_json::Value>> {
        let rows: Vec<(String,)> =
            sqlx::query_as("SELECT definition_json FROM expert_definitions ORDER BY expert_id")
                .fetch_all(self.pool())
                .await?;
        rows.into_iter()
            .map(|(s,)| serde_json::from_str(&s).map_err(Into::into))
            .collect()
    }

    pub async fn expert_teams(&self) -> Result<Vec<(String, serde_json::Value, bool)>> {
        let rows: Vec<(String, String, bool)> = sqlx::query_as("SELECT team_id, definition_json, enabled FROM expert_team_definitions ORDER BY team_id").fetch_all(self.pool()).await?;
        rows.into_iter()
            .map(|(id, json, enabled)| Ok((id, serde_json::from_str(&json)?, enabled)))
            .collect()
    }

    pub async fn save_expert_team(
        &self,
        id: &str,
        definition: &serde_json::Value,
        enabled: bool,
    ) -> Result<()> {
        sqlx::query("INSERT INTO expert_team_definitions (team_id, definition_json, enabled) VALUES (?, ?, ?) ON CONFLICT(team_id) DO UPDATE SET definition_json = excluded.definition_json, enabled = excluded.enabled")
            .bind(id).bind(serde_json::to_string(definition)?).bind(enabled).execute(self.pool()).await?;
        Ok(())
    }

    /// Re-staffing creates a fresh proposed revision; it never carries approval forward.
    pub async fn propose_roster(
        &self,
        project_id: ProjectId,
        proposal: &serde_json::Value,
    ) -> Result<()> {
        sqlx::query("INSERT INTO project_rosters (project_id, proposal_json, revision, status, updated_at) VALUES (?, ?, 1, 'proposed', ?) ON CONFLICT(project_id) DO UPDATE SET proposal_json = excluded.proposal_json, revision = project_rosters.revision + 1, status = 'proposed', updated_at = excluded.updated_at")
            .bind(project_id.0.as_bytes().to_vec()).bind(serde_json::to_string(proposal)?)
            .bind(chrono::Utc::now().to_rfc3339()).execute(self.pool()).await?;
        Ok(())
    }

    pub async fn project_roster(&self, project_id: ProjectId) -> Result<Option<StoredRoster>> {
        let row = sqlx::query(
            "SELECT proposal_json, revision, status FROM project_rosters WHERE project_id = ?",
        )
        .bind(project_id.0.as_bytes().to_vec())
        .fetch_optional(self.pool())
        .await?;
        row.map(|r| {
            Ok(StoredRoster {
                project_id,
                proposal: serde_json::from_str(r.try_get::<&str, _>("proposal_json")?)?,
                revision: r.try_get("revision")?,
                status: r.try_get("status")?,
            })
        })
        .transpose()
    }

    /// Editing is allowed only for the exact pending revision. Approved rosters
    /// must go through a new, explicit change request instead.
    pub async fn edit_proposed_roster(
        &self,
        project_id: ProjectId,
        revision: i64,
        proposal: &serde_json::Value,
    ) -> Result<bool> {
        let result = sqlx::query("UPDATE project_rosters SET proposal_json = ?, revision = revision + 1, updated_at = ? WHERE project_id = ? AND revision = ? AND status = 'proposed'")
            .bind(serde_json::to_string(proposal)?).bind(chrono::Utc::now().to_rfc3339())
            .bind(project_id.0.as_bytes().to_vec()).bind(revision).execute(self.pool()).await?;
        Ok(result.rows_affected() == 1)
    }

    /// Atomically approve the exact pending revision with its frozen definitions.
    pub async fn approve_roster_snapshot(
        &self,
        project_id: ProjectId,
        revision: i64,
        proposal: &serde_json::Value,
    ) -> Result<bool> {
        let result = sqlx::query("UPDATE project_rosters SET status = 'approved', proposal_json = ?, updated_at = ? WHERE project_id = ? AND revision = ? AND status = 'proposed'")
            .bind(serde_json::to_string(proposal)?).bind(chrono::Utc::now().to_rfc3339())
            .bind(project_id.0.as_bytes().to_vec()).bind(revision).execute(self.pool()).await?;
        Ok(result.rows_affected() == 1)
    }

    /// Compare-and-set: stale approvals cannot authorize a newer proposal.
    pub async fn approve_roster(&self, project_id: ProjectId, revision: i64) -> Result<bool> {
        let result = sqlx::query("UPDATE project_rosters SET status = 'approved', updated_at = ? WHERE project_id = ? AND revision = ? AND status = 'proposed'")
            .bind(chrono::Utc::now().to_rfc3339()).bind(project_id.0.as_bytes().to_vec())
            .bind(revision).execute(self.pool()).await?;
        Ok(result.rows_affected() == 1)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn preferences_survive_reopen_and_stale_approval_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("experts.db");
        let store = Store::open_at(path.clone()).await.unwrap();
        store
            .set_expert_enabled("hr/hr-recruiter", true)
            .await
            .unwrap();
        let now = chrono::Utc::now();
        let project = warsha_core::Project {
            id: ProjectId::new(),
            name: "staffing".into(),
            description: "test".into(),
            language: "ar".into(),
            created_at: now,
            updated_at: now,
            repo_path: None,
            repo_url: None,
            confinement: None,
            approval_mode: None,
            permissions: Default::default(),
        };
        store.create_project(&project).await.unwrap();
        store
            .propose_roster(project.id, &serde_json::json!({"members": ["pm"]}))
            .await
            .unwrap();
        assert_eq!(
            store
                .project_roster(project.id)
                .await
                .unwrap()
                .unwrap()
                .status,
            "proposed"
        );
        assert!(store.approve_roster(project.id, 1).await.unwrap());
        store
            .propose_roster(project.id, &serde_json::json!({"members": ["pm", "coder"]}))
            .await
            .unwrap();
        assert!(!store.approve_roster(project.id, 1).await.unwrap());
        let row = store.project_roster(project.id).await.unwrap().unwrap();
        assert_eq!(row.revision, 2);
        assert_eq!(row.status, "proposed");
        assert!(!store
            .edit_proposed_roster(project.id, 1, &serde_json::json!({"edited": true}))
            .await
            .unwrap());
        assert!(store
            .edit_proposed_roster(project.id, 2, &serde_json::json!({"edited": true}))
            .await
            .unwrap());
        assert!(!store.approve_roster(project.id, 2).await.unwrap());
        assert!(store.approve_roster(project.id, 3).await.unwrap());
        assert!(!store
            .edit_proposed_roster(project.id, 3, &serde_json::json!({"edited": false}))
            .await
            .unwrap());
        drop(store);
        let reopened = Store::open_at(path).await.unwrap();
        assert_eq!(
            reopened.expert_preferences().await.unwrap(),
            vec![("hr/hr-recruiter".into(), true)]
        );
        assert_eq!(
            reopened
                .project_roster(project.id)
                .await
                .unwrap()
                .unwrap()
                .status,
            "approved"
        );
    }
}
