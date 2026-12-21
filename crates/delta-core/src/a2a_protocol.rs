//! A2A (Agent-to-Agent) protocol adapter.
//!
//! Locked to the A2A **v1.0.1** specification release (wire protocol version
//! `1.0`), JSON-RPC 2.0 over HTTP(S). The official `a2a-lf` crate supplies the
//! wire types; this module owns Delta's version negotiation, Agent Card and
//! skill exposure, and the error mapping. Transports stay in Delta's own
//! synchronous HTTP stack rather than pulling in an async runtime.
//!
//! Boundaries (see `docs/architecture/target-architecture.md`):
//! - ACP: client ↔ agent interaction;
//! - MCP: agent ↔ tools and resources;
//! - OpenAPI: agent ↔ external APIs;
//! - A2A: agent ↔ agent discovery, delegation and result delivery.

use std::collections::HashMap;

use serde_json::Value;

/// The A2A specification release this adapter is written against.
pub const SPEC_RELEASE: &str = "v1.0.1";
/// The wire protocol version (the official SDK's `1.0`).
pub const PROTOCOL_VERSION: &str = a2a::VERSION;
/// The only transport implemented here: JSON-RPC 2.0 over HTTP(S).
pub const TRANSPORT_PROTOCOL: &str = a2a::TRANSPORT_PROTOCOL_JSONRPC;
/// Service parameter carrying the protocol version (`A2A-Version`).
pub const VERSION_PARAM: &str = a2a::SVC_PARAM_VERSION;

/// Negotiate the wire version from the `A2A-Version` service parameter.
///
/// An absent parameter means the first stable version, as the specification
/// requires. Anything but a supported `1.x` version is refused with the
/// protocol's own error instead of being silently downgraded.
pub fn check_version(version: Option<&str>) -> Result<(), a2a::A2AError> {
    match version.map(str::trim) {
        None | Some("") | Some("1.0") => Ok(()),
        Some(other) => Err(a2a::A2AError::version_not_supported(other)),
    }
}

/// Delta as an A2A agent: one JSON-RPC interface and the enabled skills.
///
/// Only the discovery surface is exposed. A skill's instructions, permissions
/// and scripts never leave the Runtime through the card.
pub fn agent_card(
    url: &str,
    version: &str,
    skills: Vec<a2a::AgentSkill>,
    supports_streaming: bool,
) -> a2a::AgentCard {
    a2a::AgentCard {
        name: "Delta".to_string(),
        description: "Local-first AI work agent for office work, research, content and coding."
            .to_string(),
        version: version.to_string(),
        supported_interfaces: vec![a2a::AgentInterface {
            url: url.to_string(),
            protocol_binding: TRANSPORT_PROTOCOL.to_string(),
            protocol_version: PROTOCOL_VERSION.to_string(),
            tenant: None,
        }],
        capabilities: a2a::AgentCapabilities {
            streaming: Some(supports_streaming),
            push_notifications: Some(false),
            extensions: None,
            extended_agent_card: Some(false),
        },
        default_input_modes: vec!["text/plain".to_string(), "application/json".to_string()],
        default_output_modes: vec!["text/plain".to_string(), "application/json".to_string()],
        skills,
        provider: Some(a2a::AgentProvider {
            organization: "Fongap Labs".to_string(),
            url: "https://github.com/fongap-labs/delta".to_string(),
        }),
        documentation_url: None,
        icon_url: None,
        security_schemes: Some(HashMap::from([(
            "bearer".to_string(),
            a2a::SecurityScheme::HttpAuth(a2a::HttpAuthSecurityScheme {
                scheme: "bearer".to_string(),
                description: Some("The bearer token configured for the control plane.".to_string()),
                bearer_format: Some("opaque".to_string()),
            }),
        )])),
        security_requirements: Some(vec![HashMap::from([("bearer".to_string(), Vec::new())])]),
        signatures: None,
    }
}

/// One enabled Delta skill as an A2A skill entry, or `None` when it cannot be
/// advertised (disabled, built-in without a folder, or missing a name).
pub fn skill_entry(row: &Value) -> Option<a2a::AgentSkill> {
    if row.get("enabled").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let name = row.get("name").and_then(Value::as_str)?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let description = row
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let mut tags: Vec<String> = row
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    tags.sort();
    tags.dedup();
    Some(a2a::AgentSkill {
        id: name.clone(),
        name,
        description,
        tags,
        examples: None,
        input_modes: None,
        output_modes: None,
        security_requirements: None,
    })
}

/// Every advertizable skill of a `SkillStore` listing.
pub fn skill_entries(rows: &[Value]) -> Vec<a2a::AgentSkill> {
    rows.iter().filter_map(skill_entry).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_version_parameter_is_negotiated() {
        assert!(check_version(None).is_ok());
        assert!(check_version(Some("")).is_ok());
        assert!(check_version(Some("1.0")).is_ok());
        assert!(check_version(Some(" 1.0 ")).is_ok());
        let error = check_version(Some("2.0")).unwrap_err();
        assert_eq!(
            error.to_jsonrpc_error().code,
            a2a::error_code::VERSION_NOT_SUPPORTED
        );
    }

    #[test]
    fn the_card_describes_one_jsonrpc_interface_and_never_leaks_instructions() {
        let rows = vec![json!({
            "name": "weekly-report",
            "description": "Write the weekly report",
            "enabled": true,
            "capabilities": ["file.write", "file.read"],
            "instructions": "SECRET INSTRUCTIONS",
            "permissions": ["workspace.write"],
        })];
        let card = agent_card(
            "http://127.0.0.1:8766/",
            "0.1.0",
            skill_entries(&rows),
            true,
        );
        let value = serde_json::to_value(&card).unwrap();
        assert_eq!(value["name"], "Delta");
        assert_eq!(
            value["supportedInterfaces"][0]["protocolBinding"],
            "JSONRPC"
        );
        assert_eq!(value["supportedInterfaces"][0]["protocolVersion"], "1.0");
        assert_eq!(value["capabilities"]["streaming"], true);
        assert_eq!(value["skills"][0]["id"], "weekly-report");
        assert_eq!(
            value["skills"][0]["tags"],
            json!(["file.read", "file.write"])
        );
        let text = value.to_string();
        assert!(!text.contains("SECRET INSTRUCTIONS"), "{text}");
        assert!(!text.contains("workspace.write"), "{text}");
    }

    #[test]
    fn only_enabled_named_skills_are_advertised() {
        let rows = vec![
            json!({"name": "on", "description": "enabled", "enabled": true}),
            json!({"name": "off", "description": "disabled", "enabled": false}),
            json!({"name": "", "description": "nameless", "enabled": true}),
        ];
        let entries = skill_entries(&rows);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, "on");
    }
}
