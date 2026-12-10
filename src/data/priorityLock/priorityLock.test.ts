import { describe, expect, it } from "vitest";
import type { UserPriority } from "../../auth/authTypes";
import type { ManagedLoginUser } from "../../auth/userManagement";
import type { ItemAnswer } from "../answers/answerTypes";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { namespacedXrayImageId } from "../adhocImport/adhocImportModel";
import {
  entriesInPriorityScope,
  isPriorityExempt,
  isPriorityHeld,
  parseUserPriority,
  priorityField,
  priorityImportIds,
  priorityProgress,
  withPriority,
} from "./priorityLock";

const PRIORITY: UserPriority = {
  importId: "adh-day2",
  fileName: "day2.xlsx",
  setBy: "admin",
  setAt: "2026-12-09T10:00:00.000Z",
  cases: ["adh-day1::XR-1", "adh-day2::XR-4"],
};

function entry(importId: string, id: string, assignedTo = "emp", status: DistributionEntry["status"] = "pending") {
  return {
    xrayImageId: namespacedXrayImageId(importId, id),
    assignedTo,
    status,
    replacedById: null,
    lastEventAt: "2026-12-09T09:00:00.000Z",
    adhocImportId: importId,
  } as DistributionEntry & { adhocImportId: string };
}

function answer(importId: string, id: string, answeredBy = "emp", status: ItemAnswer["status"] = "submitted"): ItemAnswer {
  return { xrayImageId: namespacedXrayImageId(importId, id), answeredBy, status } as ItemAnswer;
}

describe("parseUserPriority", () => {
  it("reads a stored priority and drops malformed case keys", () => {
    expect(parseUserPriority({ ...PRIORITY, cases: ["adh-day1::XR-1", 7] })).toEqual({ ...PRIORITY, cases: ["adh-day1::XR-1"] });
  });

  it("keeps well-formed duplicate links and drops the rest", () => {
    const link = { assignee: "emp", caseKey: "adh-day1::XR-1", folder: "5-May-2026", xrayImageId: "XR-1" };
    expect(parseUserPriority({ ...PRIORITY, links: [link, { ...link, folder: "" }, "x"] })).toEqual({ ...PRIORITY, links: [link] });
    expect(parseUserPriority({ ...PRIORITY, links: [] })).toEqual(PRIORITY);
  });

  it("reads the last duplicates review and its counts", () => {
    const reviewed = { ...PRIORITY, duplicatesCheckedAt: "2026-12-10T10:00:00Z", duplicatesResult: { copied: 2, pulled: 5, skipped: 1 } };
    expect(parseUserPriority(reviewed)).toEqual(reviewed);
    expect(parseUserPriority({ ...PRIORITY, duplicatesResult: { copied: "x", pulled: -1 } })).toEqual({
      ...PRIORITY, duplicatesResult: { copied: 0, pulled: 0, skipped: 0 },
    });
  });

  it("is undefined without an import id", () => {
    expect(parseUserPriority(null)).toBeUndefined();
    expect(parseUserPriority({ fileName: "x" })).toBeUndefined();
  });

  it("keeps an ordinary account free of the key", () => {
    expect(priorityField(undefined)).toEqual({});
    expect(priorityField(PRIORITY)).toEqual({ priority: PRIORITY });
  });
});

describe("the held file's scope", () => {
  it("covers its cases in every import store they live in, and nothing else there", () => {
    expect(priorityImportIds(PRIORITY)).toEqual(["adh-day1", "adh-day2"]);
    const scoped = entriesInPriorityScope(
      [entry("adh-day1", "XR-1"), entry("adh-day1", "XR-9"), entry("adh-day2", "XR-4"), entry("adh-other", "XR-1")],
      PRIORITY
    );
    expect(scoped.map((e) => e.xrayImageId)).toEqual([
      namespacedXrayImageId("adh-day1", "XR-1"),
      namespacedXrayImageId("adh-day2", "XR-4"),
    ]);
  });
});

describe("priorityProgress", () => {
  it("counts a submitted answer or a completed entry as done; drafts and others' answers do not", () => {
    const entries = [entry("a", "1"), entry("a", "2"), entry("a", "3", "emp", "completed"), entry("a", "4")];
    const answers = [answer("a", "1"), answer("a", "2", "emp", "draft"), answer("a", "4", "someone-else")];
    expect(priorityProgress(entries, answers, "emp")).toEqual({ total: 4, done: 2 });
  });

  it("counts a replacement the employee asked for as done — it now waits on an approver", () => {
    const entries = [entry("a", "1", "emp", "replacement-requested"), entry("a", "2")];
    expect(priorityProgress(entries, [], "emp")).toEqual({ total: 2, done: 1 });
  });

  it("ignores replaced cases and cases of other employees", () => {
    const entries = [entry("a", "1"), entry("a", "2", "emp", "replaced"), entry("a", "3", "other")];
    expect(priorityProgress(entries, [answer("a", "1")], "emp")).toEqual({ total: 1, done: 1 });
  });

  it("holds only while something is unfinished", () => {
    expect(isPriorityHeld({ total: 5, done: 4 })).toBe(true);
    expect(isPriorityHeld({ total: 5, done: 5 })).toBe(false);
    expect(isPriorityHeld({ total: 0, done: 0 })).toBe(false);
  });

  it("never holds the admin", () => {
    expect(isPriorityExempt("admin")).toBe(true);
    expect(isPriorityExempt("employee")).toBe(false);
  });
});

describe("withPriority", () => {
  const users = [
    { username: "emp", updatedAt: "old" },
    { username: "other", updatedAt: "old" },
  ] as ManagedLoginUser[];

  it("sets the priority on the named accounts only", () => {
    const next = withPriority(users, new Set(["emp"]), PRIORITY, "now");
    expect(next[0]).toMatchObject({ priority: PRIORITY, updatedAt: "now" });
    expect(next[1]).toBe(users[1]);
  });

  it("clearing removes the key entirely («إرجاع نشط»)", () => {
    const held = withPriority(users, new Set(["emp"]), PRIORITY, "now");
    const cleared = withPriority(held, new Set(["emp"]), null, "later");
    expect("priority" in cleared[0]).toBe(false);
  });
});
