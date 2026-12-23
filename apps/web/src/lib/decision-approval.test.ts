import { describe, expect, it } from "vitest";
import { draftApproval } from "./decision-approval.ts";

describe("draft decision approval", () => {
  it("offers confirm controls to owners and maintainers only", () => {
    expect(draftApproval("draft", "owner")).toBe("confirm");
    expect(draftApproval("draft", "maintainer")).toBe("confirm");
    expect(draftApproval("draft", "member")).toBe("waiting");
    expect(draftApproval("draft", "viewer")).toBe("waiting");
    expect(draftApproval("draft", undefined)).toBe("waiting");
  });

  it("offers nothing once a decision is no longer a draft", () => {
    expect(draftApproval("confirmed", "owner")).toBe("none");
    expect(draftApproval("superseded", "member")).toBe("none");
  });
});
