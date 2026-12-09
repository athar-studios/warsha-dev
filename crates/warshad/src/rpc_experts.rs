//! Owner-managed expert data. Persona text is never executed as code.
use super::*;

fn is_derived_prefix(raw_name: &str, name: &str, desc: &str) -> bool {
    desc == name
        || desc
            .lines()
            .next()
            .is_some_and(|first| first.trim() == name)
        || (desc.starts_with(name)
            && (raw_name.chars().count() == 60
                || raw_name.encode_utf16().count() == 60
                || (name.chars().count() >= 55
                    && desc
                        .strip_prefix(name)
                        .is_some_and(|rest| rest.starts_with(char::is_whitespace)))))
}

fn default_spec_kit(name: &str, description: &str) -> String {
    let raw_name = name;
    let name = name.trim();
    let desc = description.trim();
    if desc.is_empty() {
        name.to_string()
    } else if name.is_empty() || is_derived_prefix(raw_name, name, desc) {
        desc.to_string()
    } else {
        format!("{name}\n{desc}")
    }
}

impl WarshaRpc {
    pub(crate) async fn list_experts_impl(
        &self,
        ext: &RpcExtensions,
    ) -> RpcResult<serde_json::Value> {
        self.authorize(ext, "experts.list").await?;
        let c = warsha_catalog::experts::catalog().map_err(rpc_error)?;
        let preferences: std::collections::HashMap<String, bool> = self
            .state
            .store
            .expert_preferences()
            .await
            .map_err(rpc_error)?
            .into_iter()
            .collect();
        let mut experts = Vec::new();
        for expert in &c.experts {
            let mut value = serde_json::to_value(expert).map_err(rpc_error)?;
            value["enabled"] =
                serde_json::json!(preferences.get(&expert.id).copied().unwrap_or(false));
            experts.push(value);
        }
        for mut value in self
            .state
            .store
            .expert_definitions()
            .await
            .map_err(rpc_error)?
        {
            let id = value["id"].as_str().unwrap_or_default().to_owned();
            value["enabled"] = serde_json::json!(preferences.get(&id).copied().unwrap_or(false));
            experts.push(value);
        }
        let stored_teams = self.state.store.expert_teams().await.map_err(rpc_error)?;
        let mut teams = Vec::new();
        for team in &c.teams {
            let mut value = serde_json::to_value(team).map_err(rpc_error)?;
            value["enabled"] = serde_json::json!(stored_teams
                .iter()
                .find(|(id, _, _)| id == &team.id)
                .map(|(_, _, enabled)| *enabled)
                .unwrap_or(false));
            value["source"] = serde_json::json!("builtin");
            teams.push(value);
        }
        for (id, mut value, enabled) in stored_teams {
            if c.teams.iter().any(|team| team.id == id) {
                continue;
            }
            value["enabled"] = serde_json::json!(enabled);
            teams.push(value);
        }
        Ok(
            serde_json::json!({"experts": experts, "teams": teams, "categories": c.categories, "categories_ar": c.categories_ar}),
        )
    }

    pub(crate) async fn expert_persona_impl(
        &self,
        ext: &RpcExtensions,
        id: String,
    ) -> RpcResult<String> {
        self.authorize(ext, "experts.persona").await?;
        if let Some(persona) = warsha_catalog::experts::persona(&id).map_err(rpc_error)? {
            return Ok(persona.to_owned());
        }
        let custom = self
            .state
            .store
            .expert_definitions()
            .await
            .map_err(rpc_error)?;
        custom
            .iter()
            .find(|e| e["id"].as_str() == Some(&id))
            .and_then(|e| e["persona"].as_str())
            .map(str::to_owned)
            .ok_or_else(|| rpc_invalid_params("Unknown expert"))
    }

    pub(crate) async fn toggle_expert_impl(
        &self,
        ext: &RpcExtensions,
        id: String,
        enabled: bool,
    ) -> RpcResult<()> {
        self.authorize(ext, "experts.toggle").await?;
        let builtin = warsha_catalog::experts::catalog()
            .map_err(rpc_error)?
            .experts
            .iter()
            .any(|e| e.id == id);
        let custom = self
            .state
            .store
            .expert_definitions()
            .await
            .map_err(rpc_error)?
            .iter()
            .any(|e| e["id"].as_str() == Some(&id));
        if !builtin && !custom {
            return Err(rpc_invalid_params("Unknown expert"));
        }
        self.state
            .store
            .set_expert_enabled(&id, enabled)
            .await
            .map_err(rpc_error)
    }

    pub(crate) async fn save_expert_impl(
        &self,
        ext: &RpcExtensions,
        definition: serde_json::Value,
    ) -> RpcResult<()> {
        self.authorize(ext, "experts.save").await?;
        let expert: warsha_catalog::experts::Expert = serde_json::from_value(definition.clone())
            .map_err(|e| rpc_invalid_params(e.to_string()))?;
        if expert.source != "custom" && expert.source != "imported" {
            return Err(rpc_invalid_params(
                "Built-in definitions are read-only; duplicate first",
            ));
        }
        if !expert.id.starts_with("custom/")
            || expert.id.len() > 150
            || expert.name.trim().is_empty()
            || expert.name.len() > 160
        {
            return Err(rpc_invalid_params("Invalid expert id or name"));
        }
        let persona = definition["persona"].as_str().unwrap_or_default();
        if persona.trim().is_empty() || persona.len() > 100_000 {
            return Err(rpc_invalid_params("Persona must contain 1 to 100000 bytes"));
        }
        if !matches!(
            expert.tools_policy.as_str(),
            "none" | "read_only" | "workspace_write"
        ) {
            return Err(rpc_invalid_params("Unknown tools policy"));
        }
        serde_json::from_value::<Role>(serde_json::json!(expert.routing_key))
            .map_err(|e| rpc_invalid_params(e.to_string()))?;
        self.state
            .store
            .save_expert_definition(&expert.id, &definition)
            .await
            .map_err(rpc_error)
    }

    pub(crate) async fn save_expert_team_impl(
        &self,
        ext: &RpcExtensions,
        definition: serde_json::Value,
        enabled: bool,
    ) -> RpcResult<()> {
        self.authorize(ext, "experts.teams.save").await?;
        let team: warsha_catalog::experts::Team = serde_json::from_value(definition.clone())
            .map_err(|e| rpc_invalid_params(e.to_string()))?;
        let catalog = warsha_catalog::experts::catalog().map_err(rpc_error)?;
        let custom = self
            .state
            .store
            .expert_definitions()
            .await
            .map_err(rpc_error)?;
        let mut known: std::collections::HashSet<&str> = catalog
            .experts
            .iter()
            .map(|expert| expert.id.as_str())
            .collect();
        known.extend(custom.iter().filter_map(|expert| expert["id"].as_str()));
        warsha_catalog::experts::validate_team(&team, &known)
            .map_err(|e| rpc_invalid_params(e.to_string()))?;
        if let Some(builtin) = catalog.teams.iter().find(|entry| entry.id == team.id) {
            if builtin != &team {
                return Err(rpc_invalid_params(
                    "Built-in teams are read-only; duplicate first",
                ));
            }
        } else if !team.id.starts_with("custom/")
            || team.id.len() > 150
            || team.name.trim().is_empty()
        {
            return Err(rpc_invalid_params("Invalid custom team id or name"));
        }
        let mut value = serde_json::to_value(&team).map_err(rpc_error)?;
        value["source"] = serde_json::json!(if team.id.starts_with("custom/") {
            "custom"
        } else {
            "builtin"
        });
        self.state
            .store
            .save_expert_team(&team.id, &value, enabled)
            .await
            .map_err(rpc_error)
    }

    pub(crate) async fn get_staffing_impl(
        &self,
        ext: &RpcExtensions,
        project_id: ProjectId,
    ) -> RpcResult<serde_json::Value> {
        self.authorize(ext, "staffing.get").await?;
        serde_json::to_value(
            self.state
                .store
                .project_roster(project_id)
                .await
                .map_err(rpc_error)?,
        )
        .map_err(rpc_error)
    }

    pub(crate) async fn edit_staffing_impl(
        &self,
        ext: &RpcExtensions,
        project_id: ProjectId,
        revision: i64,
        members: Vec<crate::staffing::RosterMember>,
    ) -> RpcResult<()> {
        self.authorize(ext, "staffing.edit").await?;
        if members.is_empty() || members.len() > 16 {
            return Err(rpc_invalid_params("A roster needs 1 to 16 members"));
        }
        let catalog = warsha_catalog::experts::catalog().map_err(rpc_error)?;
        let custom = self
            .state
            .store
            .expert_definitions()
            .await
            .map_err(rpc_error)?;
        let mut ids = std::collections::HashSet::new();
        for member in &members {
            if !ids.insert(&member.expert_id) {
                return Err(rpc_invalid_params("Duplicate roster member"));
            }
            if member.expert_id == "builtin/secretary" && member.role == Role::Secretary {
                continue;
            }
            let routing_key = catalog
                .experts
                .iter()
                .find(|e| e.id == member.expert_id)
                .map(|e| e.routing_key.as_str())
                .or_else(|| {
                    custom
                        .iter()
                        .find(|e| e["id"] == member.expert_id)
                        .and_then(|e| e["routing_key"].as_str())
                })
                .ok_or_else(|| rpc_invalid_params("Unknown expert"))?;
            let suggested: Role = serde_json::from_value(serde_json::json!(routing_key))
                .map_err(|e| rpc_invalid_params(e.to_string()))?;
            // Review specialists may serve the shared review stage as Reviewer.
            if suggested != member.role
                && !(member.role == Role::Reviewer
                    && matches!(suggested, Role::QA | Role::Security))
            {
                return Err(rpc_invalid_params(
                    "Expert routing does not match roster role",
                ));
            }
        }
        let stored = self
            .state
            .store
            .project_roster(project_id)
            .await
            .map_err(rpc_error)?
            .ok_or_else(|| rpc_invalid_params("No staffing proposal"))?;
        let mut proposal: crate::staffing::StaffingProposal =
            serde_json::from_value(stored.proposal)
                .map_err(|e| rpc_invalid_params(e.to_string()))?;
        proposal.roster.members = members;
        proposal.provisioning = proposal
            .roster
            .members
            .iter()
            .map(|member| crate::staffing::record_for(project_id.0, member, chrono::Utc::now()))
            .collect();
        let provisioning = proposal.provisioning.clone();
        let value = serde_json::to_value(proposal).map_err(rpc_error)?;
        if !self
            .state
            .store
            .edit_proposed_roster(project_id, revision, &value)
            .await
            .map_err(rpc_error)?
        {
            return Err(rpc_invalid_params("Only the current proposed revision can be edited; approved teams require a change request"));
        }
        self.state
            .store
            .replace_project_provisioning(project_id.0, &provisioning)
            .await
            .map_err(rpc_error)?;
        Ok(())
    }

    pub(crate) async fn approve_staffing_impl(
        &self,
        ext: &RpcExtensions,
        project_id: ProjectId,
        revision: i64,
    ) -> RpcResult<()> {
        self.authorize(ext, "staffing.approve").await?;
        let stored = self
            .state
            .store
            .project_roster(project_id)
            .await
            .map_err(rpc_error)?
            .ok_or_else(|| rpc_invalid_params("No staffing proposal"))?;
        if stored.revision != revision || stored.status != "proposed" {
            return Err(rpc_invalid_params(
                "Staffing proposal changed or is already approved; reload before approving",
            ));
        }
        let mut proposal = stored.proposal;
        let custom = self
            .state
            .store
            .expert_definitions()
            .await
            .map_err(rpc_error)?;
        let mut personas = serde_json::Map::new();
        if let Some(members) = proposal["roster"]["members"].as_array() {
            for member in members {
                if let Some(id) = member["expert_id"].as_str() {
                    let builtin = warsha_catalog::experts::persona(id).map_err(rpc_error)?;
                    let text = custom
                        .iter()
                        .find(|definition| definition["id"] == id)
                        .and_then(|definition| definition["persona"].as_str())
                        .or(builtin);
                    if let Some(text) = text {
                        personas.insert(id.to_owned(), serde_json::json!(text));
                    }
                }
            }
        }
        proposal["personas"] = serde_json::Value::Object(personas);
        if !self
            .state
            .store
            .approve_roster_snapshot(project_id, revision, &proposal)
            .await
            .map_err(rpc_error)?
        {
            return Err(rpc_invalid_params(
                "Staffing proposal changed or is already approved; reload before approving",
            ));
        }
        Ok(())
    }

    pub(crate) async fn restaff_staffing_impl(
        &self,
        ext: &RpcExtensions,
        project_id: ProjectId,
        reason: Option<String>,
    ) -> RpcResult<serde_json::Value> {
        self.authorize(ext, "staffing.restaff").await?;
        let project = self
            .state
            .store
            .get_project(project_id)
            .await
            .map_err(rpc_error)?;
        let existing = self
            .state
            .store
            .project_roster(project_id)
            .await
            .map_err(rpc_error)?;
        let mut spec_kit = existing
            .as_ref()
            .and_then(|row| row.proposal["spec_kit"].as_str())
            .map(str::to_string)
            .filter(|text| !text.trim().is_empty())
            .unwrap_or_else(|| default_spec_kit(&project.name, &project.description));
        let mut existing_structured = existing
            .as_ref()
            .and_then(|row| {
                serde_json::from_value::<crate::staffing::StaffingProposal>(row.proposal.clone())
                    .ok()
            })
            .and_then(|proposal| proposal.spec_kit_structured);
        if let Some(note) = reason.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            spec_kit.push_str("\n\nRe-staffing request: ");
            spec_kit.push_str(note);
            if let Some(structured) = existing_structured.as_mut() {
                structured.restaff_requests.push(note.to_string());
            }
        }
        let assessment = crate::staffing::assess_brief(project_id.0, &spec_kit);
        let mut proposal = crate::staffing::propose_staffing(&assessment);
        proposal.spec_kit = spec_kit.clone();
        proposal.spec_kit_structured = existing_structured;
        if let Ok(Some(persona)) = warsha_catalog::experts::persona(crate::staffing::HR_EXPERT_ID) {
            let router = self.state.providers.read().await.clone();
            let project_key = project_id.0.to_string();
            let req = warsha_providers::ChatRequest {
                model: String::new(),
                messages: vec![
                    warsha_providers::ChatMessage {
                        role: warsha_providers::MessageRole::System,
                        content: format!("{}\n\nConsulted HR expert ({}):\n{persona}\n\nAct as the Secretary's HR consultant. Review the exact proposed team listed in Candidate staffing proposal (`roster.members`). Do not claim any unlisted expert is already on the team, and do not contradict the listed roster. Explain each listed hire, flag any unnecessary listed roles, and frame any additions or replacements explicitly as optional suggestions for the owner to add or edit before approving. Do not approve a roster or start work.\n\n{}", crate::secretary_chat::FIXED_SECRETARY_SYSTEM_PROMPT, crate::staffing::HR_EXPERT_ID, crate::staffing::hr_output_language_directive(&project.language)),
                    },
                    warsha_providers::ChatMessage {
                        role: warsha_providers::MessageRole::User,
                        content: format!("Project specification:\n{spec_kit}\n\nCandidate staffing proposal:\n{}", serde_json::to_string(&proposal).unwrap_or_default()),
                    },
                ],
                temperature: Some(0.2),
                max_tokens: Some(1024),
                stream: false,
cache_system_messages: 0,
};
            if let Ok(resp) = router
                .chat_with_fallback(Role::Secretary, &project_key, req)
                .await
            {
                let provider_id = router
                    .routing_targets_for(Role::Secretary)
                    .and_then(|targets| {
                        targets
                            .iter()
                            .find(|t| t.model_id == resp.model)
                            .or_else(|| targets.first())
                            .map(|t| t.provider_id.clone())
                    })
                    .unwrap_or_else(|| "unknown".to_string());
                let cost_cents = resp
                    .usage
                    .cost_cents
                    .or_else(|| router.cost_of(&resp.model, &resp.usage).ok())
                    .unwrap_or(0);
                let _ = self
                    .state
                    .store
                    .record_role_cost(
                        project_id,
                        Role::Secretary,
                        &provider_id,
                        &resp.model,
                        resp.usage.input,
                        resp.usage.output,
                        cost_cents,
                        chrono::Utc::now(),
                    )
                    .await;
                if let Some(text) = resp.choices.first().map(|c| c.message.content.trim()) {
                    if !text.is_empty() {
                        proposal.hr_assessment = text.to_string();
                    }
                }
            }
        }
        if proposal.hr_assessment.trim().is_empty() {
            proposal.hr_assessment = crate::staffing::fallback_hr_assessment(
                &project.language,
                &proposal.prompt_version,
                &proposal.roster.members,
            );
        }
        crate::staffing::persist_proposal(&self.state.store, &proposal)
            .await
            .map_err(rpc_error)?;
        let stored = self
            .state
            .store
            .project_roster(project_id)
            .await
            .map_err(rpc_error)?;
        serde_json::to_value(stored).map_err(rpc_error)
    }
}
