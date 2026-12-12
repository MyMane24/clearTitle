"""Context engineering: append-only history until compaction, playbooks, readable events."""

from pydantic_ai.messages import ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart

from backend.services.verification import context, skills
from backend.services.verification.events import ListSink, record_node


def tool_round(index, size=20, args_size=10):
    call = ModelResponse(
        parts=[ToolCallPart("record_transfer", {"detail": "d" * args_size}, f"call-{index}")]
    )
    result = ModelRequest(parts=[ToolReturnPart("record_transfer", "r" * size, f"call-{index}")])
    return [call, result]


def returns(messages):
    return [
        part.content
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart)
    ]


def test_history_is_unchanged_below_the_threshold(monkeypatch):
    monkeypatch.setattr(context, "VERIFY_COMPACT_AT_CHARS", 10_000)
    messages = [message for index in range(5) for message in tool_round(index)]
    assert context.compact_history(None, messages) is messages  # identical prefix: cacheable


def test_compaction_clears_old_results_and_long_args_but_keeps_the_newest_batch(monkeypatch):
    monkeypatch.setattr(context, "VERIFY_COMPACT_AT_CHARS", 500)
    messages = [m for index in range(5) for m in tool_round(index, size=200, args_size=400)]
    compacted = context.compact_history(None, messages)
    assert returns(compacted) == [context.CLEARED] * 4 + ["r" * 200]
    calls = [p for m in compacted if isinstance(m, ModelResponse) for p in m.parts]
    assert all(call.args == context.CLEARED_ARGS for call in calls[:-1])
    assert calls[-1].args == {"detail": "d" * 400}  # the newest call is intact
    assert len(compacted) == len(messages)  # call/return pairs preserved
    assert messages[1].parts[0].content == "r" * 200  # originals not mutated


def test_after_compaction_history_is_append_only_again(monkeypatch):
    monkeypatch.setattr(context, "VERIFY_COMPACT_AT_CHARS", 1000)  # larger than one batch
    messages = [m for index in range(5) for m in tool_round(index, size=200, args_size=400)]
    compacted = context.compact_history(None, messages)
    grown = [*compacted, *tool_round(9, size=50)]
    assert context.compact_history(None, grown) is grown


def test_all_playbooks_go_into_the_instructions(tmp_path):
    (tmp_path / "encumbrances").mkdir()
    (tmp_path / "encumbrances" / "skill.md").write_text(
        "# Skill: Encumbrances\n\nChecks.", encoding="utf-8"
    )
    (tmp_path / "partition").mkdir()
    (tmp_path / "partition" / "skill.md").write_text(
        "# Skill: Partition\n\nChecks.", encoding="utf-8"
    )
    text = skills.all_playbooks(tmp_path)
    assert text.index("# Skill: Encumbrances") < text.index("# Skill: Partition")


def test_core_playbooks_includes_core_and_specialist_menu(tmp_path):
    for name, body in (
        ("title_link", "# Skill: Evidence for a transfer\n\nUse for each transfer."),
        ("deeds_registration", "# Skill: Deeds\n\nUse for deeds."),
        ("succession", "# Skill: Succession\n\nUse when title passed at death."),
    ):
        (tmp_path / name).mkdir()
        (tmp_path / name / "skill.md").write_text(body, encoding="utf-8")
    text = skills.core_playbooks(tmp_path)
    assert "# Skill: Evidence for a transfer" in text
    assert "# Skill: Deeds" in text
    assert "SPECIALIST PLAYBOOKS" in text
    assert "`succession`: Succession — Use when title passed at death." in text
    assert "# Skill: Succession" not in text
    loaded, unknown = skills.load_playbooks(["succession", "missing_one"], tmp_path)
    assert "# Skill: Succession" in loaded
    assert unknown == ["missing_one"]


def test_lead_has_on_demand_playbook_tool_and_no_task_tools():
    from backend.services.verification.agents import LEAD_TOOLSETS

    names = {name for toolset in LEAD_TOOLSETS for name in toolset.tools}
    assert "update_tasks" not in names
    assert names == {
        "view_case_file", "record_transfer", "record_property_today", "insert_transfer",
        "remove_transfer", "set_aside", "read_pages", "examine_document", "load_playbook",
        "lookup_authority",
    }  # fmt: skip


class FakeCallToolsNode:
    def __init__(self, text):
        self.model_response = ModelResponse(parts=[TextPart(text)])


def test_model_text_becomes_a_feed_line(monkeypatch):
    from pydantic_ai import Agent

    monkeypatch.setattr(Agent, "is_call_tools_node", staticmethod(lambda node: True))
    sink = ListSink()
    record_node(FakeCallToolsNode("Checking   the 2010 deed next."), sink)
    assert sink.texts("thinking") == ["Checking the 2010 deed next."]


def test_snapshot_lists_each_documents_recitals_and_unexpected_findings():
    from backend.services.verification import case_file as cf
    from backend.tests.verification_fixtures import new_case_file

    case = new_case_file()
    entry = case.documents["D2010"]
    entry.examined = True
    entry.report = cf.ExaminerReport(
        doc_id="D2010",
        summary="2010 sale deed.",
        instrument=[cf.Fact(topic="reg", text="Registered 21.07.2010", page=1, quote="q")],
        parties=[cf.Party(name="Basavaraj", role="vendor", page=1, quote="q")],
        schedule=[cf.Fact(topic="plot", text="Plot 9, CTS 1360B/9, house", page=1, quote="q")],
        recitals=[
            cf.Fact(topic="title", text="Vendor got it by 2005 partition", page=2, quote="q")
        ],
        unexpected=[cf.Fact(topic="minor", text="A minor co-vendor", page=1, quote="q")],
    )
    text = context.render_case_file(case)
    assert "instrument F1 p.1: Registered 21.07.2010" in text
    assert "party F2 p.1: Basavaraj (vendor, self)" in text
    assert "schedule F3 p.1: Plot 9, CTS 1360B/9, house" in text
    assert "recital F4 p.2: Vendor got it by 2005 partition" in text
    assert "unexpected FOLLOW UP F5 p.1: A minor co-vendor" in text
    assert "TASKS" not in text


def test_lean_snapshot_for_the_first_prompt_leaves_out_recitals():
    from backend.services.verification import case_file as cf
    from backend.tests.verification_fixtures import new_case_file

    case = new_case_file()
    entry = case.documents["D2010"]
    entry.examined = True
    entry.report = cf.ExaminerReport(
        doc_id="D2010",
        summary="2010 sale deed.",
        recitals=[
            cf.Fact(topic="title", text="Vendor got it by 2005 partition", page=2, quote="q")
        ],
    )
    assert "2005 partition" in context.render_case_file(case)
    lean = context.render_case_file(case, lean=True)
    assert "2005 partition" not in lean and "D2010" in lean


def test_transfer_prompt_isolates_current_transfer_and_excludes_prior_deeds():
    from backend.services.verification import case_file as cf
    from backend.tests.verification_fixtures import new_case_file

    case = new_case_file()
    for doc_id, summary, sched in (
        ("D1998", "1998 root sale deed.", "Old 1998 schedule text"),
        ("D2010", "2010 sale deed.", "2010 schedule text"),
        ("D2018", "2018 sale deed.", "2018 schedule text"),
        ("EC", "EC covering 1998-2026.", "EC schedule"),
    ):
        entry = case.documents[doc_id]
        entry.examined = True
        entry.report = cf.ExaminerReport(
            doc_id=doc_id,
            summary=summary,
            schedule=[cf.Fact(topic="schedule", text=sched, page=1, quote="q")],
        )
    # Mark Transfer 1 (PA-TC-0001, D1998) already recorded
    t1 = case.transfer("PA-TC-0001")
    t1.property = cf.Property(survey="Sy.45", extent="2 acres", type="agricultural_land")
    t1.documents = [cf.ProofDocument(name="1998 Sale Deed", proves="Sale", status="found")]
    t1.summary = "Verified 1998 sale."

    # Render Stage 3 prompt for Transfer 2 (PA-TC-0002, D2010)
    t2 = case.transfer("PA-TC-0002")
    prompt = context.render_transfer_prompt(case, t2)
    assert "STAGE 3 — VERIFY THIS SINGLE TRANSFER: PA-TC-0002" in prompt
    assert "PREVIOUS TRANSFER OUTCOME" in prompt
    assert "Do NOT re-read the previous transfer's deeds" in prompt
    assert "2010 schedule text" in prompt  # current transfer's full Fact Sheet is open
    assert "Old 1998 schedule text" not in prompt  # prior verified transfer's deed facts excluded
    assert "EARLIER VERIFIED TRANSFERS' DEEDS (excluded" in prompt and "D1998" in prompt
    assert "EC | ENCUMBRANCE_CERTIFICATE" in prompt  # non-deed supporting docs stay in index
