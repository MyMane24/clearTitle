"""Persistence for encrypted provider credentials."""

from backend.database.connection import _get_conn


def load_ciphertext(provider: str) -> bytes | None:
    with _get_conn() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT ciphertext FROM provider_credentials WHERE provider = %s", (provider,))
        row = cursor.fetchone()
    return bytes(row[0]) if row else None


def save_ciphertext(provider: str, ciphertext: bytes) -> None:
    with _get_conn() as conn:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO provider_credentials (provider, ciphertext) VALUES (%s, %s) "
            "ON DUPLICATE KEY UPDATE ciphertext = VALUES(ciphertext)",
            (provider, ciphertext),
        )
        conn.commit()
