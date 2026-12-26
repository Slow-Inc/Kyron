import type { DecisionRecord, ProjectRole } from "@kyron/contracts";

export function isProjectManager(role: ProjectRole | undefined): boolean {
  return role === "owner" || role === "maintainer";
}

/** May add and change the project's data. A viewer only reads it. */
export function isProjectEditor(role: ProjectRole | undefined): boolean {
  return role !== undefined && role !== "viewer";
}

/** What the decision card offers: confirm controls, a waiting note, or neither once confirmed. */
export function draftApproval(
  status: DecisionRecord["status"],
  role: ProjectRole | undefined,
): "confirm" | "waiting" | "none" {
  if (status !== "draft") return "none";
  return isProjectManager(role) ? "confirm" : "waiting";
}
