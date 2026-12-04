"""Resolve provider credentials without returning them from developer endpoints."""

import os
from typing import Literal

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from backend import config
from backend.database.repositories import provider_credentials

Provider = Literal["openai", "gemini", "anthropic", "sarvam"]
_ENV_KEYS: dict[Provider, str] = {
    "openai": "OPENAI_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "sarvam": "SARVAM_API_KEY",
}
MAX_KEY_LENGTH = 2048


class CredentialError(RuntimeError):
    """Credentials could not be read or stored."""


def _cipher() -> AESGCM | None:
    raw = config.PROVIDER_KEYS_ENCRYPTION_KEY
    if not raw:
        return None
    try:
        key = bytes.fromhex(raw)
        if len(key) == 32:
            return AESGCM(key)
    except ValueError:
        pass
    raise CredentialError("Provider key encryption is misconfigured")


def _context(provider: Provider) -> bytes:
    return f"cleartitle:provider-credentials:v1:{provider}".encode()


def get_provider_key(provider: Provider, fallback: str | None = None) -> str:
    if fallback is None:
        fallback = getattr(config, _ENV_KEYS[provider])
    cipher = _cipher()
    if cipher is None:
        return fallback
    try:
        stored = provider_credentials.load_ciphertext(provider)
        if stored is None:
            return fallback
        return cipher.decrypt(stored[:12], stored[12:], _context(provider)).decode()
    except (InvalidTag, ValueError, UnicodeError):
        raise CredentialError("Saved provider key could not be decrypted") from None
    except Exception:
        raise CredentialError("Saved provider key could not be loaded") from None


def provider_key_status() -> dict:
    enabled = _cipher() is not None
    try:
        sources = {
            provider: (
                "dashboard" if enabled and provider_credentials.load_ciphertext(provider) is not None
                else "environment" if getattr(config, env_key)
                else "missing"
            )
            for provider, env_key in _ENV_KEYS.items()
        }
    except Exception:
        raise CredentialError("Provider key status is unavailable") from None
    return {"updates_enabled": enabled, "providers": sources}


def replace_provider_key(provider: Provider, key: str) -> None:
    cipher = _cipher()
    if cipher is None:
        raise CredentialError("Provider key encryption is not configured")
    nonce = os.urandom(12)
    try:
        ciphertext = nonce + cipher.encrypt(nonce, key.encode(), _context(provider))
        provider_credentials.save_ciphertext(provider, ciphertext)
    except Exception:
        raise CredentialError("Provider key could not be saved") from None
