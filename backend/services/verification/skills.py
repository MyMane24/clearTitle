"""Lawyer playbooks for the verification agent.

Topic playbooks in ``backend/skills/verification/<name>/skill.md`` form a
stable instruction prefix for the Lead Examiner.
"""

from __future__ import annotations

from pathlib import Path

SKILLS_DIR = Path(__file__).resolve().parents[2] / "skills" / "verification"


def all_playbooks(skills_dir: Path = SKILLS_DIR) -> str:
    """Return every topic playbook in name order."""
    return "\n\n---\n\n".join(
        path.read_text(encoding="utf-8").strip()
        for path in sorted(skills_dir.glob("*/skill.md"))
    )
