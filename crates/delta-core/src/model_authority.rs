//! Rust authority for model routing, provider profiles, settings and secrets.
//!
//! Product surfaces submit only a model id. This module resolves that id to a
//! protocol, endpoint and credential inside the Rust boundary. Secret values
//! are accepted on writes and consumed by the provider transport, but are never
//! included in settings/provider responses.
//!
//! Provider profiles, model mappings, default model, provider preferences and
//! API keys all live in one private authority file persisted with a single
//! atomic write. The consolidated authority is the sole source of truth.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::durability::write_private_checked;
use crate::model_catalog::{
    suggested_models, ProviderDescriptor, ANTHROPIC_PROTOCOL, DEFAULT_ANTHROPIC_URL,
    DEFAULT_OPENAI_URL, MODEL_MATRIX, OPENAI_PROTOCOL, PROVIDERS,
};
use crate::net::proxy::ProxySettings;
use crate::product_settings::ProductSettings;
use crate::RuntimeConfig;

const PROFILE_PREFIX: &str = "provider-profile:";

/// Whether the last write of the authority file could confirm owner-only access. Starts true: nothing
/// has been written yet, and a file written by an older build is re-restricted on its next write.
static SECRETS_FILE_IS_PROTECTED: AtomicBool = AtomicBool::new(true);

/// Single persisted authority: product prefs + provider secrets in one file.
///
/// Both halves are written together in one atomic commit so a crash can never
/// leave provider configuration updated while its secret is not (or vice versa).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ModelAuthorityFile {
    #[serde(default)]
    prefs: Map<String, Value>,
    #[serde(default)]
    secrets: Map<String, Value>,
}

/// The persisted product preferences under `state_dir`, read without going through
/// an authority handle.
///
/// For read-only consumers that hold no `ModelAuthority` — the runtime resolving the
/// network proxy before a request, for instance. `None` means "nothing usable on disk"
/// (missing file, unreadable, or not the expected shape), which every caller reads as
/// its own default rather than as an error: a proxy preference is an optional
/// convenience, and its absence must never stop a request being attempted.
pub(crate) fn prefs_at(state_dir: &std::path::Path) -> Option<Map<String, Value>> {
    let path = state_dir.join("model-authority.json");
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str::<ModelAuthorityFile>(&text)
        .ok()
        .map(|file| file.prefs)
}

#[derive(Clone)]
pub struct ModelAuthority {
    state_dir: PathBuf,
}

/// Sum a transcript's token usage and price it. `price` is (input, output)
/// micros per million tokens; absent means the tokens are counted but unpriced.
pub fn summarize_usage(messages: &[Value], price: Option<(f64, f64)>) -> Value {
    let mut input = 0u64;
    let mut output = 0u64;
    let mut calls = 0u64;
    for message in messages {
        let Some(usage) = message.get("usage") else {
            continue;
        };
        let input_tokens = usage
            .get("input_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let output_tokens = usage
            .get("output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if input_tokens == 0 && output_tokens == 0 {
            continue;
        }
        input += input_tokens;
        output += output_tokens;
        calls += 1;
    }
    let cost_micros = price
        .map(|(input_price, output_price)| {
            (input as f64 * input_price + output as f64 * output_price) / 1_000_000.0
        })
        .unwrap_or(0.0);
    json!({
        "input_tokens": input,
        "output_tokens": output,
        "model_calls": calls,
        "cost_micros": cost_micros.round() as u64,
        "priced": price.is_some(),
    })
}

impl ModelAuthority {
    /// Open the sole model authority.
    pub fn open(state_dir: impl Into<PathBuf>) -> Result<Self, String> {
        let state_dir = state_dir.into();
        fs::create_dir_all(&state_dir).map_err(|error| error.to_string())?;
        Ok(Self { state_dir })
    }

    fn authority_path(&self) -> PathBuf {
        self.state_dir.join("model-authority.json")
    }

    /// Read the sole authority. A missing file is a first run; a corrupt or
    /// non-object file fails closed.
    fn read_authority(&self) -> Result<ModelAuthorityFile, String> {
        let path = self.authority_path();
        if !path.exists() {
            return Ok(ModelAuthorityFile::default());
        }
        let text = fs::read_to_string(&path)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        let file: ModelAuthorityFile = serde_json::from_str(&text)
            .map_err(|error| format!("parse {}: {error}", path.display()))?;
        Ok(file)
    }

    /// Persist the whole authority (prefs + secrets) in one private atomic write.
    fn write_authority(&self, file: &ModelAuthorityFile) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|error| error.to_string())?;
        let is_protected = write_private_checked(self.authority_path(), &bytes)
            .map_err(|error| error.to_string())?;
        SECRETS_FILE_IS_PROTECTED.store(is_protected, Ordering::Relaxed);
        if !is_protected {
            return Err(format!(
                "credential file protection could not be verified: {}",
                self.authority_path().display()
            ));
        }
        Ok(())
    }

    /// The chat model's runtime config, with its picture handling.
    ///
    /// A model that takes pictures gets them as they are. One that does not gets the vision
    /// model's description of each picture when a vision model is set, and a note saying why there
    /// is no picture when none is: a picture sent to a text-only model is refused, and the whole
    /// request with it. A model nothing speaks for gets the vision model's description when one is
    /// set, and otherwise the pictures themselves, with the runtime watching the first request that
    /// carries one (see `RuntimeConfig::learn_pictures`).
    pub fn resolve_runtime_config(&self, requested_model: &str) -> Result<RuntimeConfig, String> {
        use crate::vision::{ImageSupport, VisionMode};
        let mut config = self.route_runtime_config(requested_model)?;
        let file = self.read_authority()?;
        let prefs = &file.prefs;
        let (support, _) = crate::vision::image_support(prefs, &config.model_id);
        if support == ImageSupport::Yes {
            return Ok(config);
        }
        config.vision = match crate::vision::bridge_settings(prefs) {
            Some(settings) => match self.vision_bridge(&settings) {
                Ok(bridge) => VisionMode::Bridge(bridge),
                Err(reason) => VisionMode::Unavailable(reason),
            },
            None if support == ImageSupport::No => {
                VisionMode::Unavailable(crate::vision::NO_BRIDGE_REASON.to_string())
            }
            None => {
                config.pictures_unproven = true;
                let authority = self.clone();
                let model_id = config.model_id.clone();
                config.learn_pictures = Some(std::sync::Arc::new(move |can_read| {
                    // Remembering is a convenience; a failed write only means it is learned again.
                    let _ = authority.record_picture_support(&model_id, can_read);
                }));
                VisionMode::Native
            }
        };
        Ok(config)
    }

    /// Remember what a request showed about a model: it took pictures, or it refused them. The
    /// user's own mark still wins over this, and clearing the mark brings it back into play.
    pub fn record_picture_support(&self, model_id: &str, can_read: bool) -> Result<(), String> {
        let mut file = self.read_authority()?;
        let mut learned = file
            .prefs
            .get("vision_learned")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        learned.insert(model_id.to_string(), json!(can_read));
        file.prefs
            .insert("vision_learned".to_string(), Value::Object(learned));
        self.write_authority(&file)
    }

    /// The picture settings as the settings page shows them: the vision model and its limits, and
    /// for every model in the list whether it takes pictures and where that is known from.
    pub fn vision_settings(&self) -> Result<Value, String> {
        let file = self.read_authority()?;
        let prefs = &file.prefs;
        let models = self
            .settings()?
            .get("models")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let rows: Vec<Value> = models
            .iter()
            .filter_map(Value::as_str)
            .map(|model| {
                let (support, source) = crate::vision::image_support(prefs, model);
                json!({
                    "model": model,
                    "support": match support {
                        crate::vision::ImageSupport::Yes => "yes",
                        crate::vision::ImageSupport::No => "no",
                        crate::vision::ImageSupport::Unknown => "unknown",
                    },
                    "source": source.map(crate::vision::SupportSource::as_str),
                    "marked": prefs
                        .get("vision_support")
                        .and_then(Value::as_object)
                        .and_then(|map| map.get(model))
                        .and_then(Value::as_bool),
                })
            })
            .collect();
        let text = |key: &str| prefs.get(key).and_then(Value::as_str).unwrap_or("");
        Ok(json!({
            "vision_model": text("vision_model"),
            "vision_protocol": text("vision_protocol"),
            "vision_prompt": text("vision_prompt"),
            "models": rows,
        }))
    }

    /// Resolve the configured vision model. Its own route is resolved without a bridge, so the
    /// bridge can never refer back to itself.
    fn vision_bridge(
        &self,
        settings: &crate::vision::BridgeSettings,
    ) -> Result<crate::vision::VisionBridge, String> {
        let route = self
            .route_runtime_config(&settings.model)
            .map_err(|error| format!("the vision model could not be used: {error}"))?;
        let protocol = if settings.protocol.is_empty() {
            route.protocol
        } else {
            settings.protocol.clone()
        };
        Ok(crate::vision::VisionBridge {
            model: route.model,
            protocol,
            api_key: route.api_key,
            base_url: route.base_url,
            max_image_bytes: settings.max_image_mb as usize * 1024 * 1024,
            max_tokens: settings.max_tokens,
            timeout_secs: settings.timeout_secs,
            prompt: settings.prompt.clone(),
        })
    }

    /// Apply a vision settings patch and return the saved state.
    pub fn set_vision_settings(&self, patch: &Value) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_vision_settings(&mut file.prefs, patch)?;
        self.write_authority(&file)?;
        Ok(json!({"ok": true}))
    }

    fn route_runtime_config(&self, requested_model: &str) -> Result<RuntimeConfig, String> {
        let file = self.read_authority()?;
        let prefs = &file.prefs;
        let secrets = &file.secrets;
        let model_id = if requested_model.trim().is_empty() {
            prefs
                .get("default_model")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
        } else {
            requested_model.trim()
        };
        if model_id.is_empty() {
            return Err("no model configured".to_string());
        }
        let (provider_name, provider_model) = self.route_model(model_id, prefs);
        let descriptor = self.descriptor(&provider_name, prefs)?;
        let profile = self.resolved_profile(&provider_name, secrets)?;
        let profile_protocol = profile
            .get("protocol")
            .and_then(Value::as_str)
            .unwrap_or(&descriptor.protocol);
        let base_url = profile
            .get("base_url")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or(&descriptor.base_url)
            .trim()
            .trim_end_matches('/')
            .to_string();
        let api_key = self.profile_api_key(&descriptor, &profile, &base_url);
        if api_key.is_empty() {
            return Err(format!("provider {} is not configured", descriptor.name));
        }
        let protocol = match profile_protocol {
            ANTHROPIC_PROTOCOL => "anthropic",
            OPENAI_PROTOCOL => {
                let mode = profile.get("api_mode").and_then(Value::as_str).unwrap_or(
                    if descriptor.name == "openai" {
                        "responses"
                    } else {
                        "chat"
                    },
                );
                if mode == "responses" {
                    "openai_responses"
                } else {
                    "openai_chat"
                }
            }
            other => return Err(format!("unsupported provider protocol: {other}")),
        };
        let model_settings = prefs
            .get("model_settings")
            .and_then(Value::as_object)
            .and_then(|settings| settings.get(model_id))
            .cloned()
            .unwrap_or_else(|| json!({}));
        Ok(RuntimeConfig {
            model_id: model_id.to_string(),
            model: provider_model,
            protocol: protocol.to_string(),
            api_key,
            base_url,
            model_settings,
            ..RuntimeConfig::default()
        })
    }

    pub fn settings(&self) -> Result<Value, String> {
        let file = self.read_authority()?;
        let prefs = &file.prefs;
        let secrets = &file.secrets;
        let default_model = prefs
            .get("default_model")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let hidden: HashSet<&str> = prefs
            .get("hidden_models")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let mut models: Vec<String> = Vec::new();
        if !is_nameless_model(&default_model) {
            models.push(default_model.clone());
        }
        for (model, _, _) in MODEL_MATRIX {
            if !hidden.contains(model)
                && self.provider_configured(&self.route_model(model, prefs).0, prefs, secrets)?
                && !models.iter().any(|existing| existing == model)
            {
                models.push((*model).to_string());
            }
        }
        for model in prefs
            .get("models")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|model| !is_nameless_model(model))
        {
            if !hidden.contains(model)
                && self.provider_configured(&self.route_model(model, prefs).0, prefs, secrets)?
                && !models.iter().any(|existing| existing == model)
            {
                models.push(model.to_string());
            }
        }
        let openai_profile = self.resolved_profile("openai", secrets)?;
        let openai_descriptor = self.builtin_descriptor("openai").unwrap();
        let openai_base = openai_profile
            .get("base_url")
            .and_then(Value::as_str)
            .unwrap_or(&openai_descriptor.base_url);
        let env_key = self.env_key_allowed(&openai_descriptor, openai_base)
            && std::env::var(openai_descriptor.env_key).is_ok_and(|key| !key.trim().is_empty());
        let stored_key = openai_profile
            .get("api_key")
            .and_then(Value::as_str)
            .is_some_and(|key| !key.trim().is_empty());
        let labels: Map<String, Value> = MODEL_MATRIX
            .iter()
            .map(|(id, label, _)| ((*id).to_string(), json!(label)))
            .collect();
        let windows: Map<String, Value> = MODEL_MATRIX
            .iter()
            .filter_map(|(id, _, window)| window.map(|value| ((*id).to_string(), json!(value))))
            .collect();
        let product_settings = ProductSettings::snapshot(prefs);
        let mut settings = json!({
            "provider": "openai",
            "model": default_model,
            "models": models,
            "model_labels": labels,
            "model_context_windows": windows,
            "has_key": env_key || stored_key,
            "model_ready": !default_model.is_empty()
                && self.provider_configured(&self.route_model(&default_model, prefs).0, prefs, secrets)?,
            "source": if env_key { Value::String("env".to_string()) } else if stored_key { Value::String("store".to_string()) } else { Value::Null },
            "secrets_path": self.authority_path().to_string_lossy(),
            "secrets_file_protected": SECRETS_FILE_IS_PROTECTED.load(Ordering::Relaxed),
        });
        if let Some(settings_map) = settings.as_object_mut() {
            settings_map.extend(product_settings);
        }
        Ok(settings)
    }

    pub fn protocols(&self) -> Value {
        json!([
            {
                "id": OPENAI_PROTOCOL,
                "title": "OpenAI-compatible",
                "needs_key": false,
                "fields": openai_fields("", false),
                "recommended_model": "",
                "env_key": Value::Null,
                "blurb": "OpenAI-compatible Chat Completions or Responses API",
            },
            {
                "id": ANTHROPIC_PROTOCOL,
                "title": "Anthropic-compatible",
                "needs_key": true,
                "fields": anthropic_fields(""),
                "recommended_model": "claude-fable-5",
                "env_key": Value::Null,
                "blurb": "Anthropic-compatible Messages API",
            }
        ])
    }

    pub fn providers(&self) -> Result<Value, String> {
        let file = self.read_authority()?;
        let prefs = &file.prefs;
        let secrets = &file.secrets;
        let mut rows: Vec<Value> = PROVIDERS
            .iter()
            .map(|descriptor| self.provider_row((*descriptor).into(), false, prefs, secrets))
            .collect::<Result<Vec<_>, _>>()?;
        if let Some(custom) = prefs.get("provider_profiles").and_then(Value::as_object) {
            for (name, meta) in custom {
                if PROVIDERS.iter().any(|descriptor| descriptor.name == name) {
                    continue;
                }
                let protocol = meta
                    .get("protocol")
                    .and_then(Value::as_str)
                    .unwrap_or(OPENAI_PROTOCOL);
                let descriptor = ProviderDescriptor {
                    name: name.clone(),
                    title: name.clone(),
                    protocol: if protocol == ANTHROPIC_PROTOCOL {
                        ANTHROPIC_PROTOCOL.to_string()
                    } else {
                        OPENAI_PROTOCOL.to_string()
                    },
                    base_url: if protocol == ANTHROPIC_PROTOCOL {
                        DEFAULT_ANTHROPIC_URL.to_string()
                    } else {
                        DEFAULT_OPENAI_URL.to_string()
                    },
                    // An unknown user-defined provider gets no suggested model: see the note on
                    // the descriptor builder below.
                    recommended_model: if protocol == ANTHROPIC_PROTOCOL {
                        "claude-fable-5".to_string()
                    } else {
                        String::new()
                    },
                    env_key: String::new(),
                    blurb: "User-defined provider".to_string(),
                };
                rows.push(self.provider_row(descriptor, true, prefs, secrets)?);
            }
        }
        Ok(Value::Array(rows))
    }

    pub fn set_provider(
        &self,
        name: &str,
        protocol: Option<&str>,
        fields: &Value,
    ) -> Result<Value, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("name required".to_string());
        }
        let mut file = self.read_authority()?;
        let prefs = &mut file.prefs;
        if let Some(protocol) = protocol {
            validate_alias(name)?;
            if PROVIDERS.iter().any(|descriptor| descriptor.name == name) {
                return Err(format!("provider already exists: {name}"));
            }
            validate_protocol(protocol)?;
            let profiles = object_mut(prefs, "provider_profiles");
            profiles.insert(
                name.to_string(),
                json!({"protocol": protocol, "preset": false}),
            );
        }
        let descriptor = self.descriptor(name, prefs)?;
        let key = profile_key(name);
        let mut profile = file
            .secrets
            .get(&key)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        profile
            .entry("name".to_string())
            .or_insert_with(|| json!(name));
        profile
            .entry("protocol".to_string())
            .or_insert_with(|| json!(descriptor.protocol));
        profile
            .entry("base_url".to_string())
            .or_insert_with(|| json!(descriptor.base_url));
        if descriptor.protocol == OPENAI_PROTOCOL {
            profile.entry("api_mode".to_string()).or_insert_with(|| {
                json!(if name == "openai" {
                    "responses"
                } else {
                    "chat"
                })
            });
        }
        if let Some(fields) = fields.as_object() {
            for field in ["api_key", "base_url", "api_mode"] {
                if let Some(value) = fields.get(field).and_then(Value::as_str) {
                    let value = value.trim();
                    if !value.is_empty() {
                        profile.insert(field.to_string(), json!(value));
                    }
                }
            }
            if fields
                .get("api_key")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.trim().is_empty())
            {
                profile.insert(
                    "key_set_at".to_string(),
                    json!(time::OffsetDateTime::now_utc().date().to_string()),
                );
            }
        }
        validate_profile(&descriptor, &profile, protocol.is_none())?;
        file.secrets.insert(key, Value::Object(profile));

        let recommended = if name == "openai" {
            descriptor.recommended_model.to_string()
        } else {
            format!("{name}:{}", descriptor.recommended_model)
        };
        self.add_model_pref(prefs, &recommended);
        let current = prefs
            .get("default_model")
            .and_then(Value::as_str)
            .unwrap_or("");
        if current.is_empty()
            || !self.provider_configured(
                &self.route_model(current, prefs).0,
                prefs,
                &file.secrets,
            )?
        {
            prefs.insert("default_model".to_string(), json!(recommended));
        }
        // One atomic commit: provider profile (prefs) + secret together.
        self.write_authority(&file)?;
        Ok(json!({
            "ok": true,
            "provider": name,
            "protocol": descriptor.protocol,
            "recommended_model": descriptor.recommended_model,
        }))
    }

    pub fn remove_provider(&self, name: &str) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        let prefs = &mut file.prefs;
        let custom = prefs
            .get("provider_profiles")
            .and_then(Value::as_object)
            .is_some_and(|profiles| profiles.contains_key(name));
        if !custom && self.builtin_descriptor(name).is_none() {
            return Err(format!("unknown provider: {name}"));
        }
        file.secrets.remove(&profile_key(name));
        if custom {
            if let Some(profiles) = prefs
                .get_mut("provider_profiles")
                .and_then(Value::as_object_mut)
            {
                profiles.remove(name);
            }
            let prefix = format!("{name}:");
            retain_unprefixed_strings(prefs, "models", &prefix);
            retain_unprefixed_strings(prefs, "hidden_models", &prefix);
        }
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "provider": name}))
    }

    pub fn set_default_model(&self, model: &str) -> Result<Value, String> {
        let model = model.trim();
        if is_nameless_model(model) {
            return Err("empty model".to_string());
        }
        let mut file = self.read_authority()?;
        self.add_model_pref(&mut file.prefs, model);
        file.prefs.insert("default_model".to_string(), json!(model));
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    /// The backup model a run falls back to when the requested one cannot be resolved.
    pub fn backup_model(&self) -> Option<String> {
        self.read_authority()
            .ok()
            .and_then(|file| {
                file.prefs
                    .get("backup_model")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .filter(|model| !is_nameless_model(model))
    }

    /// Set the backup model, or clear it with an empty string.
    pub fn set_backup_model(&self, model: &str) -> Result<Value, String> {
        let model = model.trim();
        let mut file = self.read_authority()?;
        if model.is_empty() {
            file.prefs.remove("backup_model");
        } else {
            if is_nameless_model(model) {
                return Err("empty model".to_string());
            }
            self.add_model_pref(&mut file.prefs, model);
            file.prefs.insert("backup_model".to_string(), json!(model));
        }
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    /// The model background and delegated work should execute with, when set.
    pub fn execution_model(&self) -> Option<String> {
        self.read_authority()
            .ok()
            .and_then(|file| {
                file.prefs
                    .get("execution_model")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .filter(|model| !is_nameless_model(model))
    }

    /// Set the execution model, or clear it with an empty string.
    pub fn set_execution_model(&self, model: &str) -> Result<Value, String> {
        let model = model.trim();
        let mut file = self.read_authority()?;
        if model.is_empty() {
            file.prefs.remove("execution_model");
        } else {
            if is_nameless_model(model) {
                return Err("empty model".to_string());
            }
            self.add_model_pref(&mut file.prefs, model);
            file.prefs
                .insert("execution_model".to_string(), json!(model));
        }
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    /// Micros per million tokens for one model: (input, output).
    pub fn model_price(&self, model: &str) -> Option<(f64, f64)> {
        let file = self.read_authority().ok()?;
        let entry = file.prefs.get("model_prices")?.get(model)?;
        Some((
            entry.get("input").and_then(Value::as_f64).unwrap_or(0.0),
            entry.get("output").and_then(Value::as_f64).unwrap_or(0.0),
        ))
    }

    /// Store a model's price in micros per million tokens.
    pub fn set_model_price(&self, model: &str, input: f64, output: f64) -> Result<Value, String> {
        let model = model.trim();
        if is_nameless_model(model)
            || !input.is_finite()
            || !output.is_finite()
            || input < 0.0
            || output < 0.0
        {
            return Err("a model and non-negative prices are required".to_string());
        }
        let mut file = self.read_authority()?;
        let prices = file
            .prefs
            .entry("model_prices".to_string())
            .or_insert_with(|| json!({}));
        let Some(object) = prices.as_object_mut() else {
            return Err("the stored model prices are not an object".to_string());
        };
        object.insert(model.to_string(), json!({"input": input, "output": output}));
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    pub fn add_model(&self, model: &str) -> Result<Value, String> {
        let model = model.trim();
        if is_nameless_model(model) {
            return Err("empty model".to_string());
        }
        let mut file = self.read_authority()?;
        self.add_model_pref(&mut file.prefs, model);
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    pub fn remove_model(&self, model: &str) -> Result<Value, String> {
        let model = model.trim();
        let mut file = self.read_authority()?;
        if file.prefs.get("default_model").and_then(Value::as_str) == Some(model) {
            return Err("default model cannot be hidden".to_string());
        }
        remove_string(&mut file.prefs, "models", model);
        if MODEL_MATRIX.iter().any(|(id, _, _)| *id == model) {
            push_unique(&mut file.prefs, "hidden_models", model);
        }
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    pub fn set_onboarded(&self, is_onboarded: bool) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_onboarded(&mut file.prefs, is_onboarded);
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "onboarded": is_onboarded}))
    }

    pub fn set_language(&self, language: &str) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_language(&mut file.prefs, language);
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    pub fn set_context_bar(&self, is_shown: bool) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_context_bar(&mut file.prefs, is_shown);
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "context_bar": is_shown}))
    }

    pub fn set_sessions_peek(&self, count: i64) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        let value = ProductSettings::set_sessions_peek(&mut file.prefs, count);
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "sessions_peek": value}))
    }

    pub fn set_scratch_base(&self, path: &str) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        let value = ProductSettings::set_scratch_base(&mut file.prefs, path).to_string();
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "scratch_base": value}))
    }

    pub fn set_pdf_settings(&self, patch: &Value) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_pdf_settings(&mut file.prefs, patch)?;
        self.write_authority(&file)?;
        self.settings().map(with_ok)
    }

    pub fn set_compaction_settings(&self, patch: &Value) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_compaction_settings(&mut file.prefs, patch)?;
        self.write_authority(&file)?;
        Ok(json!({"ok": true}))
    }

    /// Apply a network-proxy patch. Returns the settings snapshot so the UI can show
    /// what is now in force (including the freshly detected system proxy) without a
    /// second round trip.
    pub fn set_proxy_settings(&self, patch: &Value) -> Result<Value, String> {
        let mut file = self.read_authority()?;
        ProductSettings::set_proxy_settings(&mut file.prefs, patch)?;
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "proxy": ProxySettings::snapshot(&file.prefs)}))
    }

    /// The proxy policy that applies to a URL, resolved from persisted preferences.
    pub fn proxy_for(&self, url: &str) -> Option<String> {
        let file = self.read_authority().ok()?;
        ProxySettings::from_prefs(&file.prefs).proxy_for(url)
    }

    /// How one outbound URL should leave the machine — the mode's promise, not just the
    /// address: `system` means "probe at call time", `direct` means never proxied, and
    /// `manual` carries the exact address with no fallback. Hosts outside this crate
    /// (the voice-model downloader) consume this so every exit follows one setting.
    pub fn proxy_route(&self, url: &str) -> crate::net::proxy::ProxyRoute {
        match self.read_authority() {
            Ok(file) => ProxySettings::from_prefs(&file.prefs).route_for(url),
            // Unreadable preferences fall back to today's behaviour (the system probe),
            // never to a refusal: a broken settings file must not stop a download.
            Err(_) => crate::net::proxy::ProxyRoute::System,
        }
    }

    pub fn verify_provider(&self, name: &str, fields: &Value) -> Result<Value, String> {
        let file = self.read_authority()?;
        Ok(
            match self.probe_config(name, fields, &file.prefs, &file.secrets) {
                Ok(config) => probe_provider(&config, false),
                Err(error) => json!({"ok": false, "error": error}),
            },
        )
    }

    pub fn fetch_models(&self, name: &str, fields: &Value) -> Result<Value, String> {
        let probed = self.probe_models(name, fields)?;
        self.add_fetched_models(name, &probed)
    }

    /// Ask the provider for its model list. Reads the authority and the network and changes
    /// nothing, so a caller can run it without holding the authority's lock for the whole wait.
    pub fn probe_models(&self, name: &str, fields: &Value) -> Result<Value, String> {
        let file = self.read_authority()?;
        Ok(
            match self.probe_config(name, fields, &file.prefs, &file.secrets) {
                Ok(config) => probe_provider(&config, true),
                Err(error) => json!({"ok": false, "error": error}),
            },
        )
    }

    /// Add the models a probe returned to the user's list. The authority is read again here, so
    /// a change made while the probe was waiting on the network is not overwritten.
    pub fn add_fetched_models(&self, name: &str, probed: &Value) -> Result<Value, String> {
        let Some(models) = probed.get("models").and_then(Value::as_array) else {
            return Ok(probed.clone());
        };
        let mut file = self.read_authority()?;
        let mut added = Vec::new();
        for model in models.iter().filter_map(Value::as_str) {
            let full = format!("{name}:{model}");
            let before = file
                .prefs
                .get("models")
                .and_then(Value::as_array)
                .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(&full)));
            self.add_model_pref(&mut file.prefs, &full);
            if !before {
                added.push(full);
            }
        }
        // Remember what the provider declared about picture input, under the ids the models get here.
        if let Some(declared) = probed.get("image_input").and_then(Value::as_object) {
            let mut known = file
                .prefs
                .get("vision_declared")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            for (model, can_read) in declared {
                known.insert(format!("{name}:{model}"), can_read.clone());
            }
            file.prefs
                .insert("vision_declared".to_string(), Value::Object(known));
        }
        self.write_authority(&file)?;
        Ok(json!({"ok": true, "alias": name, "models": models, "added": added}))
    }

    fn probe_config(
        &self,
        name: &str,
        fields: &Value,
        prefs: &Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<ProbeConfig, String> {
        let descriptor = self.descriptor(name, prefs)?;
        let mut profile = self.resolved_profile(name, secrets)?;
        if let Some(fields) = fields.as_object() {
            for key in ["api_key", "base_url", "api_mode"] {
                if let Some(value) = fields.get(key).and_then(Value::as_str) {
                    if !value.trim().is_empty() {
                        profile.insert(key.to_string(), json!(value.trim()));
                    }
                }
            }
        }
        let base_url = profile
            .get("base_url")
            .and_then(Value::as_str)
            .unwrap_or(&descriptor.base_url)
            .trim_end_matches('/')
            .to_string();
        let api_key = self.profile_api_key(&descriptor, &profile, &base_url);
        if api_key.is_empty() {
            return Err("Enter an API key to test.".to_string());
        }
        let protocol = profile
            .get("protocol")
            .and_then(Value::as_str)
            .unwrap_or(&descriptor.protocol)
            .to_string();
        Ok(ProbeConfig {
            title: descriptor.title.to_string(),
            protocol,
            api_key,
            base_url,
        })
    }

    fn provider_row(
        &self,
        descriptor: ProviderDescriptor,
        is_custom: bool,
        prefs: &Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<Value, String> {
        let custom = is_custom;
        let profile = self.resolved_profile(&descriptor.name, secrets)?;
        let values: Map<String, Value> = ["base_url", "api_mode"]
            .into_iter()
            .filter_map(|key| {
                profile
                    .get(key)
                    .filter(|value| value.as_str().is_some_and(|text| !text.is_empty()))
                    .map(|value| (key.to_string(), value.clone()))
            })
            .collect();
        let fields = if descriptor.protocol == ANTHROPIC_PROTOCOL {
            anthropic_fields(&descriptor.base_url)
        } else {
            openai_fields(&descriptor.base_url, descriptor.name == "openai")
        };
        Ok(json!({
            "name": descriptor.name,
            "title": descriptor.title,
            "needs_key": true,
            "fields": fields,
            "configured": self.provider_configured(&descriptor.name, prefs, secrets),
            "values": values,
            "suggested_models": suggested_models(&descriptor.name),
            "recommended_model": descriptor.recommended_model,
            "blurb": descriptor.blurb,
            "key_set_at": profile.get("key_set_at").cloned().unwrap_or(Value::Null),
            "last_used_at": prefs.get("provider_last_used").and_then(Value::as_object).and_then(|used| used.get(&descriptor.name)).cloned().unwrap_or(Value::Null),
            "custom": custom,
            "protocol": if custom { json!(descriptor.protocol) } else { Value::Null },
            "alias": if custom { json!(descriptor.name) } else { Value::Null },
        }))
    }

    fn provider_configured(
        &self,
        name: &str,
        prefs: &Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<bool, String> {
        let Ok(descriptor) = self.descriptor(name, prefs) else {
            return Ok(false);
        };
        let profile = self.resolved_profile(name, secrets)?;
        let base_url = profile
            .get("base_url")
            .and_then(Value::as_str)
            .unwrap_or(&descriptor.base_url);
        Ok(!self
            .profile_api_key(&descriptor, &profile, base_url)
            .is_empty())
    }

    fn profile_api_key(
        &self,
        descriptor: &ProviderDescriptor,
        profile: &Map<String, Value>,
        base_url: &str,
    ) -> String {
        let stored = profile
            .get("api_key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !stored.is_empty() {
            return stored.to_string();
        }
        if self.env_key_allowed(descriptor, base_url) {
            return std::env::var(&descriptor.env_key)
                .unwrap_or_default()
                .trim()
                .to_string();
        }
        String::new()
    }

    fn env_key_allowed(&self, descriptor: &ProviderDescriptor, base_url: &str) -> bool {
        matches!(descriptor.name.as_str(), "openai" | "anthropic")
            && base_url.trim_end_matches('/') == descriptor.base_url
            && !descriptor.env_key.is_empty()
    }

    fn route_model(&self, model: &str, prefs: &Map<String, Value>) -> (String, String) {
        if let Some((prefix, bare)) = model.split_once(':') {
            if self.descriptor(prefix, prefs).is_ok() {
                return (prefix.to_string(), bare.to_string());
            }
        }
        ("openai".to_string(), model.to_string())
    }

    fn descriptor(
        &self,
        name: &str,
        prefs: &Map<String, Value>,
    ) -> Result<ProviderDescriptor, String> {
        if let Some(descriptor) = self.builtin_descriptor(name) {
            return Ok(descriptor);
        }
        let protocol = prefs
            .get("provider_profiles")
            .and_then(Value::as_object)
            .and_then(|profiles| profiles.get(name))
            .and_then(Value::as_object)
            .and_then(|profile| profile.get("protocol"))
            .and_then(Value::as_str)
            .ok_or_else(|| format!("unknown provider: {name}"))?;
        validate_protocol(protocol)?;
        Ok(ProviderDescriptor {
            name: name.to_string(),
            title: name.to_string(),
            protocol: if protocol == ANTHROPIC_PROTOCOL {
                ANTHROPIC_PROTOCOL.to_string()
            } else {
                OPENAI_PROTOCOL.to_string()
            },
            base_url: if protocol == ANTHROPIC_PROTOCOL {
                DEFAULT_ANTHROPIC_URL.to_string()
            } else {
                DEFAULT_OPENAI_URL.to_string()
            },
            // A user-defined provider is a gateway we know nothing about: it may serve one
            // model or a hundred, under names only its operator knows. Pre-filling a model id
            // here invites a request for a model that does not exist, and a gateway answers
            // that with a client-side rejection — which is indistinguishable, from the client,
            // from a broken provider. An empty recommendation makes the form ask.
            recommended_model: if protocol == ANTHROPIC_PROTOCOL {
                "claude-fable-5".to_string()
            } else {
                String::new()
            },
            env_key: String::new(),
            blurb: "User-defined provider".to_string(),
        })
    }

    fn builtin_descriptor(&self, name: &str) -> Option<ProviderDescriptor> {
        PROVIDERS
            .iter()
            .find(|descriptor| descriptor.name == name)
            .copied()
            .map(Into::into)
    }

    fn resolved_profile(
        &self,
        name: &str,
        secrets: &Map<String, Value>,
    ) -> Result<Map<String, Value>, String> {
        Ok(secrets
            .get(&profile_key(name))
            .and_then(Value::as_object)
            .map(resolve_object)
            .unwrap_or_default())
    }

    fn add_model_pref(&self, prefs: &mut Map<String, Value>, model: &str) {
        remove_string(prefs, "hidden_models", model);
        if !MODEL_MATRIX.iter().any(|(id, _, _)| *id == model) {
            push_unique(prefs, "models", model);
        }
    }
}

/// A model id whose name is missing: empty, or a provider prefix with nothing after it
/// (`alias:`). Such an id has no label to show, so it is never stored or offered.
fn is_nameless_model(model: &str) -> bool {
    let name = model.split_once(':').map_or(model, |(_, rest)| rest);
    name.trim().is_empty()
}

struct ProbeConfig {
    title: String,
    protocol: String,
    api_key: String,
    base_url: String,
}

fn probe_provider(config: &ProbeConfig, should_include_models: bool) -> Value {
    let include_models = should_include_models;
    let url = if config.protocol == ANTHROPIC_PROTOCOL {
        join_api_path(&config.base_url, "models")
    } else {
        format!("{}/models", config.base_url.trim_end_matches('/'))
    };
    let mut request = ureq::get(&url)
        .config()
        .timeout_global(Some(std::time::Duration::from_secs(10)))
        .build();
    if config.protocol == ANTHROPIC_PROTOCOL {
        request = request
            .header("x-api-key", &config.api_key)
            .header("anthropic-version", "2023-06-01");
    } else if !config.api_key.is_empty() {
        request = request.header("Authorization", &format!("Bearer {}", config.api_key));
    }
    match request.call() {
        Ok(mut response) => {
            if !include_models {
                return json!({"ok": true});
            }
            match response.body_mut().read_json::<Value>() {
                Ok(payload) => {
                    let entries: Vec<&Value> = payload
                        .get("data")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .collect();
                    let models: Vec<&str> = entries
                        .iter()
                        .filter_map(|model| model.get("id").and_then(Value::as_str))
                        .collect();
                    // What the provider says about picture input, for the models that say anything.
                    let image_input: Map<String, Value> = entries
                        .iter()
                        .filter_map(|entry| {
                            let id = entry.get("id").and_then(Value::as_str)?;
                            let declared = crate::vision::declared_image_input(entry)?;
                            Some((id.to_string(), json!(declared)))
                        })
                        .collect();
                    json!({"ok": true, "models": models, "image_input": image_input})
                }
                Err(_) => json!({"ok": false, "error": "Provider returned invalid model data."}),
            }
        }
        Err(ureq::Error::StatusCode(401 | 403)) => {
            json!({"ok": false, "error": "Invalid API key."})
        }
        Err(ureq::Error::StatusCode(404)) => json!({
            "ok": false,
            "error": "Model listing is not supported by this endpoint — add a model ID manually."
        }),
        Err(ureq::Error::StatusCode(code)) => json!({
            "ok": false,
            "error": format!("{} returned HTTP {code}.", config.title)
        }),
        Err(error) => json!({
            "ok": false,
            "error": format!("Couldn't reach {} ({}).", config.title, error)
        }),
    }
}

fn openai_fields(base_url: &str, is_official: bool) -> Value {
    let official = is_official;
    let mut fields = vec![
        json!({
            "key": "api_key", "label": if official { "OpenAI API key" } else { "API key" },
            "secret": true, "required": official, "help": "Stored and resolved only by the Rust Runtime.",
            "placeholder": "sk-…", "default": "", "choices": [], "show_when": Value::Null,
        }),
        json!({
            "key": "base_url", "label": "Endpoint", "secret": false, "required": false,
            "help": "OpenAI-compatible base URL.", "placeholder": if base_url.is_empty() { "https://…/v1" } else { base_url },
            "default": base_url, "choices": [], "show_when": Value::Null,
        }),
    ];
    if official {
        fields.push(json!({
            "key": "api_mode", "label": "API mode", "secret": false, "required": false,
            "help": "Responses is the default for OpenAI; compatible endpoints may use Chat Completions.",
            "placeholder": "", "default": "responses", "show_when": Value::Null,
            "choices": [
                {"value": "responses", "label": "Responses API"},
                {"value": "chat", "label": "Chat Completions"}
            ]
        }));
    }
    Value::Array(fields)
}

fn anthropic_fields(base_url: &str) -> Value {
    json!([
        {
            "key": "api_key", "label": "Anthropic API key", "secret": true, "required": true,
            "help": "Stored and resolved only by the Rust Runtime.", "placeholder": "sk-ant-…",
            "default": "", "choices": [], "show_when": Value::Null,
        },
        {
            "key": "base_url", "label": "Endpoint", "secret": false, "required": false,
            "help": "Anthropic-compatible base URL.", "placeholder": if base_url.is_empty() { "https://…" } else { base_url },
            "default": base_url, "choices": [], "show_when": Value::Null,
        }
    ])
}

fn validate_profile(
    descriptor: &ProviderDescriptor,
    profile: &Map<String, Value>,
    should_require_complete: bool,
) -> Result<(), String> {
    let require_complete = should_require_complete;
    if require_complete
        && profile
            .get("api_key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .is_empty()
        && std::env::var(&descriptor.env_key)
            .unwrap_or_default()
            .trim()
            .is_empty()
    {
        return Err("missing: API key".to_string());
    }
    if let Some(mode) = profile.get("api_mode").and_then(Value::as_str) {
        if !matches!(mode, "chat" | "responses") {
            return Err("api_mode must be 'chat' or 'responses'".to_string());
        }
    }
    Ok(())
}

fn validate_protocol(protocol: &str) -> Result<(), String> {
    if matches!(protocol, OPENAI_PROTOCOL | ANTHROPIC_PROTOCOL) {
        Ok(())
    } else {
        Err(format!("unknown protocol: {protocol}"))
    }
}

fn validate_alias(alias: &str) -> Result<(), String> {
    static ALIAS: OnceLock<Regex> = OnceLock::new();
    let regex = ALIAS.get_or_init(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,62}$").unwrap());
    if regex.is_match(alias) {
        Ok(())
    } else {
        Err("Invalid provider alias.".to_string())
    }
}

fn profile_key(name: &str) -> String {
    format!("{PROFILE_PREFIX}{name}")
}

fn resolve_object(input: &Map<String, Value>) -> Map<String, Value> {
    input
        .iter()
        .map(|(key, value)| (key.clone(), resolve_value(value)))
        .collect()
}

fn resolve_value(value: &Value) -> Value {
    match value {
        Value::String(text) => {
            static ENV_REF: OnceLock<Regex> = OnceLock::new();
            let regex =
                ENV_REF.get_or_init(|| Regex::new(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}").unwrap());
            Value::String(
                regex
                    .replace_all(text, |captures: &regex::Captures<'_>| {
                        std::env::var(&captures[1]).unwrap_or_else(|_| captures[0].to_string())
                    })
                    .into_owned(),
            )
        }
        Value::Array(values) => Value::Array(values.iter().map(resolve_value).collect()),
        Value::Object(values) => Value::Object(resolve_object(values)),
        other => other.clone(),
    }
}

fn object_mut<'a>(root: &'a mut Map<String, Value>, key: &str) -> &'a mut Map<String, Value> {
    if !root.get(key).is_some_and(Value::is_object) {
        root.insert(key.to_string(), json!({}));
    }
    root.get_mut(key).unwrap().as_object_mut().unwrap()
}

fn push_unique(root: &mut Map<String, Value>, key: &str, item: &str) {
    if !root.get(key).is_some_and(Value::is_array) {
        root.insert(key.to_string(), json!([]));
    }
    let values = root.get_mut(key).unwrap().as_array_mut().unwrap();
    if !values.iter().any(|value| value.as_str() == Some(item)) {
        values.push(json!(item));
    }
}

fn remove_string(root: &mut Map<String, Value>, key: &str, item: &str) {
    if let Some(values) = root.get_mut(key).and_then(Value::as_array_mut) {
        values.retain(|value| value.as_str() != Some(item));
    }
}

fn retain_unprefixed_strings(root: &mut Map<String, Value>, key: &str, prefix: &str) {
    if let Some(values) = root.get_mut(key).and_then(Value::as_array_mut) {
        values.retain(|value| !value.as_str().is_some_and(|text| text.starts_with(prefix)));
    }
}

fn with_ok(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        object.insert("ok".to_string(), json!(true));
    }
    value
}

fn join_api_path(base_url: &str, endpoint: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if base.ends_with("/v1") {
        format!("{base}/{endpoint}")
    } else {
        format!("{base}/v1/{endpoint}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fetched_models_are_added_against_the_settings_as_they_are_now() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        let probed = json!({"ok": true, "models": ["alpha", "beta"]});
        let first = authority.add_fetched_models("gateway", &probed).unwrap();
        assert_eq!(first["added"], json!(["gateway:alpha", "gateway:beta"]));

        // A change made while a probe was waiting on the network survives the update after it.
        authority.add_model("gateway:gamma").unwrap();
        let second = authority.add_fetched_models("gateway", &probed).unwrap();
        assert_eq!(second["added"], json!([]));
        let models = authority.read_authority().unwrap().prefs["models"].to_string();
        assert!(models.contains("gateway:gamma") && models.contains("gateway:alpha"));

        // A probe that found no list is passed through untouched.
        let failed = json!({"ok": false, "error": "no list"});
        assert_eq!(
            authority.add_fetched_models("gateway", &failed).unwrap(),
            failed
        );
    }

    #[test]
    fn secret_values_never_leave_the_rust_boundary() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "openai",
                None,
                &json!({"api_key": "top-secret", "base_url": DEFAULT_OPENAI_URL}),
            )
            .unwrap();
        let settings = authority.settings().unwrap();
        let providers = authority.providers().unwrap();
        // Settings/providers expose only has_key/source/key_set_at, never the value.
        assert!(!settings.to_string().contains("top-secret"));
        assert!(!providers.to_string().contains("top-secret"));
        assert_eq!(settings["source"], "store");
        assert_eq!(settings["model_ready"], true);
        // The write confirmed owner-only access to the authority file, and the status says so.
        assert_eq!(settings["secrets_file_protected"], true);
        // The secret lives only inside the private authority file.
        let authority_text = fs::read_to_string(temp.path().join("model-authority.json")).unwrap();
        assert!(authority_text.contains("top-secret"));
    }

    #[test]
    fn model_id_resolves_provider_config_inside_rust() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "anthropic",
                None,
                &json!({"api_key": "secret", "base_url": DEFAULT_ANTHROPIC_URL}),
            )
            .unwrap();
        let config = authority
            .resolve_runtime_config("anthropic:claude-sonnet-4-6")
            .unwrap();
        assert_eq!(config.model, "claude-sonnet-4-6");
        assert_eq!(config.protocol, "anthropic");
        assert_eq!(config.base_url, DEFAULT_ANTHROPIC_URL);
        assert_eq!(config.api_key, "secret");
    }

    #[test]
    fn custom_provider_is_persisted_and_removed_with_its_models() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "office-gateway",
                Some(OPENAI_PROTOCOL),
                &json!({"api_key": "secret", "base_url": "https://example.test/v1"}),
            )
            .unwrap();
        authority.add_model("office-gateway:model-a").unwrap();
        let config = authority
            .resolve_runtime_config("office-gateway:model-a")
            .unwrap();
        assert_eq!(config.protocol, "openai_chat");
        assert_eq!(config.model, "model-a");
        authority.remove_provider("office-gateway").unwrap();
        assert!(authority
            .resolve_runtime_config("office-gateway:model-a")
            .is_err());
        assert!(!authority
            .settings()
            .unwrap()
            .to_string()
            .contains("office-gateway:model-a"));
    }

    /// An authority with a gateway whose models are named by the test.
    fn authority_with_models(models: &[&str]) -> (tempfile::TempDir, ModelAuthority) {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "gw",
                Some(OPENAI_PROTOCOL),
                &json!({"api_key": "secret", "base_url": "https://example.test/v1"}),
            )
            .unwrap();
        for model in models {
            authority.add_model(&format!("gw:{model}")).unwrap();
        }
        (temp, authority)
    }

    #[test]
    fn a_model_that_takes_pictures_gets_them_and_one_that_does_not_gets_words() {
        use crate::vision::VisionMode;
        let (_temp, authority) = authority_with_models(&["claude-x", "deepseek-chat"]);
        let native = authority.resolve_runtime_config("gw:claude-x").unwrap();
        assert!(matches!(native.vision, VisionMode::Native));
        assert!(!native.pictures_unproven, "its name speaks for it");

        // Known to be text-only, and no vision model to describe: a note, never the picture.
        let text_only = authority
            .resolve_runtime_config("gw:deepseek-chat")
            .unwrap();
        match &text_only.vision {
            VisionMode::Unavailable(reason) => {
                assert!(reason.contains("no vision model"), "{reason}")
            }
            _ => panic!("a text-only model must not be sent pictures"),
        }
    }

    #[test]
    fn a_model_nothing_speaks_for_is_sent_pictures_and_watched_until_a_vision_model_is_set() {
        use crate::vision::VisionMode;
        let (_temp, authority) = authority_with_models(&["Max", "vision-pro"]);
        let unknown = authority.resolve_runtime_config("gw:Max").unwrap();
        assert!(matches!(unknown.vision, VisionMode::Native));
        assert!(unknown.pictures_unproven);
        assert!(unknown.learn_pictures.is_some());

        // What a request shows is remembered, and then the model is no longer unknown.
        (unknown.learn_pictures.unwrap())(false);
        let learned = authority.resolve_runtime_config("gw:Max").unwrap();
        assert!(matches!(learned.vision, VisionMode::Unavailable(_)));
        assert!(!learned.pictures_unproven);

        // With a vision model set, an unknown or text-only model gets its descriptions.
        authority
            .set_vision_settings(&json!({"vision_model": "gw:vision-pro"}))
            .unwrap();
        let bridged = authority.resolve_runtime_config("gw:Max").unwrap();
        assert!(matches!(bridged.vision, VisionMode::Bridge(_)));
    }

    #[test]
    fn the_users_mark_beats_what_was_learned_and_clearing_it_forgets_both() {
        use crate::vision::VisionMode;
        let (_temp, authority) = authority_with_models(&["Max"]);
        authority.record_picture_support("gw:Max", false).unwrap();
        authority
            .set_vision_settings(&json!({"vision_support": {"gw:Max": true}}))
            .unwrap();
        let marked = authority.resolve_runtime_config("gw:Max").unwrap();
        assert!(matches!(marked.vision, VisionMode::Native));
        assert!(!marked.pictures_unproven);

        authority
            .set_vision_settings(&json!({"vision_support": {"gw:Max": null}}))
            .unwrap();
        let again = authority.resolve_runtime_config("gw:Max").unwrap();
        assert!(
            again.pictures_unproven,
            "back to unknown, as if never learned"
        );
        assert!(authority
            .set_vision_settings(&json!({"vision_support": {"gw:Max": "yes"}}))
            .is_err());
    }

    #[test]
    fn the_settings_page_lists_every_model_with_what_is_known_and_from_where() {
        let (_temp, authority) = authority_with_models(&["Max", "claude-x", "deepseek-chat"]);
        authority.record_picture_support("gw:Max", true).unwrap();
        authority
            .set_vision_settings(&json!({"vision_support": {"gw:deepseek-chat": true}}))
            .unwrap();
        let settings = authority.vision_settings().unwrap();
        let rows = settings["models"].as_array().unwrap();
        let row = |model: &str| {
            rows.iter()
                .find(|row| row["model"] == model)
                .unwrap_or_else(|| panic!("{model} is listed: {settings}"))
                .clone()
        };
        assert_eq!(row("gw:Max")["support"], "yes");
        assert_eq!(row("gw:Max")["source"], "learned");
        assert_eq!(row("gw:Max")["marked"], Value::Null);
        assert_eq!(row("gw:claude-x")["source"], "name");
        assert_eq!(row("gw:deepseek-chat")["support"], "yes");
        assert_eq!(row("gw:deepseek-chat")["source"], "manual");
        assert_eq!(row("gw:deepseek-chat")["marked"], true);
        assert_eq!(settings["vision_model"], "");
    }

    #[test]
    fn what_a_provider_declares_about_pictures_is_kept_under_the_models_routed_ids() {
        use crate::vision::{ImageSupport, SupportSource};
        let (_temp, authority) = authority_with_models(&[]);
        let probed = json!({
            "ok": true,
            "models": ["alpha", "beta"],
            "image_input": {"alpha": true, "beta": false},
        });
        authority.add_fetched_models("gw", &probed).unwrap();
        let file = authority.read_authority().unwrap();
        assert_eq!(
            crate::vision::image_support(&file.prefs, "gw:alpha"),
            (ImageSupport::Yes, Some(SupportSource::Declared))
        );
        assert_eq!(
            crate::vision::image_support(&file.prefs, "gw:beta"),
            (ImageSupport::No, Some(SupportSource::Declared))
        );
    }

    #[test]
    fn provider_profile_and_secret_commit_in_one_atomic_write() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "openai",
                None,
                &json!({"api_key": "top-secret", "base_url": DEFAULT_OPENAI_URL}),
            )
            .unwrap();
        let authority_path = temp.path().join("model-authority.json");
        let text = fs::read_to_string(&authority_path).unwrap();
        // The secret and the prefs-side default model share one file.
        assert!(text.contains("top-secret"));
        assert!(text.contains("default_model"));
        // No retired dual-authority production files exist.
        assert!(!temp.path().join("prefs.json").exists());
        assert!(!temp.path().join("secrets.json").exists());
    }

    #[test]
    fn corrupt_authority_blocks_mutation_without_overwrite() {
        let temp = tempfile::tempdir().unwrap();
        let authority_path = temp.path().join("model-authority.json");
        // Boot clean, then corrupt the authority after it is established.
        let authority = ModelAuthority::open(temp.path()).unwrap();
        fs::write(&authority_path, b"{corrupt").unwrap();
        assert!(authority
            .set_provider(
                "openai",
                None,
                &json!({"api_key": "new", "base_url": DEFAULT_OPENAI_URL}),
            )
            .is_err());
        // The corrupt authority is preserved, not overwritten by the mutation.
        assert_eq!(fs::read(&authority_path).unwrap(), b"{corrupt");
    }

    #[cfg(unix)]
    #[test]
    fn model_authority_file_is_persisted_private() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        authority
            .set_provider(
                "openai",
                None,
                &json!({"api_key": "k", "base_url": DEFAULT_OPENAI_URL}),
            )
            .unwrap();
        let mode = fs::metadata(temp.path().join("model-authority.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }
}

#[cfg(test)]
mod nameless_model_tests {
    use super::*;

    #[test]
    fn a_transcripts_usage_is_summed_and_priced() {
        let messages = vec![
            json!({"role": "assistant", "usage": {"input_tokens": 1000, "output_tokens": 500}}),
            json!({"role": "tool"}),
            json!({"role": "assistant", "usage": {"input_tokens": 2000, "output_tokens": 1500}}),
        ];
        let unpriced = summarize_usage(&messages, None);
        assert_eq!(unpriced["input_tokens"], 3000);
        assert_eq!(unpriced["output_tokens"], 2000);
        assert_eq!(unpriced["model_calls"], 2);
        assert_eq!(unpriced["priced"], false);
        // 1000 micros per million tokens: 5000 tokens cost 5 micros.
        let priced = summarize_usage(&messages, Some((1000.0, 1000.0)));
        assert_eq!(priced["cost_micros"], 5);
        assert_eq!(priced["priced"], true);
    }

    #[test]
    fn a_model_price_persists() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        assert_eq!(authority.model_price("mock:model"), None);
        authority.set_model_price("mock:model", 3.0, 15.0).unwrap();
        let reopened = ModelAuthority::open(temp.path()).unwrap();
        assert_eq!(reopened.model_price("mock:model"), Some((3.0, 15.0)));
        assert!(reopened.set_model_price("", 1.0, 1.0).is_err());
        assert!(reopened.set_model_price("mock:model", -1.0, 1.0).is_err());
    }

    #[test]
    fn the_execution_model_persists_and_can_be_cleared() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        assert_eq!(authority.execution_model(), None);
        authority.set_execution_model("mock:exec").unwrap();
        assert_eq!(authority.execution_model().as_deref(), Some("mock:exec"));
        let reopened = ModelAuthority::open(temp.path()).unwrap();
        assert_eq!(reopened.execution_model().as_deref(), Some("mock:exec"));
        reopened.set_execution_model("").unwrap();
        assert_eq!(reopened.execution_model(), None);
    }

    #[test]
    fn the_backup_model_persists_and_can_be_cleared() {
        let temp = tempfile::tempdir().unwrap();
        let authority = ModelAuthority::open(temp.path()).unwrap();
        assert_eq!(authority.backup_model(), None);
        authority.set_backup_model("mock:backup").unwrap();
        assert_eq!(authority.backup_model().as_deref(), Some("mock:backup"));
        let reopened = ModelAuthority::open(temp.path()).unwrap();
        assert_eq!(reopened.backup_model().as_deref(), Some("mock:backup"));
        reopened.set_backup_model("").unwrap();
        assert_eq!(reopened.backup_model(), None);
    }

    #[test]
    fn an_alias_with_no_model_name_is_not_a_model() {
        assert!(is_nameless_model(""));
        assert!(is_nameless_model("alias:"));
        assert!(is_nameless_model("alias:   "));
        assert!(!is_nameless_model("alias:Air"));
        assert!(!is_nameless_model("Air"));
    }
}
