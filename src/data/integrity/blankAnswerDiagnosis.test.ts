// Rows the results screen shows as «مكتملة» with every answer column «—»
// (field report 2026-12-06). The owner cannot share workspace data, so the
// diagnosis reports only how many rows fall under each cause, and restores the
// one cause the app can undo from its own record: values a later save blanked,
// still held in the answer's value history.
import { beforeEach, describe, expect, it } from "vitest";

import { createMemoryDirectory } from "../storage/memoryDirectory";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { PreparedPopulationRow } from "../population/populationTypes";
import { invalidateMonthLockCache } from "../population/monthLock";
import { saveSampleMaster } from "../sampling/sampleStorage";
import type { SampleMasterData } from "../sampling/sampleTypes";
import { appendDistributionEvents } from "../distribution/distributionStorage";
import { buildAssignEvent, buildCompletedEvent } from "../distribution/distributionLog";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { __clearAnswerEventsCacheForTests, loadEmployeeAnswers, upsertItemAnswer } from "../answers/answerStorage";
import type { FieldAnswer, ItemAnswer } from "../answers/answerTypes";
import type { TemplateSchema } from "../templates/templateTypes";
import { saveTemplate } from "../templates/templateStorage";
import { saveInspectionTemplateSelection } from "../templates/templateSelectionStorage";
import { applyBlankAnswerRestore, diagnoseBlankAnswer, scanBlankAnswers } from "./blankAnswerDiagnosis";

const MONTH = "5-May-2026";

function template(templateId: string, fieldIds: string[]): TemplateSchema {
  return {
    templateId, templateName: templateId, version: 1,
    createdAt: "2026-05-01T00:00:00.000Z", createdBy: "admin", updatedAt: "2026-05-01T00:00:00.000Z", updatedBy: "admin",
    phases: [{ phaseId: "p1", title: "p", description: "", order: 1 }],
    fields: fieldIds.map((fieldId, i) => ({ fieldId, phaseId: "p1", label: `سؤال ${i + 1}`, type: "text", required: false, options: [], order: i + 1 })),
  } as unknown as TemplateSchema;
}

const T1 = template("t1", ["f1", "f2"]);

function answer(id: string, values: FieldAnswer[], opts: Partial<ItemAnswer> = {}): ItemAnswer {
  return {
    xrayImageId: id, templateId: "t1", templateVersion: 1, answers: values,
    lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: "2026-05-02T00:00:00.000Z", answeredBy: "emp1", status: "submitted",
    ...opts,
  };
}

function entry(id: string, status: DistributionEntry["status"] = "pending"): DistributionEntry {
  return { xrayImageId: id, assignedTo: "emp1", status, replacedById: null } as unknown as DistributionEntry;
}

const byId = new Map([[T1.templateId, T1]]);

describe("diagnoseBlankAnswer", () => {
  it("ignores a completed row that shows at least one value", () => {
    expect(diagnoseBlankAnswer(entry("X"), answer("X", [{ fieldId: "f1", value: "نعم" }]), byId, T1)).toBeNull();
  });

  it("ignores a row that is not completed", () => {
    expect(diagnoseBlankAnswer(entry("X"), null, byId, T1)).toBeNull();
    expect(diagnoseBlankAnswer(entry("X"), answer("X", [], { status: "draft", submittedAt: null }), byId, T1)).toBeNull();
  });

  it("no-answer: completed in the distribution log, nothing saved for the assignee", () => {
    expect(diagnoseBlankAnswer(entry("X", "completed"), null, byId, T1)?.cause).toBe("no-answer");
  });

  it("empty-values, recoverable from the newest history entry that had values", () => {
    const blanked = answer("X", [{ fieldId: "f1", value: "" }], {
      valueHistory: [
        { changedAt: "a", changedBy: "emp1", reason: "save", previous: { answers: [{ fieldId: "f1", value: "قديم" }], status: "submitted", submittedAt: "s", lastSavedAt: "l" } },
        { changedAt: "b", changedBy: "emp1", reason: "save", previous: { answers: [{ fieldId: "f1", value: "نعم" }, { fieldId: "f2", value: "لا" }], status: "submitted", submittedAt: "s", lastSavedAt: "l" } },
        { changedAt: "c", changedBy: "emp1", reason: "save", previous: { answers: [], status: "submitted", submittedAt: "s", lastSavedAt: "l" } },
      ],
    });
    const found = diagnoseBlankAnswer(entry("X"), blanked, byId, T1);
    expect(found?.cause).toBe("empty-values");
    expect(found?.fix).toEqual({ kind: "values", answers: [{ fieldId: "f1", value: "نعم" }, { fieldId: "f2", value: "لا" }] });
  });

  it("empty-values with no history to restore from", () => {
    const found = diagnoseBlankAnswer(entry("X"), answer("X", []), byId, T1);
    expect(found).toMatchObject({ cause: "empty-values", fix: null });
  });

  it("template-missing: the answer's own template could not be loaded", () => {
    expect(diagnoseBlankAnswer(entry("X"), answer("X", [{ fieldId: "old", value: "نعم" }], { templateId: "gone" }), byId, T1)?.cause)
      .toBe("template-missing");
  });

  it("fields-not-in-template: the template loads but holds none of the answer's fields", () => {
    expect(diagnoseBlankAnswer(entry("X"), answer("X", [{ fieldId: "old", value: "نعم" }]), byId, T1)?.cause)
      .toBe("fields-not-in-template");
  });
});

const row = (id: string) => ({ xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" }) as unknown as PreparedPopulationRow;

async function seed(root: DirectoryHandleLike): Promise<void> {
  await saveTemplate(root, T1);
  await saveInspectionTemplateSelection(root, { templateId: "t1", updatedAt: "2026-05-01T00:00:00.000Z", updatedBy: "admin" });
  await saveSampleMaster(root, MONTH, {
    rngSeed: "s", totalRequested: 3, totalActual: 3, certScanRequested: 0, nonCertScanRequested: 0,
    certScanActual: 0, nonCertScanActual: 3, portAllocations: [], stageAllocations: [],
    drawnAt: "2026-05-01T00:00:00.000Z", drawnBy: "admin", rows: [row("A"), row("B"), row("C")],
  } as SampleMasterData);
  await appendDistributionEvents(root, MONTH, ["A", "B", "C"].map((id) => buildAssignEvent({ xrayImageId: id, assignedTo: "emp1", eventBy: "admin" })));
  await appendDistributionEvents(root, MONTH, [buildCompletedEvent({ xrayImageId: "C", assignedTo: "emp1", eventBy: "sup1" })]);
  // A: answered, then re-saved blank. B: answered normally. C: completed with no answer.
  expect((await upsertItemAnswer(root, MONTH, "emp1", answer("A", [{ fieldId: "f1", value: "نعم" }]))).ok).toBe(true);
  expect((await upsertItemAnswer(root, MONTH, "emp1", answer("A", [], { lastSavedAt: "2026-05-03T00:00:00.000Z" }))).ok).toBe(true);
  expect((await upsertItemAnswer(root, MONTH, "emp1", answer("B", [{ fieldId: "f2", value: "لا" }]))).ok).toBe(true);
}

describe("scanBlankAnswers / applyBlankAnswerRestore", () => {
  beforeEach(() => {
    invalidateMonthLockCache();
    __clearAnswerEventsCacheForTests();
  });

  it("counts each blank completed row by cause, restores the recoverable ones, and is idempotent", async () => {
    const root = createMemoryDirectory("blank") as DirectoryHandleLike;
    await seed(root);

    const scan = await scanBlankAnswers(root, MONTH);
    expect(scan.cases.map((c) => [c.xrayImageId, c.cause, c.fix !== null]).sort()).toEqual([
      ["A", "empty-values", true],
      ["C", "no-answer", false],
    ]);

    const applied = await applyBlankAnswerRestore(root, MONTH);
    expect(applied).toEqual({ ok: true, restored: 1 });
    const a = (await loadEmployeeAnswers(root, MONTH, "emp1")).items.find((i) => i.xrayImageId === "A");
    expect(a).toMatchObject({ status: "submitted", answers: [{ fieldId: "f1", value: "نعم" }] });

    expect((await scanBlankAnswers(root, MONTH)).cases.map((c) => c.xrayImageId)).toEqual(["C"]);
    expect(await applyBlankAnswerRestore(root, MONTH)).toEqual({ ok: true, restored: 0 });
  });
});

describe("diagnoseBlankAnswer — fixes from context", () => {
  const IMPORT = "adh-3f8a1b2c-1111-4222-8333-944455556666";
  const OLD_IMPORT = "adh-9e8d7c6b-1111-4222-8333-944455556666";

  it("answer-under-old-id: the case moved from exceptional to index (ADHOC-…-X → X)", () => {
    const stray = { folder: `adhoc-${IMPORT}`, owner: "emp1", item: answer(`ADHOC-${IMPORT}-X`, [{ fieldId: "f1", value: "نعم" }]) };
    const ctx = { strays: new Map([["X", [stray]]]), unreadable: new Set<string>(), labelOf: new Map<string, string>() };
    expect(diagnoseBlankAnswer(entry("X", "completed"), null, byId, T1, ctx)).toEqual({
      xrayImageId: "X", assignedTo: "emp1", cause: "answer-under-old-id", fix: { kind: "copy", from: stray },
    });
  });

  it("answer-under-old-id: v164.3 rebuilt a double-prefixed ad-hoc id, and the case is still pending", () => {
    const oldId = `ADHOC-${IMPORT}-ADHOC-${OLD_IMPORT}-X`;
    const stray = { folder: `adhoc-${IMPORT}`, owner: "emp1", item: answer(oldId, [{ fieldId: "f1", value: "نعم" }]) };
    const ctx = { strays: new Map([["X", [stray]]]), unreadable: new Set<string>(), labelOf: new Map<string, string>() };
    expect(diagnoseBlankAnswer(entry(`ADHOC-${IMPORT}-X`), null, byId, T1, ctx)?.fix).toEqual({ kind: "copy", from: stray });
  });

  it("does not copy over an assignee whose answers could not all be read", () => {
    const stray = { folder: "m", owner: "emp1", item: answer(`ADHOC-${IMPORT}-X`, [{ fieldId: "f1", value: "نعم" }]) };
    const ctx = { strays: new Map([["X", [stray]]]), unreadable: new Set(["emp1"]), labelOf: new Map<string, string>() };
    expect(diagnoseBlankAnswer(entry("X", "completed"), null, byId, T1, ctx)).toMatchObject({ cause: "no-answer", fix: null });
  });

  it("template-missing: re-points each old field at the active template's field asking the same question", () => {
    const ctx = { strays: new Map(), unreadable: new Set<string>(), labelOf: new Map([["old1", "سؤال 2"], ["old2", "سؤال محذوف"]]) };
    const old = answer("X", [{ fieldId: "old1", value: "لا" }, { fieldId: "old2", value: "ب" }], { templateId: "gone", templateVersion: 3 });
    expect(diagnoseBlankAnswer(entry("X"), old, byId, T1, ctx)).toMatchObject({
      cause: "template-missing",
      fix: { kind: "remap", templateId: "t1", templateVersion: 1, answers: [{ fieldId: "f2", value: "لا" }, { fieldId: "old2", value: "ب" }] },
    });
  });

  it("fields-not-in-template: a rebuilt template, recovered through an old copy's question text", () => {
    const ctx = { strays: new Map(), unreadable: new Set<string>(), labelOf: new Map([["old1", "سؤال 1"]]) };
    expect(diagnoseBlankAnswer(entry("X"), answer("X", [{ fieldId: "old1", value: "نعم" }]), byId, T1, ctx)?.fix)
      .toEqual({ kind: "remap", templateId: "t1", templateVersion: 1, answers: [{ fieldId: "f1", value: "نعم" }] });
  });

  it("no remap when no old copy names the field", () => {
    expect(diagnoseBlankAnswer(entry("X"), answer("X", [{ fieldId: "old1", value: "نعم" }]), byId, T1)?.fix).toBeNull();
  });
});

describe("applyBlankAnswerRestore — a template rebuilt after the answers", () => {
  beforeEach(() => {
    invalidateMonthLockCache();
    __clearAnswerEventsCacheForTests();
  });

  it("finds the old question text in the template's own edit history and re-saves the answer on the current fields", async () => {
    const root = createMemoryDirectory("remap") as DirectoryHandleLike;
    await saveTemplate(root, template("t1", ["old1"]));
    await saveInspectionTemplateSelection(root, { templateId: "t1", updatedAt: "2026-05-01T00:00:00.000Z", updatedBy: "admin" });
    await saveSampleMaster(root, MONTH, {
      rngSeed: "s", totalRequested: 1, totalActual: 1, certScanRequested: 0, nonCertScanRequested: 0,
      certScanActual: 0, nonCertScanActual: 1, portAllocations: [], stageAllocations: [],
      drawnAt: "2026-05-01T00:00:00.000Z", drawnBy: "admin", rows: [row("A")],
    } as SampleMasterData);
    await appendDistributionEvents(root, MONTH, [buildAssignEvent({ xrayImageId: "A", assignedTo: "emp1", eventBy: "admin" })]);
    expect((await upsertItemAnswer(root, MONTH, "emp1", answer("A", [{ fieldId: "old1", value: "نعم" }]))).ok).toBe(true);
    // Rebuilt: same question, fresh field id. The pre-edit copy goes to the template's history.
    await saveTemplate(root, template("t1", ["new1"]));

    expect((await scanBlankAnswers(root, MONTH)).cases.map((c) => [c.cause, c.fix?.kind])).toEqual([["fields-not-in-template", "remap"]]);
    expect(await applyBlankAnswerRestore(root, MONTH)).toEqual({ ok: true, restored: 1 });
    expect((await loadEmployeeAnswers(root, MONTH, "emp1")).items[0]!.answers).toEqual([{ fieldId: "new1", value: "نعم" }]);
    expect((await scanBlankAnswers(root, MONTH)).cases).toEqual([]);
  });
});
