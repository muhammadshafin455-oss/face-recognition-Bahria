"""Password hashing (Argon2id), opaque session tokens and template encryption."""
from __future__ import annotations

import hashlib
import secrets
import time
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass

import numpy as np
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import get_settings

_hasher = PasswordHasher()  # argon2id with library defaults


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ------------------------------------------------------------------ template encryption
@dataclass(frozen=True)
class EncryptedTemplate:
    ciphertext: bytes
    nonce: bytes
    key_id: str


def _aad(student_id: uuid.UUID, model_version: str) -> bytes:
    # Binding ciphertext to the student and model prevents swapping templates between rows.
    return f"{student_id}|{model_version}".encode()


def encrypt_template(vec: np.ndarray, student_id: uuid.UUID, model_version: str) -> EncryptedTemplate:
    s = get_settings()
    nonce = secrets.token_bytes(12)
    data = np.asarray(vec, dtype="<f4").tobytes()
    ct = AESGCM(s.encryption_key_bytes).encrypt(nonce, data, _aad(student_id, model_version))
    return EncryptedTemplate(ciphertext=ct, nonce=nonce, key_id=s.template_key_id)


def decrypt_template(ct: bytes, nonce: bytes, student_id: uuid.UUID, model_version: str) -> np.ndarray:
    s = get_settings()
    data = AESGCM(s.encryption_key_bytes).decrypt(nonce, ct, _aad(student_id, model_version))
    return np.frombuffer(data, dtype="<f4").copy()


# ------------------------------------------------------------------ simple in-memory rate limiter
class RateLimiter:
    """Sliding-window limiter. Single-process only — adequate for a classroom laptop."""

    def __init__(self, max_events: int, window_seconds: float) -> None:
        self.max_events = max_events
        self.window = window_seconds
        self._events: dict[str, deque[float]] = defaultdict(deque)

    def hit(self, key: str) -> bool:
        now = time.monotonic()
        q = self._events[key]
        while q and now - q[0] > self.window:
            q.popleft()
        if len(q) >= self.max_events:
            return False
        q.append(now)
        return True

    def reset(self, key: str) -> None:
        self._events.pop(key, None)


login_limiter = RateLimiter(max_events=8, window_seconds=300)
