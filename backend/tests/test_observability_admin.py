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
from backend.services import auth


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
