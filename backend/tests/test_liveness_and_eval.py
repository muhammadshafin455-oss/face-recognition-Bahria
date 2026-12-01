import numpy as np

from ai_engine import liveness_active as la
from ai_engine.config import LivenessPolicy
from ai_engine.evaluation import apcer_bpcer, eer, far_frr, open_set_summary
from ai_engine.liveness_passive import classify
from ai_engine.tracking import IouTracker, iou
from app.services.csv_export import safe_cell, to_csv

P = LivenessPolicy(challenge_timeout_s=5.0)
NEUTRAL = la.FaceSignals(ear=0.30, yaw=0.0)
CLOSED = la.FaceSignals(ear=0.10, yaw=0.0)


def _ch(action):
    return la.Challenge(action=action, track_id="t-1", session_id="s", started_at=0.0, expires_at=5.0)


def _run(ch, signals):
    for k, s in enumerate(signals):
        la.step(ch, s, 0.1 * (k + 1), P, "t-1", "s")
    return ch


def test_blink_requires_full_transition():
    assert _run(_ch("BLINK"), [NEUTRAL, CLOSED, NEUTRAL]).state is la.ChallengeState.PASSED
    # eyes closed from the start (e.g. photo with closed eyes) never passes
    assert _run(_ch("BLINK"), [CLOSED, CLOSED, CLOSED]).state is la.ChallengeState.WAIT_NEUTRAL
    # static open-eyed photo never passes
    assert _run(_ch("BLINK"), [NEUTRAL] * 10).state is la.ChallengeState.WAIT_ACTION


def test_turn_left_and_wrong_direction():
    left = la.FaceSignals(ear=0.3, yaw=0.2)
    right = la.FaceSignals(ear=0.3, yaw=-0.2)
    assert _run(_ch("TURN_LEFT"), [NEUTRAL, left, NEUTRAL]).state is la.ChallengeState.PASSED
    ch = _run(_ch("TURN_LEFT"), [NEUTRAL, right])
    assert ch.state is la.ChallengeState.WAIT_ACTION and ch.wrong_direction_seen   # not accepted, not failed
    la.step(ch, NEUTRAL, 6.0, P, "t-1", "s")
    assert ch.fail_reason == "WRONG_DIRECTION_TIMEOUT"
    assert _run(_ch("TURN_LEFT"), [NEUTRAL, right, NEUTRAL, left, NEUTRAL]).state is la.ChallengeState.PASSED


def test_challenge_timeout_and_binding():
    ch = _ch("BLINK")
    la.step(ch, NEUTRAL, 6.0, P, "t-1", "s")
    assert ch.state is la.ChallengeState.FAILED and ch.fail_reason == "CHALLENGE_TIMEOUT"
    ch2 = _ch("BLINK")
    la.step(ch2, NEUTRAL, 0.1, P, "t-2", "s")   # another track cannot answer this challenge
    assert ch2.fail_reason == "CHALLENGE_BINDING_MISMATCH"


def test_ear_formula():
    pts = np.zeros((478, 2), dtype=np.float32)
    # p1..p6 for an eye 10 wide and 3 tall
    for idx, xy in zip(la.LEFT_EYE, [(0, 0), (3, 1.5), (7, 1.5), (10, 0), (7, -1.5), (3, -1.5)]):
        pts[idx] = xy
    assert abs(la.eye_aspect_ratio(pts, la.LEFT_EYE) - 0.3) < 1e-6


def test_passive_three_way():
    assert classify(0.9, 0.7, 0.3) == "SPOOF"
    assert classify(0.1, 0.7, 0.3) == "GENUINE"
    assert classify(0.5, 0.7, 0.3) == "UNCERTAIN"


def test_tracker_keeps_id_and_expires():
    tr = IouTracker(max_age_s=1.0)
    f1 = np.array([[10, 10, 50, 50] + [0] * 10 + [0.9]], dtype=np.float32)
    v, _ = tr.update(f1, 0.0)
    tid = v[0].track_id
    v, _ = tr.update(f1 + np.array([[2, 2, 0, 0] + [0] * 11]), 0.2)
    assert v[0].track_id == tid
    _, expired = tr.update(np.zeros((0, 15), dtype=np.float32), 2.0)
    assert [t.track_id for t in expired] == [tid]
    assert iou(np.array([0, 0, 10, 10]), np.array([20, 20, 5, 5])) == 0.0


def test_eer_and_far_frr():
    g = np.array([0.6, 0.7, 0.8, 0.9])
    i = np.array([0.1, 0.2, 0.3, 0.65])
    s = far_frr(g, i, [0.5])[0]
    assert s["far"] == 0.25 and s["frr"] == 0.0
    e, t = eer(g, i)
    assert 0.0 <= e <= 0.25


def test_open_set_and_pad_metrics():
    m = open_set_summary([("a", "a"), ("b", None), ("c", "a"), (None, None), (None, "b")])
    assert m["openSet"] == {"unknownTrials": 2, "unknownRejected": 1, "misidentifications": 2}
    pad = apcer_bpcer(["attack", "attack", "bonafide", "bonafide"], ["print", "replay", None, None], [True, False, True, False])
    assert pad["apcerByAttack"] == {"print": 1.0, "replay": 0.0} and pad["bpcer"] == 0.5


def test_csv_formula_injection_escaped():
    assert safe_cell("=HYPERLINK(1)") == "'=HYPERLINK(1)"
    assert safe_cell("+92") == "'+92"
    assert safe_cell("Ali") == "Ali"
    assert to_csv(["a"], []) == "a\r\n"   # empty export has headers only
