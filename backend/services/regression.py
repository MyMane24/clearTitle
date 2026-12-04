"""Run approved synthetic fixtures in an isolated process."""

import json
import subprocess
import sys
from pathlib import Path
from threading import Lock

from backend.tests.synthetic_title_cases import SCENARIOS

_lock = Lock()
_marker = "REGRESSION_RESULT "


class RegressionError(RuntimeError):
    """The synthetic evaluation could not complete."""


def run_regression(scenario: str, *, live: bool) -> dict:
    if scenario not in SCENARIOS:
        raise ValueError("Unknown synthetic case")
    if not _lock.acquire(blocking=False):
        raise RegressionError("Another synthetic evaluation is running")
    try:
        command = [sys.executable, "-m", "backend.tests.synthetic_title_run", scenario, "--dashboard"]
        if live:
            command.append("--live")
        result = subprocess.run(
            command, cwd=Path(__file__).resolve().parents[2], capture_output=True,
            encoding="utf-8", errors="replace", timeout=240, check=False,
        )
        for line in reversed(result.stdout.splitlines()):
            if result.returncode == 0 and line.startswith(_marker):
                return json.loads(line.removeprefix(_marker))
        raise RegressionError("Evaluation stopped before producing a result. Check the model settings.")
    except subprocess.TimeoutExpired:
        raise RegressionError("The synthetic evaluation timed out") from None
    finally:
        _lock.release()
