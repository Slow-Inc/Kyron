import type { DecisionRecord, ProjectRole } from "@kyron/contracts";

export function isProjectManager(role: ProjectRole | undefined): boolean {
  return role === "owner" || role === "maintainer";
}

/** What the decision card offers: confirm controls, a waiting note, or neither once confirmed. */
export function draftApproval(
  status: DecisionRecord["status"],
  role: ProjectRole | undefined,
): "confirm" | "waiting" | "none" {
  if (status !== "draft") return "none";
  return isProjectManager(role) ? "confirm" : "waiting";
}
