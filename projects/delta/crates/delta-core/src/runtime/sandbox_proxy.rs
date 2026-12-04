#![allow(deprecated)]

//! Legacy sandbox executor wrapper.
//!
//! Sandbox dispatch belongs to CapabilityHost, which owns registration grants,
//! policy gates, job construction, secret resolution, ledger correlation, and
//! result validation. This compatibility wrapper delegates to its inner
//! executor and never dispatches a raw tool call directly to a sandbox client.

use std::sync::Arc;

use crate::runtime::{ToolCall, ToolExecutionContext, ToolExecutor, ToolResult};

#[deprecated(note = "configure an OS SandboxBackend on CapabilityHost")]
pub trait SandboxClient: Send + Sync {
    fn execute_in_sandbox(&self, job: &crate::capability::CapabilityJob) -> ToolResult;
}

#[deprecated(note = "sandbox routing is owned by CapabilityHost")]
pub struct SandboxProxy<Inner: ToolExecutor> {
    inner: Inner,
    _sandbox: Option<Arc<dyn SandboxClient>>,
}

impl<Inner: ToolExecutor> SandboxProxy<Inner> {
    #[deprecated(note = "configure an OS SandboxBackend on CapabilityHost")]
    pub fn new(inner: Inner, sandbox: Option<Arc<dyn SandboxClient>>) -> Self {
        Self {
            inner,
            _sandbox: sandbox,
        }
    }
}

impl<Inner: ToolExecutor> ToolExecutor for SandboxProxy<Inner> {
    fn execute(&self, call: &ToolCall, context: &ToolExecutionContext) -> ToolResult {
        self.inner.execute(call, context)
    }
}

#[deprecated(note = "sandbox routing is owned by CapabilityHost")]
pub fn wrap_with_sandbox<Inner: ToolExecutor>(
    inner: Inner,
    sandbox: Option<Arc<dyn SandboxClient>>,
) -> impl ToolExecutor {
    SandboxProxy::new(inner, sandbox)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{ToolExitState, ToolResult};
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct TestSandbox(Arc<AtomicBool>);

    impl SandboxClient for TestSandbox {
        fn execute_in_sandbox(&self, _: &crate::capability::CapabilityJob) -> ToolResult {
            self.0.store(true, Ordering::SeqCst);
            ToolResult::success("sandbox", json!({}))
        }
    }

    struct Inner(Arc<AtomicBool>);

    impl ToolExecutor for Inner {
        fn execute(&self, call: &ToolCall, _: &ToolExecutionContext) -> ToolResult {
            self.0.store(true, Ordering::SeqCst);
            ToolResult {
                tool_call_id: call.id.clone(),
                output: json!({"from": "inner"}),
                error: None,
                staged_artifacts: vec![],
                validation_criteria: None,
                verified_inputs: vec![],
                state: ToolExitState::Completed,
            }
        }
    }

    #[allow(deprecated)]
    #[test]
    fn compatibility_wrapper_does_not_bypass_inner_authority() {
        let inner_called = Arc::new(AtomicBool::new(false));
        let sandbox_called = Arc::new(AtomicBool::new(false));
        let proxy = SandboxProxy::new(
            Inner(inner_called.clone()),
            Some(Arc::new(TestSandbox(sandbox_called.clone()))),
        );
        let context = ToolExecutionContext {
            session_id: "s".into(),
            run_id: "r".into(),
            workspace: Some("workspace".into()),
            timeout: std::time::Duration::from_secs(1),
            cancel: Arc::new(AtomicBool::new(false)),
            progress: Arc::new(|_| {}),
            secrets: Default::default(),
            proxy: None,
        };
        let call = ToolCall {
            id: "call".into(),
            name: "tool".into(),
            arguments: json!({}),
        };

        let result = proxy.execute(&call, &context);

        assert!(inner_called.load(Ordering::SeqCst));
        assert!(!sandbox_called.load(Ordering::SeqCst));
        assert_eq!(result.output["from"], "inner");
    }
}
