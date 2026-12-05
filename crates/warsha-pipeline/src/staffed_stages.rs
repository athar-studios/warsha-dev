//! Stage selection from an immutable, owner-approved run roster.
use warsha_core::{Role, Stage};

pub(crate) fn stages_for_roles(roles: &[Role]) -> Vec<Stage> {
    Stage::all()
        .iter()
        .copied()
        .filter(|stage| match stage {
            Stage::Research => roles.contains(&Role::Researcher),
            Stage::PrdSpec => roles.contains(&Role::PM),
            Stage::Design => roles.contains(&Role::Designer),
            Stage::PlanTasks => roles.contains(&Role::Architect),
            Stage::Code => roles.contains(&Role::Coder),
            Stage::ReviewQaSecurity => roles
                .iter()
                .any(|r| matches!(r, Role::Reviewer | Role::QA | Role::Security)),
            Stage::Release => roles.contains(&Role::Release),
            Stage::LaunchDrafts => roles.contains(&Role::Marketer),
            // Intake and owner checkpoints are never removed by staffing.
            _ => true,
        })
        .collect()
}

pub(crate) fn role_for_stage(stage: Stage, proposal: Option<&str>) -> anyhow::Result<Option<Role>> {
    let default = crate::prompts::role_for_stage(stage);
    let Some(proposal) = proposal else {
        return Ok(default);
    };
    // Intake and feedback are the pipeline bookends, not optional specialist work.
    if matches!(stage, Stage::Idea | Stage::Feedback) {
        return Ok(default);
    }
    let value: serde_json::Value = serde_json::from_str(proposal)?;
    let members = value["roster"]["members"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Approved staffing snapshot has no members"))?;
    let roles = members
        .iter()
        .map(|member| serde_json::from_value::<Role>(member["role"].clone()))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if stage == Stage::ReviewQaSecurity {
        return Ok([Role::Reviewer, Role::QA, Role::Security]
            .into_iter()
            .find(|role| roles.contains(role)));
    }
    Ok(default.filter(|role| roles.contains(role)))
}

pub(crate) fn next(current: Stage, proposal: Option<&str>) -> anyhow::Result<Option<Stage>> {
    let Some(proposal) = proposal else {
        return Ok(current.next());
    };
    let value: serde_json::Value = serde_json::from_str(proposal)?;
    let members = value["roster"]["members"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Approved staffing snapshot has no members"))?;
    let roles = members
        .iter()
        .map(|member| serde_json::from_value::<Role>(member["role"].clone()))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let stages = stages_for_roles(&roles);
    Ok(stages
        .iter()
        .position(|stage| *stage == current)
        .and_then(|i| stages.get(i + 1).copied()))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    #[test]
    fn full_core_preset_is_unchanged_and_unhired_work_is_skipped() {
        assert_eq!(stages_for_roles(Role::all()), Stage::all());
        let roles = [Role::PM, Role::Secretary, Role::Reviewer];
        let stages = stages_for_roles(&roles);
        assert!(stages.contains(&Stage::PrdSpec));
        assert!(stages.contains(&Stage::ReviewQaSecurity));
        for stage in [
            Stage::Code,
            Stage::Design,
            Stage::LaunchDrafts,
            Stage::Release,
        ] {
            assert!(!stages.contains(&stage));
        }
        assert_eq!(
            next(
                Stage::GateB,
                Some(r#"{"roster":{"members":[{"role":"pm"},{"role":"reviewer"}]}}"#)
            )
            .unwrap(),
            Some(Stage::ReviewQaSecurity)
        );
        assert_eq!(next(Stage::GateB, None).unwrap(), Some(Stage::Design));
        assert!(next(Stage::GateB, Some("{}")).is_err());
        let security_only = r#"{"roster":{"members":[{"role":"security"}]}}"#;
        assert_eq!(
            role_for_stage(Stage::ReviewQaSecurity, Some(security_only)).unwrap(),
            Some(Role::Security)
        );
        assert_eq!(
            role_for_stage(Stage::Code, Some(security_only)).unwrap(),
            None
        );
    }
}
