/**
 * A project started from a bid package alone has placeholder details. Once
 * the drawings are read, those placeholders are replaced with what the
 * drawings say. Details a person typed are never overwritten.
 */
import type { ProjectHeader } from "./types";

export const TO_CONFIRM = "To be confirmed";

export type AutofillableProject = {
  name: string;
  customer: string;
  address: string;
  city: string;
  state: string;
  postalCode: string | null;
};

const isOpen = (v: string | null | undefined) =>
  !v || !v.trim() || v.trim() === TO_CONFIRM;

export function projectAutofill(
  project: AutofillableProject,
  header: ProjectHeader,
): Partial<AutofillableProject> {
  const patch: Partial<AutofillableProject> = {};
  const set = (k: keyof AutofillableProject, v: string | null) => {
    if (v?.trim() && isOpen(project[k])) patch[k] = v.trim().slice(0, 200);
  };
  set("name", header.projectName);
  set("customer", header.owner);
  set("address", header.address);
  set("city", header.city);
  set("state", header.state);
  set("postalCode", header.postalCode);
  return patch;
}

/** Fields still showing the placeholder after the autofill. */
export function stillToConfirm(
  project: AutofillableProject,
): (keyof AutofillableProject)[] {
  return (Object.keys(project) as (keyof AutofillableProject)[]).filter(
    (k) => k !== "postalCode" && project[k] === TO_CONFIRM,
  );
}
