import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusChip, statusSpec } from "./StatusChip";

describe("StatusChip", () => {
  it("always renders a text label alongside the icon", () => {
    render(<StatusChip status="PRESENT" />);
    expect(screen.getByText("Present")).toBeInTheDocument();
    const chip = screen.getByText("Present").closest("[data-status]")!;
    expect(chip.querySelector("svg")).not.toBeNull();
  });

  it("never uses the danger tone for success states", () => {
    for (const s of ["PRESENT", "VERIFIED", "RESOLVED", "ENROLLED", "ALREADY_MARKED", "COMPLETED", "READY"]) {
      expect(statusSpec(s).tone).toBe("success");
    }
  });

  it("humanizes unknown statuses instead of failing", () => {
    render(<StatusChip status="SOME_NEW_STATE" />);
    expect(screen.getByText("Some new state")).toBeInTheDocument();
  });

  it("allows a custom label", () => {
    render(<StatusChip status="ACTIVE" label="Session live" />);
    expect(screen.getByText("Session live")).toBeInTheDocument();
  });

  it("labels spoof suspicion as suspected, not proven", () => {
    render(<StatusChip status="SPOOF_SUSPECTED" />);
    expect(screen.getByText("Spoof suspected")).toBeInTheDocument();
  });
});
