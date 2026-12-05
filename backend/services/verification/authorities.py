"""Versioned, operator-reviewed legal references for the Lead Examiner."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from pydantic import BaseModel


class Authority(BaseModel):
    id: str
    topic: str
    title: str
    provision: str
    url: str
    jurisdiction: str
    effective_from: date | None
    reviewed_through: date
    applicability: str
    note: str


_LIBRARY = Path(__file__).resolve().parents[2] / "skills" / "verification" / "authorities.json"
_REFERENCES = [
    Authority.model_validate(entry)
    for entry in json.loads(_LIBRARY.read_text(encoding="utf-8"))
]
AUTHORITIES = {item.id: item for item in _REFERENCES if item.effective_from is not None}


def lookup(topic: str, event_date: date, jurisdiction: str) -> dict:
    """Return reviewed references for the event or an explicit coverage gap."""
    scoped = [
        item for item in _REFERENCES if item.topic == topic and item.jurisdiction == jurisdiction
    ]
    matches = [
        item.model_dump(mode="json")
        for item in scoped
        if item.effective_from is not None
        and item.effective_from <= event_date <= item.reviewed_through
    ]
    leads = [
        item.model_dump(include={"title", "provision", "url", "applicability", "note"})
        for item in scoped
        if item.effective_from is None or not matches
    ]
    if matches:
        return {"status": "references_found", "references": matches, "research_leads": leads}
    return {
        "status": "unresolved",
        "reason": "No reviewed reference covers this topic, event date and jurisdiction.",
        "research_leads": leads,
        "available_topics": sorted({item.topic for item in _REFERENCES}),
    }
