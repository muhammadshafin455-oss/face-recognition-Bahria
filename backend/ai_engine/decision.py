"""Server-authoritative attendance decision policy (PRD §6.3 hybrid + §6.4).

Two small pure functions, readable top-to-bottom:

1. ``liveness_gate``  — what the configured liveness strategy says about this face.
2. ``decide``         — combine liveness, identity, roster and consent into an outcome.

Only ``decide(...).mark_present`` may lead to an attendance insert, and the caller
must still re-check session status and consent inside the database transaction.
"""
from __future__ import annotations

import enum
from dataclasses import dataclass

from ai_engine.matching import MatchOutcome, MatchResult

LIVE_MODES = ("ACTIVE", "PASSIVE", "HYBRID", "STRICT")


class Gate(str, enum.Enum):
    PASS = "PASS"                      # liveness requirement satisfied
    FAIL = "FAIL"                      # evidence of a presentation attack (or failed challenge)
    UNCERTAIN = "UNCERTAIN"            # cannot decide -> human review, never auto-mark
    NEED_PASSIVE = "NEED_PASSIVE"      # collecting passive frames
    NEED_CHALLENGE = "NEED_CHALLENGE"  # issue / continue an active challenge


def liveness_gate(mode: str, passive: str | None, challenge: str | None) -> Gate:
    """
    mode       ACTIVE | PASSIVE | HYBRID | STRICT
    passive    None (not enough frames yet) | GENUINE | SPOOF | UNCERTAIN
    challenge  None (not issued / in progress) | PASSED | FAILED
    """
    if mode == "ACTIVE":
        if challenge == "PASSED":
            return Gate.PASS
        return Gate.FAIL if challenge == "FAILED" else Gate.NEED_CHALLENGE

    if passive is None:
        return Gate.NEED_PASSIVE
    if passive == "SPOOF":
        return Gate.FAIL               # high spoof score: reject and send to review

    if mode == "PASSIVE":
        return Gate.PASS if passive == "GENUINE" else Gate.UNCERTAIN

    if mode == "HYBRID":
        if passive == "GENUINE":
            return Gate.PASS           # strong genuine score: eligible for matching
        # uncertain -> escalate to an active challenge
        if challenge == "PASSED":
            return Gate.PASS
        return Gate.FAIL if challenge == "FAILED" else Gate.NEED_CHALLENGE

    if mode == "STRICT":
        if passive == "UNCERTAIN":
            return Gate.UNCERTAIN
        if challenge == "PASSED":
            return Gate.PASS           # passive GENUINE *and* challenge passed
        return Gate.FAIL if challenge == "FAILED" else Gate.NEED_CHALLENGE

    raise ValueError(f"Unsupported liveness mode for live attendance: {mode}")


@dataclass(frozen=True)
class Decision:
    outcome: str                 # DecisionOutcome value
    reason_code: str
    track_status: str            # status label shown on the camera overlay
    mark_present: bool = False
    review_reason: str | None = None   # non-None -> create a review item
    candidate: object | None = None    # only kept when policy allows (review / verified)


def decide(gate: Gate, match: MatchResult, in_roster: bool, consent_active: bool,
           challenge_fail_reason: str | None = None) -> Decision:
    """Final decision for a track once liveness has concluded and temporal evidence is in."""
    if gate is Gate.FAIL:
        if challenge_fail_reason:
            review = "CHALLENGE_TIMEOUT" if challenge_fail_reason == "CHALLENGE_TIMEOUT" else "CHALLENGE_FAILED"
            return Decision("LIVENESS_FAILED", challenge_fail_reason, "REVIEW", review_reason=review)
        # "Suspected" — never treated as proven cheating.
        return Decision("LIVENESS_FAILED", "PASSIVE_SPOOF_SCORE", "SPOOF_SUSPECTED", review_reason="SUSPECTED_SPOOF")
    if gate is Gate.UNCERTAIN:
        return Decision("LIVENESS_FAILED", "LIVENESS_UNCERTAIN", "REVIEW", review_reason="LIVENESS_UNCERTAIN")
    if gate is not Gate.PASS:
        raise ValueError("decide() called before liveness concluded")

    if match.outcome in (MatchOutcome.UNKNOWN, MatchOutcome.EMPTY_GALLERY):
        return Decision("UNKNOWN", match.outcome.value, "UNKNOWN", review_reason="UNKNOWN")
    if match.outcome is MatchOutcome.REVIEW_LOW_SCORE:
        return Decision("AMBIGUOUS", "LOW_SIMILARITY", "REVIEW", review_reason="LOW_SIMILARITY", candidate=match.candidate)
    if match.outcome is MatchOutcome.REVIEW_AMBIGUOUS:
        return Decision("AMBIGUOUS", "AMBIGUOUS_MATCH", "REVIEW", review_reason="AMBIGUOUS_MATCH", candidate=match.candidate)

    # Provisional MATCH from here on.
    if not consent_active:
        return Decision("NOT_ELIGIBLE", "CONSENT_INACTIVE", "NOT_ELIGIBLE")
    if not in_roster:
        # Generic message; do not reveal who an out-of-course person is.
        return Decision("NOT_ELIGIBLE", "NOT_IN_ROSTER", "NOT_ELIGIBLE")
    return Decision("VERIFIED", "MATCH", "VERIFIED", mark_present=True, candidate=match.candidate)
