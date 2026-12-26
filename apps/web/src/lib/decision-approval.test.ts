import { describe, expect, it } from "vitest";
import { draftApproval, isProjectEditor } from "./decision-approval.ts";

describe("adding data", () => {
  it("is for everyone in the project except a viewer", () => {
    const roles = ["owner", "maintainer", "member", "viewer", undefined] as const;
    expect(roles.filter(isProjectEditor)).toEqual(["owner", "maintainer", "member"]);
  });
});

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
