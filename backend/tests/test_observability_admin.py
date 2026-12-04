"""Exercise developer authorization and bounded trace filtering."""

# ruff: noqa: S101

import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import config
from backend.database.repositories import document_repo
from backend.integrations.redis import observations
from backend.routers import observability as admin
from backend.routers import results
from backend.routers.observability import router
from backend.services import auth, provider_keys


def test_only_explicitly_allowed_account_can_read_observations(monkeypatch):
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", True)
    monkeypatch.setattr(config, "OBSERVABILITY_ADMIN_USER_IDS", frozenset({"developer"}))
    monkeypatch.setattr(auth, "JWT_SECRET_KEY", "test-signing-key-for-observability-access")
    monkeypatch.setattr(auth, "get_user_by_id", lambda user_id: {"id": user_id})
    reads = []

    def recent(case_id, trace_id):
        reads.append((case_id, trace_id))
        return {"events": [], "truncated": False}

    monkeypatch.setattr(observations, "recent", recent)
    case_reads = []

    def case_ids():
        case_reads.append(True)
        return ["SYN-RELEASE-WRONG-PARCEL", "SYN-DEED-QUALITY"]

    monkeypatch.setattr(admin, "list_case_ids", case_ids)

    def headers(user_id):
        # Sharing an email does not grant access.
        token = auth.create_access_token(user_id, "developer@example.test")
        return {"Authorization": f"Bearer {token}"}

    path = "/admin/observability"
    assert client.get(f"{path}/regressions").status_code == 401
    assert client.post(
        f"{path}/regressions", headers=headers("customer"), json={"scenario": "complete-sale"}
    ).status_code == 403
    assert "complete-sale" in client.get(
        f"{path}/regressions", headers=headers("developer")
    ).json()["scenarios"]
    assert client.post(
        f"{path}/regressions", headers=headers("developer"), json={"scenario": "unknown"}
    ).status_code == 400
    key_path = f"{path}/provider-keys"
    fake_key = "synthetic-key-for-rotation"
    stored: dict[str, bytes] = {}
    monkeypatch.setattr(config, "PROVIDER_KEYS_ENCRYPTION_KEY", "ab" * 32)
    monkeypatch.setattr(provider_keys.provider_credentials, "load_ciphertext", stored.get)
    monkeypatch.setattr(provider_keys.provider_credentials, "save_ciphertext", stored.__setitem__)
    assert client.get(key_path).status_code == 401
    assert client.put(
        f"{key_path}/openai", headers=headers("customer"), json={"key": fake_key}
    ).status_code == 403
    assert not stored
    assert client.put(
        f"{key_path}/openai", headers=headers("developer"), json={"key": fake_key}
    ).status_code == 204
    assert fake_key.encode() not in stored["openai"]
    assert provider_keys.get_provider_key("openai", "environment-key") == fake_key
    assert provider_keys.get_provider_key("gemini", "environment-key") == "environment-key"
    status = client.get(key_path, headers=headers("developer"))
    assert status.json()["providers"]["openai"] == "dashboard"
    assert fake_key not in status.text
    invalid = client.put(
        f"{key_path}/openai", headers=headers("developer"), json={"key": [fake_key]}
    )
    assert invalid.status_code == 400 and fake_key not in invalid.text
    assert client.get(f"{path}/access").status_code == 401
    assert client.get(f"{path}/access", headers=headers("customer")).status_code == 403
    assert client.get(f"{path}/access", headers=headers("developer")).status_code == 204
    instructions = f"{path}/instructions"
    assert client.get(instructions).status_code == 401
    assert client.get(instructions, headers=headers("customer")).status_code == 403
    library = client.get(instructions, headers=headers("developer"))
    reference, = library.json()["reference"]
    assert reference["name"] == "case_file"
    assert reference["text"].startswith("CASE FILE (case SYN-REFERENCE)")
    assert "Certified sale deed No. 912/2019" in reference["text"]
    assert "STILL TO DO BEFORE CLOSING" in reference["text"]
    assert library.headers["cache-control"] == "no-store"
    assert any(item["name"] == "verify_lead_system" for item in library.json()["prompts"])
    assert any(item["name"] == "verification/restricted_land" for item in library.json()["skills"])
    assert all(item["name"] != "verification" for item in library.json()["skills"])
    assert client.get(path).status_code == 401
    assert client.get(path, headers=headers("customer")).status_code == 403
    assert not reads
    assert client.get(f"{path}/cases").status_code == 401
    assert client.get(f"{path}/cases", headers=headers("customer")).status_code == 403
    assert not case_reads
    catalog = client.get(f"{path}/cases", headers=headers("developer"))
    assert catalog.json() == {"case_ids": ["SYN-RELEASE-WRONG-PARCEL", "SYN-DEED-QUALITY"]}
    assert catalog.headers["cache-control"] == "no-store"
    trace = "a" * 32
    result = client.get(
        path, headers=headers("developer"), params={"case_id": "case-1", "trace_id": trace}
    )
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    assert reads == [("case-1", trace)]
    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", False)
    assert client.get(path, headers=headers("developer")).status_code == 403


def test_developer_model_selection_drives_new_runs(monkeypatch):
    from backend.integrations.llm import agent_models, model_catalog
    from backend.services import agent_model_settings as settings
    from backend.services.verification.runner import default_models

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", True)
    monkeypatch.setattr(config, "OBSERVABILITY_ADMIN_USER_IDS", frozenset({"developer"}))
    monkeypatch.setattr(config, "PROVIDER_KEYS_ENCRYPTION_KEY", "ab" * 32)
    monkeypatch.setattr(auth, "JWT_SECRET_KEY", "test-signing-key-for-agent-model-access")
    monkeypatch.setattr(auth, "get_user_by_id", lambda user_id: {"id": user_id})
    row = {}
    monkeypatch.setattr(settings.repository, "load", lambda: row.get(1))
    monkeypatch.setattr(
        settings.repository, "save", lambda provider, model: row.update({1: (provider, model)})
    )
    monkeypatch.setattr(settings.repository, "clear", row.clear)
    monkeypatch.setattr(agent_models, "_gemini_model", lambda model: ("gemini", model))
    monkeypatch.setattr(agent_models, "_anthropic_model", lambda model: ("anthropic", model))

    token = auth.create_access_token("developer", "dev@example.test")
    headers = {"Authorization": f"Bearer {token}"}
    path = "/admin/observability/agent-model"
    monkeypatch.setattr(model_catalog, "get_provider_key", lambda provider, fallback: "synthetic")
    monkeypatch.setattr(model_catalog, "_openai_models", lambda key: {
        "gpt-6-test": "gpt-6-test", "text-embedding-3-small": "Embedding",
        "tts-1": "TTS", "gpt-4o-mini-tts": "TTS", "gpt-image-1": "Image",
    })
    monkeypatch.setattr(model_catalog, "_gemini_models", lambda key: {
        "gemini-test": "Gemini Test", "gemini-3.8-flash-tts": "TTS",
        "gemini-embedding-001": "Embedding", "gemini-4-live": "Live",
    })
    monkeypatch.setattr(
        model_catalog, "_anthropic_models", lambda key: {"claude-test": "Claude Test"}
    )
    assert client.get(f"{path}/catalog/openai").status_code == 401
    assert client.get(f"{path}/catalog/openai", headers=headers).json() == {
        "models": [{"id": "gpt-6-test", "label": "gpt-6-test"}]
    }
    assert client.get(f"{path}/catalog/gemini", headers=headers).json() == {
        "models": [{"id": "gemini-test", "label": "Gemini Test"}]
    }
    assert client.get(f"{path}/catalog/anthropic", headers=headers).json() == {
        "models": [{"id": "claude-test", "label": "Claude Test"}]
    }
    body = {"provider": "gemini", "model": "synthetic-model"}
    assert client.put(path, json=body).status_code == 401
    assert client.get(path, headers=headers).json()["source"] == "environment"

    monkeypatch.setattr(admin, "get_provider_key", lambda provider: "")
    assert client.put(path, json=body, headers=headers).status_code == 409
    monkeypatch.setattr(admin, "get_provider_key", lambda provider: "synthetic")
    assert client.put(path, json=body, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json()["source"] == "dashboard"
    assert agent_models.build_agent_model() == ("gemini", "synthetic-model")
    models = default_models()
    assert models.lead == models.examiner == models.report == ("gemini", "synthetic-model")
    with settings.pin_model_override():
        assert client.put(
            path, json={"provider": "anthropic", "model": "claude-custom"}, headers=headers
        ).status_code == 204
        assert agent_models.build_agent_model() == ("gemini", "synthetic-model")
    assert agent_models.build_agent_model() == ("anthropic", "claude-custom")
    models = default_models()
    assert models.lead == models.examiner == models.report == ("anthropic", "claude-custom")
    assert client.delete(path, headers=headers).status_code == 204
    assert client.get(path, headers=headers).json()["source"] == "environment"


def test_health_uses_the_selected_classifier_provider(monkeypatch):
    from backend import main

    monkeypatch.setattr(main, "provider_key_status", lambda: {
        "providers": {
            "openai": "missing", "gemini": "missing", "anthropic": "dashboard",
            "sarvam": "environment",
        }
    })
    selection = {"provider": "anthropic", "source": "dashboard"}
    monkeypatch.setattr(main, "agent_model_status", lambda: selection)
    assert main.health()["classification_provider"] == "anthropic"
    assert main.health()["classification_provider_key"]
    selection["source"] = "environment"
    assert main.health()["classification_provider"] == "openai"
    assert not main.health()["classification_provider_key"]


def test_raw_ocr_requires_developer_access_even_for_the_case_owner(monkeypatch):
    app = FastAPI()
    app.include_router(results.router)
    client = TestClient(app)
    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", True)
    monkeypatch.setattr(config, "OBSERVABILITY_ADMIN_USER_IDS", frozenset({"developer"}))
    monkeypatch.setattr(auth, "JWT_SECRET_KEY", "test-signing-key-for-observability-access")
    monkeypatch.setattr(auth, "get_user_by_id", lambda user_id: {"id": user_id})
    monkeypatch.setattr(results, "get_case_owner", lambda _: "customer")
    reads = []
    monkeypatch.setattr(document_repo, "get_case_documents", lambda _: [{"doc_id": "D1"}])
    monkeypatch.setattr(
        document_repo, "get_document_ocr_text", lambda *args: reads.append(args) or "synthetic OCR"
    )

    def headers(user_id):
        token = auth.create_access_token(user_id, "account@example.test")
        return {"Authorization": f"Bearer {token}"}

    path = "/results/case-1/ocr"
    assert client.get(path).status_code == 401
    assert client.get(path, headers=headers("customer")).status_code == 403
    assert not reads
    response = client.get(path, headers=headers("developer"))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["documents"][0]["full_text"] == "synthetic OCR"
    assert reads == [("case-1", "D1")]


def test_retention_and_filtering_use_a_bounded_redis_stream(monkeypatch):
    class FakeStream:
        def __init__(self):
            self.records = []

        def xadd(self, key, fields, *, maxlen, approximate):
            assert maxlen == 3000
            assert not approximate
            self.records.insert(0, (f"{len(self.records) + 1}-0", fields))

        def xrevrange(self, key, *, count):
            assert count <= 3000
            return self.records[:count]

    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", True)
    monkeypatch.setattr(observations, "_write_after", 0)
    stream = FakeStream()
    monkeypatch.setattr(observations, "_client", lambda: stream)
    observations.retain(json.dumps({"case_id": "case-1", "trace_id": "trace-a"}))
    observations.retain(json.dumps({"case_id": "case-2", "trace_id": "trace-b"}))
    assert observations.recent("case-1", "trace-a") == {
        "events": [{"case_id": "case-1", "trace_id": "trace-a", "timestamp_ms": 1}],
        "truncated": False,
    }
    assert observations.recent("case-1", "trace-b")["events"] == []


def test_payload_access_requires_allowlisted_user_and_case(monkeypatch):
    class PayloadStore:
        def __init__(self):
            self.records = {}

        def set(self, key, fields, *, ex):
            assert ex == 86_400
            self.records[key] = fields

        def mget(self, keys):
            return [self.records.get(key) for key in keys]

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", True)
    monkeypatch.setattr(config, "OBSERVABILITY_ADMIN_USER_IDS", frozenset({"developer"}))
    monkeypatch.setattr(config, "OBSERVABILITY_PAYLOAD_CASE_IDS", frozenset({"case-1"}))
    monkeypatch.setattr(auth, "JWT_SECRET_KEY", "test-signing-key-for-observability-access")
    monkeypatch.setattr(auth, "get_user_by_id", lambda user_id: {"id": user_id})
    store = PayloadStore()
    monkeypatch.setattr(observations, "_client", lambda: store)
    monkeypatch.setattr(observations, "_PAYLOAD_LIMIT", 4)
    span = "f" * 32
    observations.retain_payload(span, "case-1", "input", "abé🙂")
    observations.retain_payload(span, "case-2", "output", "private")
    path = f"/admin/observability/payloads/{span}"
    assert client.get(path).status_code == 401
    customer = auth.create_access_token("customer", "customer@example.test")
    assert client.get(path, headers={"Authorization": f"Bearer {customer}"}).status_code == 403
    developer = auth.create_access_token("developer", "developer@example.test")
    response = client.get(path, headers={"Authorization": f"Bearer {developer}"})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"input": {"text": "abé", "truncated": True}}
