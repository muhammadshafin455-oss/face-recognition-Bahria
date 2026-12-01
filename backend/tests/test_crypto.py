import uuid

import numpy as np
import pytest
from cryptography.exceptions import InvalidTag

from app.core.security import decrypt_template, encrypt_template, hash_password, verify_password  # noqa: E402


def test_template_roundtrip_and_binding():
    sid = uuid.uuid4()
    v = np.random.default_rng(0).normal(size=128).astype(np.float32)
    enc = encrypt_template(v, sid, "m1")
    assert v.tobytes() not in enc.ciphertext
    assert np.allclose(decrypt_template(enc.ciphertext, enc.nonce, sid, "m1"), v)
    with pytest.raises(InvalidTag):           # ciphertext cannot be moved to another student
        decrypt_template(enc.ciphertext, enc.nonce, uuid.uuid4(), "m1")
    with pytest.raises(InvalidTag):
        decrypt_template(enc.ciphertext, enc.nonce, sid, "other-model")


def test_password_hash():
    h = hash_password("correct horse battery")
    assert h.startswith("$argon2id$")
    assert verify_password(h, "correct horse battery")
    assert not verify_password(h, "wrong")
