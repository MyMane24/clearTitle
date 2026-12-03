"""Persistence for the shared agent model override."""

from backend.database.connection import _get_conn


def load() -> tuple[str, str] | None:
    with _get_conn() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT provider, model FROM agent_model_settings WHERE id = 1")
        row = cursor.fetchone()
    return (row[0], row[1]) if row else None


def save(provider: str, model: str) -> None:
    with _get_conn() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO agent_model_settings (id, provider, model) VALUES (1, %s, %s) "
            "ON DUPLICATE KEY UPDATE provider = VALUES(provider), model = VALUES(model)",
            (provider, model),
        )
        conn.commit()


def clear() -> None:
    with _get_conn() as conn:
        cursor = conn.cursor()
        cursor.execute("DELETE FROM agent_model_settings WHERE id = 1")
        conn.commit()
