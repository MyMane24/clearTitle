"""Lawyer playbooks for the verification agent.

Universal core playbooks in ``backend/skills/verification/<name>/skill.md`` form
a compact, cacheable instruction prefix for the Lead Examiner, alongside a menu
of specialist playbooks that the Lead loads on demand per transaction via
``load_playbook``.
"""

from __future__ import annotations

from pathlib import Path

SKILLS_DIR = Path(__file__).resolve().parents[2] / "skills" / "verification"
CORE_PLAYBOOKS: tuple[str, ...] = ("title_link", "deeds_registration", "parcel_identity")


def available_playbooks(skills_dir: Path = SKILLS_DIR) -> dict[str, Path]:
    """Return all playbook paths keyed by their directory name, sorted by name."""
    return {path.parent.name: path for path in sorted(skills_dir.glob("*/skill.md"))}


def all_playbooks(skills_dir: Path = SKILLS_DIR) -> str:
    """Return every topic playbook in name order."""
    return "\n\n---\n\n".join(
        path.read_text(encoding="utf-8").strip()
        for path in available_playbooks(skills_dir).values()
    )


def _playbook_trigger(path: Path) -> str:
    """Extract the one-line usage trigger from a playbook's header."""
    lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    title = lines[0].removeprefix("# Skill:").lstrip("# ").strip() if lines else path.parent.name
    trigger = lines[1] if len(lines) > 1 and not lines[1].startswith("#") else ""
    return f"{title} — {trigger}" if trigger else title


def core_playbooks(skills_dir: Path = SKILLS_DIR) -> str:
    """Return the universal core playbooks plus a menu of specialist playbooks."""
    catalog = available_playbooks(skills_dir)
    core_sections = [
        catalog[name].read_text(encoding="utf-8").strip()
        for name in CORE_PLAYBOOKS
        if name in catalog
    ]
    specialist_lines = [
        f"- `{name}`: {_playbook_trigger(path)}"
        for name, path in catalog.items()
        if name not in CORE_PLAYBOOKS
    ]
    parts = list(core_sections)
    if specialist_lines:
        parts.append(
            "SPECIALIST PLAYBOOKS (call load_playbook(names=[...]) before verifying any "
            "transfer or property-today section that triggers them):\n"
            + "\n".join(specialist_lines)
        )
    return "\n\n---\n\n".join(parts)


def load_playbooks(names: list[str], skills_dir: Path = SKILLS_DIR) -> tuple[str, list[str]]:
    """Load requested playbooks by name, returning ``(joined_text, unknown_names)``."""
    catalog = available_playbooks(skills_dir)
    seen: set[str] = set()
    sections: list[str] = []
    unknown: list[str] = []
    for raw in names:
        key = raw.strip().lower()
        if not key or key in seen:
            continue
        seen.add(key)
        path = catalog.get(key)
        if path is None:
            unknown.append(raw)
        else:
            sections.append(path.read_text(encoding="utf-8").strip())
    return "\n\n---\n\n".join(sections), unknown
