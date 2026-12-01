import { describe, expect, it } from "vitest";
import type { TrackOut } from "@/api/types";
import { trackLabel } from "./LiveAttendancePage";

const box = { x: 0.1, y: 0.1, width: 0.2, height: 0.3 };

describe("trackLabel", () => {
  it("shows the name only for verified / already-marked tracks", () => {
    expect(trackLabel({ trackId: "t1", box, status: "VERIFIED", label: "Ayesha Khan" })).toBe("Verified: Ayesha Khan");
    expect(trackLabel({ trackId: "t1", box, status: "ALREADY_MARKED", label: "Ayesha Khan" })).toBe("Already marked: Ayesha Khan");
  });

  it("never shows a name on unverified tracks even if the server sent one", () => {
    const statuses: TrackOut["status"][] = ["DETECTING", "REVIEW", "UNKNOWN", "CHALLENGE", "CHECKING_LIVENESS", "SPOOF_SUSPECTED", "NOT_ELIGIBLE", "QUALITY_ISSUE"];
    for (const status of statuses) {
      expect(trackLabel({ trackId: "t2", box, status, label: "Someone Else" })).not.toContain("Someone Else");
    }
  });
});
