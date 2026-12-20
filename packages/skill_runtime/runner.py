"""Run one bundled skill script as a Capability ABI worker.

The Runtime resolves the skill and its script, checks the declared permissions
against the job's grants, and starts this shim inside the OS sandbox. The shim
runs the script, hands it the job's input, and wraps its output into the typed
result the Runtime expects. A skill script never receives granted secrets.

The script runs in this process: the sandbox already bounds what it can touch,
and a script that writes straight to the process's stdout makes the Runtime
reject the call as untyped output instead of trusting it.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import runpy
import sys
import time
import traceback

ABI_VERSION = 2
MAX_CAPTURE = 20000


def _result(job_id: str, code: int, stdout: str, stderr: str) -> dict:
    document = {
        "abi_version": ABI_VERSION,
        "job_id": job_id,
        "state": "completed" if code == 0 else "failed",
        "result": {"ok": code == 0, "exit": code, "stdout": stdout, "stderr": stderr},
        "artifacts": [],
        "diagnostics": None,
        "finished_at": time.time(),
    }
    if code != 0:
        document["diagnostics"] = {
            "stderr_lines": [stderr[-4000:]] if stderr else [],
            "error_code": "skill_exit",
            "error_message": f"the skill script exited with code {code}",
        }
    return document


def main() -> None:
    raw = sys.stdin.readline()
    sys.stdin.read()  # the granted-secrets line; skill scripts get no secrets
    try:
        job = json.loads(raw)
    except json.JSONDecodeError:
        job = {}
    job_id = str(job.get("job_id", ""))
    script = sys.argv[1]
    arguments = job.get("arguments") or {}
    os.environ["DELTA_SKILL_INPUT"] = json.dumps(
        arguments.get("input") or {}, ensure_ascii=False
    )
    stdout, stderr = io.StringIO(), io.StringIO()
    code = 0
    try:
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            runpy.run_path(script, run_name="__main__")
    except SystemExit as exit:
        code = exit.code if isinstance(exit.code, int) else (0 if exit.code is None else 1)
    except BaseException:
        traceback.print_exc(file=stderr)
        code = 1
    sys.stdout.write(
        json.dumps(
            _result(
                job_id,
                code,
                stdout.getvalue()[-MAX_CAPTURE:],
                stderr.getvalue()[-MAX_CAPTURE:],
            ),
            ensure_ascii=False,
        )
        + "\n"
    )


if __name__ == "__main__":
    main()
