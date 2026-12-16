import { describe, expect, it } from "vitest";
import { changedProjectDetails } from "@/lib/projectDetails";
import { SHEET_FIELDS } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";
import type { ProjectIntakePayload } from "@/services/db/projectIntakeService";

/**
 * The five customer-facing details — Contact, Email, Building type, Utility
 * and Scope — printed in every quote's Project Information block and typed
 * nowhere. The only way to fill one in was to finish the project and edit
 * the finished quote.
 *
 * These are structural guarantees rather than behaviour: that the fields
 * exist on both payloads, that they are NOT sheet fields (which is what
 * makes them safe to write outside the sheet path), and that the customer's
 * email stays a separate field from the estimator's.
 */

const DETAIL_FIELDS = [
  "contactPerson",
  "contactEmail",
  "buildingType",
  "utilityCompany",
  "scope",
] as const;

describe("the customer-facing project details", () => {
  it("are carried by the form's own payload", () => {
    // A compile-time check made explicit: if one is dropped from
    // `DraftPayload` this stops type-checking, and the form's
    // `draftPayload` (typed as `DraftPayload`) stops compiling with it.
    const payload: Pick<DraftPayload, (typeof DETAIL_FIELDS)[number]> = {
      contactPerson: "Dana Reyes",
      contactEmail: "dana@example.com",
      buildingType: "Office",
      utilityCompany: "ComEd",
      scope: "Interior LED retrofit",
    };
    for (const field of DETAIL_FIELDS) {
      expect(payload[field]).toBeTruthy();
    }
  });

  it("are carried by the create payload", () => {
    const payload: Pick<ProjectIntakePayload, (typeof DETAIL_FIELDS)[number]> =
      {
        contactPerson: null,
        contactEmail: null,
        buildingType: null,
        utilityCompany: null,
        scope: null,
      };
    // Nullable on the way to the DB — a cleared field is empty, not "".
    for (const field of DETAIL_FIELDS) {
      expect(payload[field]).toBeNull();
    }
  });

  it("are NOT sheet fields, so a sheet write cannot clobber them", () => {
    // This is the property that makes it safe to write them outside
    // `applySheetOpsToProject`. If one ever became a sheet field, the
    // explicit merge in `updateProjectFromIntake` would start fighting
    // `projectColumnsFromSheet` over the same column.
    for (const field of DETAIL_FIELDS) {
      expect(SHEET_FIELDS as readonly string[]).not.toContain(field);
    }
  });

  it("keeps the customer's email separate from the estimator's", () => {
    // Project Information prints the CUSTOMER contact; the letterhead
    // prints whoever wrote the estimate. Merging them would put the
    // estimator's address in front of the customer as their own.
    const payload: Pick<DraftPayload, "contactEmail" | "estimatorEmail"> = {
      contactEmail: "dana@customer.example",
      estimatorEmail: "sam@candelasystems.example",
    };
    expect(payload.contactEmail).not.toBe(payload.estimatorEmail);
  });
});

describe("what a form save writes back", () => {
  const form = {
    contactPerson: "Dana Reyes",
    contactEmail: "dana@example.com",
    buildingType: "Office",
    utilityCompany: "ComEd",
    scope: "Interior LED retrofit",
  };

  it("writes nothing when the form changed none of them", () => {
    // The critical case: the quote page can edit these five too. A form
    // opened before that edit and saved after it must not revert it.
    expect(changedProjectDetails(form, { ...form })).toEqual({});
  });

  it("writes only the field that actually changed", () => {
    const edited = { ...form, utilityCompany: "Ameren" };
    expect(changedProjectDetails(edited, form)).toEqual({
      utilityCompany: "Ameren",
    });
  });

  it("clears a field the estimator emptied, rather than skipping it", () => {
    const edited = { ...form, buildingType: "   " };
    expect(changedProjectDetails(edited, form)).toEqual({
      buildingType: null,
    });
  });

  it("ignores whitespace-only differences", () => {
    const edited = { ...form, scope: "  Interior LED retrofit  " };
    expect(changedProjectDetails(edited, form)).toEqual({});
  });

  it("writes everything when there is no snapshot to compare against", () => {
    // A legacy project: the form was reconstructed from these columns, so
    // writing them back is a no-op unless something was typed.
    expect(changedProjectDetails(form, null)).toEqual({
      contactPerson: "Dana Reyes",
      contactEmail: "dana@example.com",
      buildingType: "Office",
      utilityCompany: "ComEd",
      scope: "Interior LED retrofit",
    });
  });

  it("treats a snapshot saved before these existed as blank", () => {
    // An older snapshot has none of the five keys. A value typed now is a
    // change; a field left blank is not.
    const partial = changedProjectDetails(
      { ...form, contactPerson: "", contactEmail: "" },
      {},
    );
    expect(partial).toEqual({
      buildingType: "Office",
      utilityCompany: "ComEd",
      scope: "Interior LED retrofit",
    });
  });
});
