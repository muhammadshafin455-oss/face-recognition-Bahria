import uuid

import pytest

from ai_engine.decision import Gate, decide, liveness_gate
from ai_engine.matching import MatchOutcome, MatchResult

SID = uuid.uuid4()
MATCH = MatchResult(MatchOutcome.MATCH, SID, 0.7, 0.3)


@pytest.mark.parametrize("mode,passive,challenge,expected", [
    ("ACTIVE", None, None, Gate.NEED_CHALLENGE),
    ("ACTIVE", None, "PASSED", Gate.PASS),
    ("ACTIVE", None, "FAILED", Gate.FAIL),
    ("PASSIVE", None, None, Gate.NEED_PASSIVE),
    ("PASSIVE", "GENUINE", None, Gate.PASS),
    ("PASSIVE", "UNCERTAIN", None, Gate.UNCERTAIN),
    ("PASSIVE", "SPOOF", None, Gate.FAIL),
    ("HYBRID", "GENUINE", None, Gate.PASS),
    ("HYBRID", "SPOOF", None, Gate.FAIL),
    ("HYBRID", "UNCERTAIN", None, Gate.NEED_CHALLENGE),
    ("HYBRID", "UNCERTAIN", "PASSED", Gate.PASS),
    ("HYBRID", "UNCERTAIN", "FAILED", Gate.FAIL),
    ("STRICT", "GENUINE", None, Gate.NEED_CHALLENGE),   # both checks required
    ("STRICT", "GENUINE", "PASSED", Gate.PASS),
    ("STRICT", "SPOOF", "PASSED", Gate.FAIL),
    ("STRICT", "UNCERTAIN", None, Gate.UNCERTAIN),
])
def test_liveness_gate(mode, passive, challenge, expected):
    assert liveness_gate(mode, passive, challenge) is expected


def test_none_mode_rejected_for_live():
    with pytest.raises(ValueError):
        liveness_gate("NONE", "GENUINE", None)


def test_verified_only_when_everything_passes():
    d = decide(Gate.PASS, MATCH, in_roster=True, consent_active=True)
    assert d.mark_present and d.outcome == "VERIFIED" and d.candidate == SID


def test_failed_liveness_never_marks_and_goes_to_review():
    d = decide(Gate.FAIL, MATCH, True, True)
    assert not d.mark_present and d.track_status == "SPOOF_SUSPECTED" and d.review_reason == "SUSPECTED_SPOOF"


def test_challenge_timeout_is_review_not_spoof():
    d = decide(Gate.FAIL, MATCH, True, True, challenge_fail_reason="CHALLENGE_TIMEOUT")
    assert not d.mark_present and d.track_status == "REVIEW" and d.review_reason == "CHALLENGE_TIMEOUT"


def test_uncertain_liveness_review():
    d = decide(Gate.UNCERTAIN, MATCH, True, True)
    assert not d.mark_present and d.review_reason == "LIVENESS_UNCERTAIN"


def test_not_in_roster_hides_identity():
    d = decide(Gate.PASS, MATCH, in_roster=False, consent_active=True)
    assert d.outcome == "NOT_ELIGIBLE" and not d.mark_present and d.candidate is None


def test_consent_withdrawn_not_eligible():
    d = decide(Gate.PASS, MATCH, in_roster=True, consent_active=False)
    assert d.outcome == "NOT_ELIGIBLE" and not d.mark_present


def test_ambiguous_and_unknown_go_to_review():
    amb = decide(Gate.PASS, MatchResult(MatchOutcome.REVIEW_AMBIGUOUS, SID, 0.6, 0.58), True, True)
    unk = decide(Gate.PASS, MatchResult(MatchOutcome.UNKNOWN, None, 0.1, None), True, True)
    assert amb.review_reason == "AMBIGUOUS_MATCH" and not amb.mark_present
    assert unk.review_reason == "UNKNOWN" and not unk.mark_present


def test_decide_before_liveness_concluded_is_error():
    with pytest.raises(ValueError):
        decide(Gate.NEED_CHALLENGE, MATCH, True, True)
