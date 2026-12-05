//! The shipped expert catalog: 331 domain experts in 22 categories plus 5 starter teams.
//!
//! The small index (`index.json`, `teams.json`) is embedded as text. The persona prompts (about 4 MB) are
//! embedded gzip-compressed and are only decoded the first time one persona is requested, so start-up never
//! parses them. Source and licence: `data/experts/ATTRIBUTION.md`, `data/experts/LICENSE-agency-agents` (MIT).

use anyhow::{anyhow, bail, Context, Result};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::OnceLock;

const INDEX_JSON: &str = include_str!("../../../data/experts/index.json");
const TEAMS_JSON: &str = include_str!("../../../data/experts/teams.json");
const NAMES_AR_JSON: &str = include_str!("../../../data/experts/names_ar.json");
const PERSONAS_GZ: &[u8] = include_bytes!("../../../data/experts/personas.ndjson.gz");

/// The mandatory HR expert the Secretary consults when staffing a project.
pub const HR_EXPERT_ID: &str = "hr/hr-recruiter";
/// A team has between `MIN_TEAM` and `MAX_TEAM` distinct experts.
pub const MIN_TEAM: usize = 2;
pub const MAX_TEAM: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Expert {
    pub id: String,
    pub name: String,
    /// Natural Arabic job title shown in the Arabic UI (`data/experts/names_ar.json`).
    #[serde(default)]
    pub name_ar: String,
    pub category: String,
    pub icon: String,
    pub description: String,
    #[serde(default)]
    pub description_zh: String,
    /// The `Role` wire name whose model route this expert borrows.
    pub routing_key: String,
    /// `read_only` or `workspace_write`.
    pub tools_policy: String,
    /// `builtin`, `custom` or `imported`.
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Team {
    pub id: String,
    pub name: String,
    pub name_ar: String,
    pub description: String,
    pub description_ar: String,
    pub lead: String,
    pub members: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct IndexFile {
    schema: u32,
    count: usize,
    categories: Vec<String>,
    experts: Vec<Expert>,
}

#[derive(Debug, Deserialize)]
struct NamesArFile {
    schema: u32,
    names: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
struct TeamsFile {
    schema: u32,
    categories_ar: HashMap<String, String>,
    teams: Vec<Team>,
}

pub struct ExpertCatalog {
    pub categories: Vec<String>,
    pub categories_ar: HashMap<String, String>,
    pub experts: Vec<Expert>,
    pub teams: Vec<Team>,
}

/// Check a team: 2 to 8 distinct members, the lead is a member, and every member exists in `known`.
pub fn validate_team(team: &Team, known: &HashSet<&str>) -> Result<()> {
    let n = team.members.len();
    if !(MIN_TEAM..=MAX_TEAM).contains(&n) {
        bail!(
            "team {} has {n} members; a team needs {MIN_TEAM} to {MAX_TEAM}",
            team.id
        );
    }
    let distinct: HashSet<&str> = team.members.iter().map(String::as_str).collect();
    if distinct.len() != n {
        bail!("team {} lists a member twice", team.id);
    }
    if !distinct.contains(team.lead.as_str()) {
        bail!("team {} lead {} is not a member", team.id, team.lead);
    }
    for m in &team.members {
        if !known.contains(m.as_str()) {
            bail!("team {} names unknown expert {m}", team.id);
        }
    }
    Ok(())
}

fn parse() -> Result<ExpertCatalog> {
    let index: IndexFile = serde_json::from_str(INDEX_JSON).context("expert index.json")?;
    let teams: TeamsFile = serde_json::from_str(TEAMS_JSON).context("expert teams.json")?;
    if index.schema != 1 || teams.schema != 1 {
        bail!("unsupported expert catalog schema");
    }
    if index.count != index.experts.len() {
        bail!(
            "expert index count {} != {} experts",
            index.count,
            index.experts.len()
        );
    }
    let names_ar: NamesArFile =
        serde_json::from_str(NAMES_AR_JSON).context("expert names_ar.json")?;
    if names_ar.schema != 1 {
        bail!("unsupported expert Arabic names schema");
    }
    let mut index = index;
    for expert in &mut index.experts {
        expert.name_ar = names_ar.names.get(&expert.id).cloned().unwrap_or_default();
    }
    let known: HashSet<&str> = index.experts.iter().map(|e| e.id.as_str()).collect();
    if known.len() != index.experts.len() {
        bail!("duplicate expert id in the catalog");
    }
    for t in &teams.teams {
        validate_team(t, &known)?;
    }
    Ok(ExpertCatalog {
        categories: index.categories,
        categories_ar: teams.categories_ar,
        experts: index.experts,
        teams: teams.teams,
    })
}

/// The embedded catalog, parsed once. The data is compiled in and covered by tests, so a parse error is a build defect.
pub fn catalog() -> Result<&'static ExpertCatalog> {
    static CATALOG: OnceLock<std::result::Result<ExpertCatalog, String>> = OnceLock::new();
    CATALOG
        .get_or_init(|| parse().map_err(|e| format!("{e:#}")))
        .as_ref()
        .map_err(|e| anyhow!("{e}"))
}

fn personas() -> Result<&'static HashMap<String, String>> {
    static PERSONAS: OnceLock<std::result::Result<HashMap<String, String>, String>> =
        OnceLock::new();
    PERSONAS
        .get_or_init(|| decode_personas().map_err(|e| format!("{e:#}")))
        .as_ref()
        .map_err(|e| anyhow!("{e}"))
}

fn decode_personas() -> Result<HashMap<String, String>> {
    #[derive(Deserialize)]
    struct Line {
        id: String,
        persona: String,
    }
    let mut text = String::new();
    GzDecoder::new(PERSONAS_GZ)
        .read_to_string(&mut text)
        .context("decode expert personas")?;
    let mut map = HashMap::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let l: Line = serde_json::from_str(line).context("expert persona line")?;
        map.insert(l.id, l.persona);
    }
    Ok(map)
}

/// The persona prompt of one expert, decoded on first use.
pub fn persona(id: &str) -> Result<Option<&'static str>> {
    Ok(personas()?.get(id).map(String::as_str))
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_the_pinned_shape() {
        let c = catalog().expect("catalog parses");
        assert_eq!(c.experts.len(), 331);
        assert_eq!(c.categories.len(), 22);
        assert_eq!(c.teams.len(), 5);
        assert!(
            c.experts.iter().all(|e| !e.description.is_empty()),
            "every expert has an English description"
        );
        for cat in &c.categories {
            assert!(
                c.categories_ar.contains_key(cat),
                "no Arabic name for category {cat}"
            );
            assert!(
                c.experts.iter().any(|e| &e.category == cat),
                "category {cat} has no expert"
            );
        }
    }

    #[test]
    fn every_expert_has_a_natural_arabic_name() {
        let c = catalog().expect("catalog parses");
        for e in &c.experts {
            assert!(
                e.name_ar
                    .chars()
                    .any(|ch| ('\u{0600}'..='\u{06FF}').contains(&ch)),
                "{} has no Arabic name: {:?}",
                e.id,
                e.name_ar
            );
            assert!(
                !e.name_ar.contains('/') && !e.name_ar.contains("-"),
                "{} Arabic name looks like an id: {}",
                e.id,
                e.name_ar
            );
        }
    }

    #[test]
    fn mandatory_hr_expert_is_present_with_a_persona() {
        let c = catalog().expect("catalog parses");
        assert!(c.experts.iter().any(|e| e.id == HR_EXPERT_ID));
        let p = persona(HR_EXPERT_ID)
            .expect("personas decode")
            .expect("hr persona exists");
        assert!(p.contains("Recruiter"), "persona body is the real prompt");
    }

    #[test]
    fn every_expert_has_a_persona_and_a_known_role_key() {
        let c = catalog().expect("catalog parses");
        for e in &c.experts {
            assert!(
                persona(&e.id).expect("decode").is_some(),
                "no persona for {}",
                e.id
            );
            assert!(
                serde_json::from_value::<warsha_core::Role>(serde_json::json!(e.routing_key))
                    .is_ok(),
                "{} routes through unknown role {}",
                e.id,
                e.routing_key
            );
        }
    }

    #[test]
    fn team_size_is_two_to_eight_distinct_with_a_lead() {
        let c = catalog().expect("catalog parses");
        let known: HashSet<&str> = c.experts.iter().map(|e| e.id.as_str()).collect();
        let ids: Vec<String> = c.experts.iter().take(9).map(|e| e.id.clone()).collect();
        let mk = |members: Vec<String>, lead: &str| Team {
            id: "t".into(),
            name: "t".into(),
            name_ar: "t".into(),
            description: String::new(),
            description_ar: String::new(),
            lead: lead.into(),
            members,
        };
        assert!(
            validate_team(&mk(ids[..1].to_vec(), &ids[0]), &known).is_err(),
            "one member is rejected"
        );
        assert!(
            validate_team(&mk(ids[..9].to_vec(), &ids[0]), &known).is_err(),
            "nine members are rejected"
        );
        assert!(
            validate_team(&mk(vec![ids[0].clone(), ids[0].clone()], &ids[0]), &known).is_err(),
            "duplicate rejected"
        );
        assert!(
            validate_team(&mk(ids[..2].to_vec(), &ids[5]), &known).is_err(),
            "lead must be a member"
        );
        assert!(validate_team(&mk(ids[..2].to_vec(), &ids[0]), &known).is_ok());
        assert!(validate_team(&mk(ids[..8].to_vec(), &ids[0]), &known).is_ok());
    }

    #[test]
    fn licence_and_attribution_ship_with_the_data() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../data/experts");
        let lic = std::fs::read_to_string(dir.join("LICENSE-agency-agents")).expect("licence file");
        assert!(lic.contains("MIT License"));
        let attr = std::fs::read_to_string(dir.join("ATTRIBUTION.md")).expect("attribution file");
        assert!(attr.contains("msitarzewski/agency-agents"));
    }
}
