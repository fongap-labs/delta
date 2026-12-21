//! Reproducible local performance baseline.
//!
//! One machine, one build, one JSON document: core open, native tool dispatch,
//! run cancellation, and process cold start with idle working set. Run it before
//! and after an optimization and compare the two documents; the targets are
//! exploratory, so the harness records facts instead of claiming them.
//!
//! CI duration cannot be observed from inside the process: pass it with
//! `--ci-seconds` when recording a run.
//!
//! ```text
//! cargo run --release --bin delta-bench -- --iterations 20 --label next@abc123
//! ```

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use delta_core::headless_control::{EventHub, HeadlessHttpServer};
use delta_core::{
    ApplicationStore, AutomationStore, CapabilityControl, CapabilityGrants, CapabilityHost,
    CapabilityJob, CapabilityRegistration, CoreControlPlane, EventSink, McpStore, MemoryStore,
    ModelAuthority, RuntimeAuthorities, RuntimeStartRequest, SideEffectState, SkillStore, ToolCall,
    ToolExecutionContext, ToolExecutor, ToolExitState,
};
use serde_json::{json, Value};
use uuid::Uuid;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(index) = args.iter().position(|arg| arg == "--child") {
        let dir = args
            .get(index + 1)
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("delta-bench-child"));
        run_child(&dir);
        return;
    }
    let iterations = arg_value(&args, "--iterations")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(20)
        .max(1);
    let ci_seconds = arg_value(&args, "--ci-seconds").and_then(|value| value.parse::<f64>().ok());
    let label = arg_value(&args, "--label").unwrap_or_else(|| "unlabelled".to_string());

    let open = measure(iterations, || {
        let dir = fresh_dir("open");
        let plane = CoreControlPlane::open(&dir).expect("open the core");
        drop(plane);
        discard(&dir);
    });
    let tool_dispatch = measure_tool_dispatch(iterations.saturating_mul(10));
    let parallel_dispatch = measure_parallel_dispatch(iterations.saturating_mul(10));
    let cancel = measure_cancel(iterations.min(10));
    let authority_open = measure_open_ab();
    let recovery = measure_recovery(iterations.min(50));
    let interaction = measure_interaction(iterations.saturating_mul(5));
    let (cold_start, idle) = measure_cold_start(iterations.min(10));
    let startup = measure_startup(iterations);
    let (self_test, core_idle_memory) = {
        let dir = fresh_dir("self-test");
        let plane = CoreControlPlane::open(&dir).expect("open for the self-test");
        let samples = measure(iterations, || {
            plane.portable_self_test().expect("self-test")
        });
        let memory = working_set_kb();
        discard(&dir);
        (samples, memory)
    };
    let self_test_parts = self_test_parts(iterations);
    let context_budget = measure_context_budget();
    let idle_kb = |samples: &Samples| {
        if samples.0.is_empty() {
            Value::Null
        } else {
            samples.json("kB")
        }
    };

    let report = json!({
        "label": label,
        "generated_at": now_ts(),
        "profile": if cfg!(debug_assertions) { "debug" } else { "release" },
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "iterations": iterations,
        "metrics": {
            "core_open_ms": open.json("ms"),
            "tool_dispatch_ms": tool_dispatch.json("ms"),
            "parallel_tool_dispatch": parallel_dispatch,
            "cancel_ms": cancel.json("ms"),
            "authority_open_parallel": authority_open,
            "recovery": recovery,
            "interaction_ms": interaction,
            "cold_start_ms": cold_start.json("ms"),
            "idle_working_set_baseline_kb": idle_kb(&idle.baseline),
            "idle_working_set_after_open_kb": idle_kb(&idle.after_open),
            "idle_working_set_kb": idle_kb(&idle.after_ready),
            "core_idle_working_set_kb": core_idle_memory.map_or(Value::Null, |kb| json!(kb)),
            "startup_breakdown_ms": startup,
            "self_test_ms": self_test.json("ms"),
            "self_test_breakdown_ms": self_test_parts,
            "context_budget": context_budget,
            "ci_seconds": ci_seconds.map(|value| json!({"value": value, "source": "supplied with --ci-seconds"})),
        },
        "notes": [
            "Compare runs with the same iterations, hardware, profile and task set.",
            "cancel_ms waits for the runtime to settle after runtime_cancel; the provider socket is abandoned by design.",
            "idle_working_set_baseline_kb is the child's working set before any authority opens; null off Windows.",
            "idle_working_set_after_open_kb is the child's working set right after core open, before the self-test; null off Windows.",
            "idle_working_set_kb is the child's working set right after core open and self-test; null off Windows.",
            "core_idle_working_set_kb is this process's working set with a core open; null off Windows.",
            "parallel_tool_dispatch compares one thread with four threads over the same total number of native reads.",
            "context_budget uses the provider-neutral token estimate (context_engine), not billed tokens: it records the compaction input bound and the memory-injection cost.",
            "AppContainer sandbox tests are environment-limited and are not part of this harness.",
        ],
    });
    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}

/// Context-engineering budget on a synthetic long session: what compaction may
/// hand the summarizer, and what memory injection costs per turn. Token counts
/// are the provider-neutral estimate, not billed tokens.
fn measure_context_budget() -> Value {
    let body =
        "The quarterly report is attached and the finance figures must be reconciled. ".repeat(20);
    let mut messages = vec![json!({"role": "system", "content": "You are Delta."})];
    for index in 0..200 {
        let role = if index % 2 == 0 { "user" } else { "assistant" };
        messages.push(json!({
            "role": role,
            "content": format!("turn {index}: {body}"),
        }));
    }
    let transcript_tokens =
        delta_core::context_engine::estimate_request_tokens(&messages, None, None);
    let unbudgeted = delta_core::context_engine::compaction_prompt(&messages, None);
    let window = 128_000_u64;
    let budgeted =
        delta_core::context_engine::budgeted_compaction_prompt(&messages, Some(window), None);
    let prompt_tokens = |text: &str| {
        delta_core::context_engine::estimate_value_tokens(&Value::String(text.to_string()))
    };
    let unbudgeted_tokens = prompt_tokens(&unbudgeted);
    let budgeted_tokens = prompt_tokens(&budgeted);
    let reduction: f64 = if unbudgeted_tokens == 0 {
        0.0
    } else {
        (1.0 - budgeted_tokens as f64 / unbudgeted_tokens as f64) * 100.0
    };
    let total_reduction: f64 = if transcript_tokens == 0 {
        0.0
    } else {
        (1.0 - budgeted_tokens as f64 / transcript_tokens as f64) * 100.0
    };

    let memories: Vec<Value> = (0..8)
        .map(|id| {
            json!({
                "id": id,
                "content": "the finance report lives in D:/finance and is reviewed quarterly ".repeat(8),
                "summary": "",
            })
        })
        .collect();
    let selected = delta_core::context_engine::select_memories(
        &memories,
        "where is the finance report?",
        delta_core::context_engine::MEMORY_INJECTION_LIMIT,
    );
    let block = delta_core::context_engine::memory_context("Answer briefly.", &selected)
        .unwrap_or_default();
    json!({
        "messages": messages.len(),
        "transcript_tokens": transcript_tokens,
        "compaction_prompt_tokens_unbudgeted": unbudgeted_tokens,
        "compaction_prompt_tokens_budgeted": budgeted_tokens,
        "compaction_budgeted_reduction_pct": (reduction * 10.0).round() / 10.0,
        "compaction_total_reduction_pct": (total_reduction * 10.0).round() / 10.0,
        "model_window_tokens": window,
        "memory": {
            "selected": selected.len(),
            "block_chars": block.chars().count(),
            "block_tokens": prompt_tokens(&block),
            "max_chars": delta_core::context_engine::MEMORY_INJECTION_MAX_CHARS,
        },
    })
}

fn arg_value(args: &[String], name: &str) -> Option<String> {
    let index = args.iter().position(|arg| arg == name)?;
    args.get(index + 1).cloned()
}

fn now_ts() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(0.0)
}

fn fresh_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("delta-bench-{label}-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create a bench directory");
    dir
}

fn discard(dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
}

struct Samples(Vec<f64>);

impl Samples {
    fn new(mut values: Vec<f64>) -> Self {
        values.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
        Self(values)
    }

    fn percentile(&self, percentile: f64) -> f64 {
        if self.0.is_empty() {
            return 0.0;
        }
        let rank = (percentile / 100.0) * (self.0.len() - 1) as f64;
        let low = rank.floor() as usize;
        let high = rank.ceil() as usize;
        let weight = rank - low as f64;
        self.0[low] * (1.0 - weight) + self.0[high] * weight
    }

    fn json(&self, unit: &str) -> Value {
        let round = |value: f64| (value * 100.0).round() / 100.0;
        json!({
            "unit": unit,
            "count": self.0.len(),
            "median": round(self.percentile(50.0)),
            "p95": round(self.percentile(95.0)),
            "min": round(self.0.first().copied().unwrap_or(0.0)),
            "max": round(self.0.last().copied().unwrap_or(0.0)),
        })
    }
}

/// Time `iterations` runs of `f` in milliseconds, after one warm-up call.
fn measure(iterations: usize, mut f: impl FnMut()) -> Samples {
    f();
    let mut samples = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let started = Instant::now();
        f();
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    Samples::new(samples)
}

fn measure_store(iterations: usize, open: impl Fn(&Path)) -> Samples {
    measure(iterations, || {
        let dir = fresh_dir("store");
        open(&dir);
        discard(&dir);
    })
}

/// Reopen an authority that already exists: the cost every later start pays.
fn measure_store_warm(iterations: usize, open: impl Fn(&Path)) -> Samples {
    let dir = fresh_dir("warm");
    open(&dir);
    let samples = measure(iterations, || open(&dir));
    discard(&dir);
    samples
}

/// Which authority dominates `core_open_ms`. Each store is opened alone on a fresh
/// directory, so the numbers are comparable to each other, not a sum of the whole.
fn measure_startup(iterations: usize) -> Value {
    json!({
        "runtime_authorities": measure_store(iterations, |dir| {
            RuntimeAuthorities::open(dir).expect("runtime authorities");
        }).json("ms"),
        "model_authority": measure_store(iterations, |dir| {
            ModelAuthority::open(dir).expect("model authority");
        }).json("ms"),
        "application": measure_store(iterations, |dir| {
            ApplicationStore::open(dir).expect("application store");
        }).json("ms"),
        "memory": measure_store(iterations, |dir| {
            MemoryStore::open(dir).expect("memory store");
        }).json("ms"),
        "mcp": measure_store(iterations, |dir| {
            McpStore::open(dir).expect("mcp store");
        }).json("ms"),
        "skills": measure_store(iterations, |dir| {
            SkillStore::open(dir).expect("skill store");
        }).json("ms"),
        "automation": measure_store(iterations, |dir| {
            AutomationStore::open(dir).expect("automation store");
        }).json("ms"),
        "library": measure_store(iterations, |dir| {
            delta_core::retrieval::Library::open(dir).expect("library");
        }).json("ms"),
        "capability_host": measure(iterations, || {
            let _ = CapabilityHost::product_defaults().expect("capability host");
        }).json("ms"),
        "runtime_authorities_warm": measure_store_warm(iterations, |dir| {
            RuntimeAuthorities::open(dir).expect("runtime authorities");
        }).json("ms"),
        "memory_warm": measure_store_warm(iterations, |dir| {
            MemoryStore::open(dir).expect("memory store");
        }).json("ms"),
        "library_warm": measure_store_warm(iterations, |dir| {
            delta_core::retrieval::Library::open(dir).expect("library");
        }).json("ms"),
        "automation_warm": measure_store_warm(iterations, |dir| {
            AutomationStore::open(dir).expect("automation store");
        }).json("ms"),
    })
}

fn self_test_parts(iterations: usize) -> Value {
    use std::sync::atomic::AtomicBool;
    let dir = fresh_dir("self-test-parts");
    let plane = CoreControlPlane::open(&dir).expect("open for the self-test parts");
    let workspace = dir.join("workspace");
    std::fs::create_dir_all(&workspace).expect("self-test workspace");
    std::fs::write(workspace.join("probe.txt"), "delta-runtime-ready").expect("probe file");
    let workspace_text = workspace.to_string_lossy().to_string();

    let settings = measure(iterations, || {
        let _ = plane
            .models()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .settings()
            .expect("model settings");
    });
    let providers = measure(iterations, || {
        let _ = plane
            .models()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .providers()
            .expect("provider rows");
    });
    let protocols = measure(iterations, || {
        let _ = plane
            .models()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .protocols();
    });
    let file_io = measure(iterations, || {
        let path = workspace.join("probe.txt");
        std::fs::write(&path, "delta-runtime-ready").expect("write the probe");
        let _ = std::fs::read_to_string(&path).expect("read the probe");
    });
    let execute = measure(iterations, || {
        let result = plane.capabilities().execute(
            &ToolCall {
                id: "bench-self-test".to_string(),
                name: "read_file".to_string(),
                arguments: json!({"path": "probe.txt"}),
            },
            &ToolExecutionContext {
                session_id: "bench-self-test".to_string(),
                run_id: "bench-self-test".to_string(),
                workspace: Some(workspace_text.clone()),
                timeout: Duration::from_secs(5),
                cancel: Arc::new(AtomicBool::new(false)),
                progress: Arc::new(|_| {}),
                secrets: Default::default(),
                proxy: None,
            },
        );
        assert!(matches!(result.state, ToolExitState::Completed));
    });
    discard(&dir);
    json!({
        "settings": settings.json("ms"),
        "providers": providers.json("ms"),
        "protocols": protocols.json("ms"),
        "file_io": file_io.json("ms"),
        "execute": execute.json("ms"),
    })
}

fn dispatch_setup(label: &str) -> (PathBuf, CapabilityRegistration, String, CapabilityGrants) {
    let dir = fresh_dir(label);
    let workspace_dir = dir.join("workspace");
    std::fs::create_dir_all(&workspace_dir).expect("create the bench workspace");
    let mut content = String::new();
    while content.len() < 64 * 1024 {
        content.push_str("delta bench line 0123456789\n");
    }
    std::fs::write(workspace_dir.join("bench.txt"), content).expect("write the bench file");
    let workspace = workspace_dir.to_string_lossy().to_string();
    let host = CapabilityHost::product_defaults().expect("product tools");
    let registration = host
        .registration("read_file")
        .expect("read_file is a product tool");
    let grants = CapabilityGrants {
        read_roots: vec![workspace.clone()],
        ..CapabilityGrants::default()
    };
    (dir, registration, workspace, grants)
}

fn dispatch_once(
    registration: &CapabilityRegistration,
    workspace: &str,
    grants: &CapabilityGrants,
) {
    let job = CapabilityJob::new(
        &registration.capability_id,
        "bench-job",
        json!({"path": "bench.txt"}),
    )
    .workspace(workspace)
    .grants(grants.clone());
    let control = CapabilityControl::new(
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
        Arc::new(|_: delta_core::CapabilityProgress| {}),
    );
    let result = registration.runner.run(&job, &control);
    assert!(
        matches!(result.state, delta_core::CapabilityExitState::Completed),
        "read_file did not complete: {:?}",
        result.state
    );
}

fn measure_tool_dispatch(iterations: usize) -> Samples {
    let (dir, registration, workspace, grants) = dispatch_setup("tool");
    let samples = measure(iterations, || {
        dispatch_once(&registration, &workspace, &grants)
    });
    discard(&dir);
    samples
}

fn time_dispatches(
    registration: &CapabilityRegistration,
    workspace: &str,
    grants: &CapabilityGrants,
    total: usize,
    threads: usize,
) -> f64 {
    let started = Instant::now();
    let barrier = std::sync::Barrier::new(threads);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            let barrier = &barrier;
            scope.spawn(move || {
                barrier.wait();
                for _ in 0..(total / threads) {
                    dispatch_once(registration, workspace, grants);
                }
            });
        }
    });
    started.elapsed().as_secs_f64().max(f64::EPSILON)
}

/// Same work on one thread and on four, repeated so one noisy timing cannot decide
/// the reported speedup. Reported from the median of each side.
fn measure_parallel_dispatch(iterations: usize) -> Value {
    // A 200-operation run is dominated by thread startup, so the steady-state
    // workload is larger. The ratio itself is not stable on a hybrid CPU: the
    // full spread is reported next to the median instead of a single number.
    let total = iterations.max(2_000);
    let repeats = 5;
    let (dir, registration, workspace, grants) = dispatch_setup("parallel");
    let mut sequential = Vec::with_capacity(repeats);
    let mut parallel = Vec::with_capacity(repeats);
    let mut ratios = Vec::with_capacity(repeats);
    for _ in 0..repeats {
        let one = time_dispatches(&registration, &workspace, &grants, total, 1);
        let four = time_dispatches(&registration, &workspace, &grants, total, 4);
        sequential.push(one);
        parallel.push(four);
        // Paired per repeat: both sides see the same machine state.
        ratios.push(one / four);
    }
    discard(&dir);
    let median = |mut values: Vec<f64>| {
        values.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
        values[values.len() / 2]
    };
    let round = |value: f64| (value * 100.0).round() / 100.0;
    let sequential = median(sequential);
    let parallel = median(parallel);
    let ratios = {
        let mut sorted = ratios.clone();
        sorted.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
        sorted
    };
    json!({
        "operations": total,
        "repeats": repeats,
        "threads": 4,
        "sequential_ops_per_sec": (total as f64 / sequential).round(),
        "parallel_ops_per_sec": (total as f64 / parallel).round(),
        "speedup": round(median(ratios.clone())),
        "speedup_min": round(ratios[0]),
        "speedup_max": round(ratios[ratios.len() - 1]),
        "speedup_samples": ratios.iter().map(|value| round(*value)).collect::<Vec<_>>(),
    })
}

struct NullSink;

impl EventSink for NullSink {
    fn emit(&self, _frame: Value) -> Result<(), String> {
        Ok(())
    }
}

/// Recovery must close an interrupted run, turn an in-flight side effect into
/// `Uncertain` and never replay it. A tampered ledger must be refused whole.
fn measure_recovery(iterations: usize) -> Value {
    let mut safe = 0_usize;
    let mut swept = 0_usize;
    let mut refused = 0_usize;
    for _ in 0..iterations {
        let dir = fresh_dir("recovery");
        let authorities = RuntimeAuthorities::open(&dir).expect("recovery authorities");
        {
            let ledger_handle = authorities.ledger();
            let ledger = ledger_handle.lock().unwrap();
            ledger
                .transition(
                    "run-bench",
                    "run.started",
                    "user",
                    now_ts(),
                    &json!({"kind": "run"}),
                    "",
                )
                .unwrap();
        }
        {
            let idempotency_handle = authorities.idempotency();
            let idempotency = idempotency_handle.lock().unwrap();
            let args = json!({"path": "a.txt"});
            idempotency
                .record_planned("run-bench", "call-1", "write_file", &args)
                .unwrap();
            idempotency.mark_executing("run-bench", "call-1").unwrap();
        }
        let report = authorities
            .recover_interrupted_runs()
            .expect("recover an interrupted run");
        let idempotency_handle = authorities.idempotency();
        let entry = idempotency_handle
            .lock()
            .unwrap()
            .get("run-bench", "call-1")
            .unwrap()
            .unwrap();
        if report.interrupted_runs == vec!["run-bench".to_string()]
            && entry.state == SideEffectState::Uncertain
        {
            safe += 1;
        }
        swept += report.swept_side_effects.len();
        discard(&dir);

        // The same shape, but the ledger is rewritten behind the authority's back.
        let dir = fresh_dir("recovery-tamper");
        let authorities = RuntimeAuthorities::open(&dir).expect("tamper authorities");
        {
            let ledger_handle = authorities.ledger();
            let ledger = ledger_handle.lock().unwrap();
            ledger
                .transition(
                    "run-bench",
                    "run.started",
                    "user",
                    now_ts(),
                    &json!({"kind": "run"}),
                    "",
                )
                .unwrap();
        }
        {
            let connection = rusqlite::Connection::open(dir.join("run_events.db")).unwrap();
            connection
                .execute(
                    "UPDATE run_events SET payload = '{\"kind\":\"tampered\"}' WHERE run_id = 'run-bench' AND seq = (SELECT MIN(seq) FROM run_events WHERE run_id = 'run-bench')",
                    [],
                )
                .unwrap();
        }
        if authorities.recover_interrupted_runs().is_err() {
            refused += 1;
        }
        discard(&dir);
    }
    json!({
        "runs": iterations,
        "safe_recoveries": safe,
        "recovery_rate": if iterations == 0 { 0.0 } else { safe as f64 / iterations as f64 },
        "swept_side_effects": swept,
        "tamper_cases": iterations,
        "tamper_refused": refused,
    })
}

/// Round trip of a control-plane request over HTTP: the remote UI's basic interaction.
fn measure_interaction(iterations: usize) -> Value {
    let dir = fresh_dir("interaction");
    let plane = Arc::new(CoreControlPlane::open(&dir).expect("interaction core"));
    let hub = Arc::new(EventHub::default());
    let server = HeadlessHttpServer::start(plane, hub, "127.0.0.1:0", "bench".to_string())
        .expect("interaction server");
    let url = format!("http://{}/healthz", server.address());
    // One agent keeps the connection alive, so the sample is the request path,
    // not a fresh TCP handshake every time.
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let samples = measure(iterations, || {
        let mut response = agent
            .get(&url)
            .header("Authorization", "Bearer bench")
            .call()
            .expect("healthz");
        assert_eq!(response.status().as_u16(), 200);
        let body = response.body_mut().read_to_string().expect("healthz body");
        assert!(body.contains("\"ok\":true"), "{body}");
    });
    drop(server);
    discard(&dir);
    samples.json("ms")
}

/// Apples-to-apples: the same four authorities opened one after another and
/// then at the same time, on fresh directories, median of repeats.
fn measure_open_ab() -> Value {
    let repeats = 7;
    let mut sequential = Vec::with_capacity(repeats);
    let mut parallel = Vec::with_capacity(repeats);
    for _ in 0..repeats {
        let dir = fresh_dir("open-ab");
        let started = Instant::now();
        {
            let _ = RuntimeAuthorities::open(&dir).unwrap();
            let _ = MemoryStore::open(&dir).unwrap();
            let _ = delta_core::retrieval::Library::open(&dir).unwrap();
            let _ = AutomationStore::open(&dir).unwrap();
        }
        sequential.push(started.elapsed().as_secs_f64());
        discard(&dir);

        let dir = fresh_dir("open-ab");
        let started = Instant::now();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let _ = RuntimeAuthorities::open(&dir).unwrap();
            });
            scope.spawn(|| {
                let _ = MemoryStore::open(&dir).unwrap();
            });
            scope.spawn(|| {
                let _ = delta_core::retrieval::Library::open(&dir).unwrap();
            });
            scope.spawn(|| {
                let _ = AutomationStore::open(&dir).unwrap();
            });
        });
        parallel.push(started.elapsed().as_secs_f64());
        discard(&dir);
    }
    let median = |mut values: Vec<f64>| {
        values.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
        values[values.len() / 2]
    };
    let sequential = median(sequential);
    let parallel = median(parallel);
    json!({
        "repeats": repeats,
        "sequential_ms": (sequential * 1000.0 * 100.0).round() / 100.0,
        "parallel_ms": (parallel * 1000.0 * 100.0).round() / 100.0,
        "speedup": ((sequential / parallel) * 100.0).round() / 100.0,
    })
}

fn measure_cancel(iterations: usize) -> Samples {
    let mut samples = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        samples.push(cancel_once());
    }
    Samples::new(samples)
}

/// Start a run against a provider that accepts the request and never answers,
/// then cancel it and wait for the runtime to settle.
fn cancel_once() -> f64 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind the stalling provider");
    let address = listener.local_addr().expect("stalling provider address");
    let (accepted_tx, accepted_rx) = mpsc::channel();
    thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let _ = accepted_tx.send(());
            let mut buffer = [0_u8; 4096];
            while matches!(stream.read(&mut buffer), Ok(count) if count > 0) {}
        }
    });

    let dir = fresh_dir("cancel");
    let workspace = dir.join("workspace");
    std::fs::create_dir_all(&workspace).expect("create the cancel workspace");
    let authority = ModelAuthority::open(&dir).expect("open the model authority");
    authority
        .set_provider(
            "bench",
            Some("openai"),
            &json!({
                "base_url": format!("http://{address}/v1"),
                "api_key": "bench-key",
                "api_mode": "chat",
            }),
        )
        .expect("configure the bench provider");
    authority
        .add_model("bench:bench-model")
        .expect("add the model");
    authority
        .set_default_model("bench:bench-model")
        .expect("set the default");

    let plane = Arc::new(CoreControlPlane::open(&dir).expect("open the core"));
    plane
        .set_egress_default("open", true)
        .expect("choose an egress level");
    let session = "bench-cancel";
    plane
        .ensure_session(
            session,
            Some(workspace.to_string_lossy().as_ref()),
            "bench:bench-model",
        )
        .expect("ensure the session");
    assert_eq!(
        plane.set_unattended(session, true).expect("unattended")["ok"],
        true
    );
    let started = plane.start_runtime(
        RuntimeStartRequest {
            session_id: session.to_string(),
            model_id: "bench:bench-model".to_string(),
            user_input: "bench cancel".to_string(),
            workspace: Some(workspace.to_string_lossy().to_string()),
            attachments: None,
            skill: None,
            mode: None,
            max_iterations: Some(1),
            max_retries: Some(0),
            source: None,
            resume: None,
        },
        Arc::new(NullSink),
    );
    assert_eq!(started["ok"], true, "{started}");
    accepted_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the provider request started");

    let started = Instant::now();
    plane.runtime_cancel(session);
    while plane.runtime_state(session)["active"] != false {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "the run did not cancel"
        );
        thread::sleep(Duration::from_millis(1));
    }
    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
    drop(plane);
    discard(&dir);
    elapsed
}

struct IdleStages {
    baseline: Samples,
    after_open: Samples,
    after_ready: Samples,
}

fn measure_cold_start(iterations: usize) -> (Samples, IdleStages) {
    let mut times = Vec::with_capacity(iterations);
    let mut baseline = Vec::with_capacity(iterations);
    #[cfg(windows)]
    let mut after_open = Vec::with_capacity(iterations);
    #[cfg(not(windows))]
    let after_open = Vec::new();
    #[cfg(windows)]
    let mut after_ready = Vec::with_capacity(iterations);
    #[cfg(not(windows))]
    let after_ready = Vec::new();
    let exe = std::env::current_exe().expect("current executable");
    for _ in 0..iterations {
        let dir = fresh_dir("child");
        let started = Instant::now();
        let mut child = Command::new(&exe)
            .arg("--child")
            .arg(&dir)
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn the child");
        #[cfg(windows)]
        let process = open_process(child.id());
        let mut reader = BufReader::new(child.stdout.take().expect("child stdout"));
        let mut line = String::new();
        // The child reports each stage, so the idle figure can be attributed instead of guessed.
        reader.read_line(&mut line).expect("child baseline");
        if let Some(kb) = line
            .trim()
            .strip_prefix("baseline ")
            .and_then(|value| value.parse::<f64>().ok())
        {
            if kb > 0.0 {
                baseline.push(kb);
            }
        }
        line.clear();
        reader.read_line(&mut line).expect("child open readiness");
        #[cfg(windows)]
        if let Some(process) = process {
            if let Some(kb) = process_kb(process) {
                after_open.push(kb as f64);
            }
        }
        line.clear();
        reader.read_line(&mut line).expect("child readiness");
        times.push(started.elapsed().as_secs_f64() * 1000.0);
        #[cfg(windows)]
        if let Some(process) = process {
            if let Some(kb) = process_kb(process) {
                after_ready.push(kb as f64);
            }
            close_process(process);
        }
        let _ = child.kill();
        let _ = child.wait();
        discard(&dir);
    }
    (
        Samples::new(times),
        IdleStages {
            baseline: Samples::new(baseline),
            after_open: Samples::new(after_open),
            after_ready: Samples::new(after_ready),
        },
    )
}

fn run_child(dir: &Path) {
    std::fs::create_dir_all(dir).expect("create the child state directory");
    // The process floor before any authority exists, so open()'s own cost is attributable.
    println!("baseline {}", working_set_kb().unwrap_or(0));
    let _ = std::io::stdout().flush();
    let plane = CoreControlPlane::open(dir).expect("child core open");
    println!("opened");
    let _ = std::io::stdout().flush();
    plane.portable_self_test().expect("child self test");
    println!("ready");
    let _ = std::io::stdout().flush();
    thread::sleep(Duration::from_secs(10));
}

#[cfg(windows)]
fn working_set_kb() -> Option<u64> {
    let handle = open_process(std::process::id())?;
    let kb = process_kb(handle);
    close_process(handle);
    kb
}

#[cfg(not(windows))]
fn working_set_kb() -> Option<u64> {
    None
}

#[cfg(windows)]
fn open_process(id: u32) -> Option<windows_sys::Win32::Foundation::HANDLE> {
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
    (!handle.is_null()).then_some(handle)
}

#[cfg(windows)]
fn process_kb(handle: windows_sys::Win32::Foundation::HANDLE) -> Option<u64> {
    use windows_sys::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let ok = unsafe { GetProcessMemoryInfo(handle, &mut counters, size) };
    (ok != 0).then_some(counters.WorkingSetSize as u64 / 1024)
}

#[cfg(windows)]
fn close_process(handle: windows_sys::Win32::Foundation::HANDLE) {
    unsafe { windows_sys::Win32::Foundation::CloseHandle(handle) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_interpolate_between_sorted_samples() {
        let samples = Samples::new(vec![40.0, 10.0, 30.0, 20.0]);
        assert_eq!(samples.percentile(50.0), 25.0);
        assert_eq!(samples.percentile(0.0), 10.0);
        assert_eq!(samples.percentile(100.0), 40.0);
        assert_eq!(Samples::new(Vec::new()).percentile(95.0), 0.0);
    }

    #[test]
    fn the_json_report_names_the_unit_and_the_count() {
        let report = Samples::new(vec![1.0, 2.0, 3.0]).json("ms");
        assert_eq!(report["unit"], "ms");
        assert_eq!(report["count"], 3);
        assert_eq!(report["median"], 2.0);
    }

    #[test]
    fn the_context_budget_stays_bounded() {
        let value = measure_context_budget();
        let transcript = value["transcript_tokens"].as_u64().unwrap();
        let budgeted = value["compaction_prompt_tokens_budgeted"].as_u64().unwrap();
        assert!(budgeted < transcript, "{value}");
        // The default cap already keeps the summarizer input at 80k chars; the request
        // budget tightens it further. Together they must cut most of a long transcript.
        assert!(
            value["compaction_budgeted_reduction_pct"].as_f64().unwrap() > 40.0,
            "{value}"
        );
        assert!(
            value["compaction_total_reduction_pct"].as_f64().unwrap() > 80.0,
            "{value}"
        );
        assert!(
            value["memory"]["block_chars"].as_u64().unwrap()
                <= delta_core::context_engine::MEMORY_INJECTION_MAX_CHARS as u64
        );
    }
}
