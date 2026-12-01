import numpy as np
import pytest

from ai_engine.matching import (
    MatchOutcome,
    MatchResult,
    MatchThresholds,
    build_template,
    l2_normalize,
    match,
    temporal_vote,
)

TH = MatchThresholds(t_reject=0.3, t_accept=0.5, margin=0.1)


def unit(*v):
    return l2_normalize(np.array(v, dtype=np.float32))


def test_template_is_normalised_mean_of_normalised():
    t = build_template([np.array([2.0, 0, 0]), np.array([0, 5.0, 0])])
    assert np.isclose(np.linalg.norm(t), 1.0)
    assert np.allclose(t, unit(1, 1, 0))


def test_build_template_rejects_empty():
    with pytest.raises(ValueError):
        build_template(np.zeros((0, 3)))


def test_clear_match():
    g = {"a": unit(1, 0, 0), "b": unit(0, 1, 0)}
    r = match(unit(1, 0.05, 0), g, TH)
    assert r.outcome is MatchOutcome.MATCH and r.candidate == "a"
    assert r.s1 > r.s2


def test_unknown_below_reject():
    g = {"a": unit(1, 0, 0), "b": unit(0, 1, 0)}
    r = match(unit(0, 0, 1), g, TH)
    assert r.outcome is MatchOutcome.UNKNOWN and r.candidate is None


def test_review_between_reject_and_accept():
    g = {"a": unit(1, 0, 0)}
    probe = unit(0.4, 0.9165, 0)  # cos ~= 0.4
    r = match(probe, g, TH)
    assert r.outcome is MatchOutcome.REVIEW_LOW_SCORE and r.candidate == "a"


def test_ambiguous_when_margin_small():
    g = {"a": unit(1, 0.0, 0), "b": unit(1, 0.1, 0)}
    r = match(unit(1, 0.05, 0), g, TH)
    assert r.outcome is MatchOutcome.REVIEW_AMBIGUOUS


def test_one_person_gallery_skips_margin():
    r = match(unit(1, 0.05, 0), {"only": unit(1, 0, 0)}, TH)
    assert r.outcome is MatchOutcome.MATCH and r.s2 is None


def test_empty_gallery():
    assert match(unit(1, 0, 0), {}, TH).outcome is MatchOutcome.EMPTY_GALLERY


def test_dimension_mismatch_raises():
    with pytest.raises(ValueError):
        match(unit(1, 0, 0), {"a": unit(1, 0)}, TH)


def test_threshold_validation():
    with pytest.raises(ValueError):
        MatchThresholds(t_reject=0.6, t_accept=0.5, margin=0.1)


def M(c, s=0.8):
    return MatchResult(MatchOutcome.MATCH, c, s, 0.2)


def test_temporal_vote_waits_then_confirms():
    assert temporal_vote([M("a")], 3) is None
    v = temporal_vote([M("a"), M("a"), M("a")], 3)
    assert v.outcome is MatchOutcome.MATCH and v.candidate == "a"


def test_temporal_vote_identity_switch_goes_to_review():
    v = temporal_vote([M("a"), M("b"), M("a")], 3)
    assert v.outcome is MatchOutcome.REVIEW_AMBIGUOUS


def test_temporal_vote_mixed_unknown_not_auto_match():
    unk = MatchResult(MatchOutcome.UNKNOWN, None, 0.1, 0.05)
    v = temporal_vote([M("a"), unk, M("a")], 3)
    assert v.outcome is not MatchOutcome.MATCH
