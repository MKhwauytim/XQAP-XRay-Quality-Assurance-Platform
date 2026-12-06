/* @vitest-environment jsdom */
// The admin surface that brings back answers which read as "not inspected"
// because their case moved after it was answered. Scan previews; the relink
// itself only runs after confirmation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { createMemoryDirectory } from "../../../../data/storage/memoryDirectory";
import type { DirectoryHandleLike } from "../../../../data/storage/fileSystemAccess";
import { clearSession, writeSession } from "../../../../auth/authSession";
import { createEmptyUserManagementState, writeUserManagementState } from "../../../../auth/userManagement";
import { getPopulationMonthDir } from "../../../../data/workspace/workspacePaths";
import { DEFAULT_LABELS } from "../../../../data/labels/labelsStore";
import { setReadOnlyMode } from "../../../../data/storage/readOnlyMode";
import { liveSampleRows, loadSampleMaster, saveSampleMaster } from "../../../../data/sampling/sampleStorage";
import { executeReplacement } from "../../../../data/distribution/replacement";
import type { SampleMasterData } from "../../../../data/sampling/sampleTypes";
import type { PreparedPopulationRow } from "../../../../data/population/populationTypes";
import { appendDistributionEvents, loadDistributionLog } from "../../../../data/distribution/distributionStorage";
import { buildAssignEvent, buildReassignEvent, deriveCurrentDistribution } from "../../../../data/distribution/distributionLog";
import { __clearAnswerEventsCacheForTests, loadEmployeeAnswers, upsertItemAnswer } from "../../../../data/answers/answerStorage";
import { adhocMonthFolder, namespacedXrayImageId } from "../../../../data/adhocImport/adhocImportModel";
import { AnswerRelinkSection } from "./AnswerRelinkSection";

const MONTH = "5-may-2026";
let root: DirectoryHandleLike;

vi.mock("../../../../data/workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: root, status: "ready" }),
}));

const row = (id: string) => ({ xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" }) as unknown as PreparedPopulationRow;

async function seed(): Promise<void> {
  await getPopulationMonthDir(root, MONTH, true);
  await saveSampleMaster(root, MONTH, {
    rngSeed: "s", totalRequested: 1, totalActual: 1, certScanRequested: 0, nonCertScanRequested: 0,
    certScanActual: 0, nonCertScanActual: 1, portAllocations: [], stageAllocations: [],
    drawnAt: new Date().toISOString(), drawnBy: "admin", rows: [row("A1")],
  } as SampleMasterData);
  await appendDistributionEvents(root, MONTH, [buildAssignEvent({ xrayImageId: "A1", assignedTo: "emp1", eventBy: "admin" })]);
  const saved = await upsertItemAnswer(root, MONTH, "emp1", {
    xrayImageId: "A1", templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
    lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: "2026-05-02T00:00:00.000Z", answeredBy: "emp1", status: "submitted",
  });
  if (!saved.ok) throw new Error(saved.error);
  await appendDistributionEvents(root, MONTH, [
    buildReassignEvent({ xrayImageId: "A1", assignedTo: "emp1", reassignedTo: "emp2", eventBy: "sup1" }),
  ]);
}

beforeEach(() => {
  root = createMemoryDirectory("root") as unknown as DirectoryHandleLike;
  __clearAnswerEventsCacheForTests();
  setReadOnlyMode(false);
  writeSession({ role: "admin", username: "admin", loginAt: new Date().toISOString() });
  writeUserManagementState(createEmptyUserManagementState(), false);
});

afterEach(() => {
  cleanup();
  clearSession();
});

describe("AnswerRelinkSection", () => {
  it("previews the stranded answer, then returns the case to its answerer after confirmation", async () => {
    await seed();
    render(<AnswerRelinkSection />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(DEFAULT_LABELS.answer_relink_title) }));
    await screen.findByRole("option", { name: MONTH });
    fireEvent.click(screen.getByRole("button", { name: DEFAULT_LABELS.decision_repair_scan_btn }));

    const apply = await screen.findByRole("button", { name: DEFAULT_LABELS.answer_relink_apply_btn.replace("{count}", "1") });
    expect(screen.getByText(DEFAULT_LABELS.answer_relink_action_return.replace("{to}", "emp1"))).toBeTruthy();
    fireEvent.click(apply);
    const dialogButtons = await screen.findAllByRole("button", { name: DEFAULT_LABELS.answer_relink_apply_btn.replace("{count}", "1") });
    fireEvent.click(dialogButtons[dialogButtons.length - 1]!);

    await screen.findByText(DEFAULT_LABELS.answer_relink_done.replace("{count}", "1"));
    const current = deriveCurrentDistribution(await loadDistributionLog(root, MONTH), [row("A1")]);
    expect(current.entries[0]!.assignedTo).toBe("emp1");
  });

  it("previews a case replaced after it was answered, then restores it and withdraws its replacement", async () => {
    await getPopulationMonthDir(root, MONTH, true);
    await saveSampleMaster(root, MONTH, {
      rngSeed: "s", totalRequested: 1, totalActual: 1, certScanRequested: 0, nonCertScanRequested: 0,
      certScanActual: 0, nonCertScanActual: 1, portAllocations: [], stageAllocations: [],
      drawnAt: new Date().toISOString(), drawnBy: "admin", rows: [row("X")],
    } as SampleMasterData);
    await appendDistributionEvents(root, MONTH, [buildAssignEvent({ xrayImageId: "X", assignedTo: "emp1", eventBy: "admin" })]);
    const saved = await upsertItemAnswer(root, MONTH, "emp1", {
      xrayImageId: "X", templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
      lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: "2026-05-02T00:00:00.000Z", answeredBy: "emp1", status: "submitted",
    });
    if (!saved.ok) throw new Error(saved.error);
    const dead = deriveCurrentDistribution(await loadDistributionLog(root, MONTH), [row("X")]).entries[0]!;
    const replaced = await executeReplacement({
      directoryHandle: root, monthFolderName: MONTH, deadEntry: dead, replacementRow: row("Y"), reason: "r", eventBy: "sup1",
    });
    if (!replaced.ok) throw new Error(replaced.error);

    render(<AnswerRelinkSection />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(DEFAULT_LABELS.answer_relink_title) }));
    await screen.findByRole("option", { name: MONTH });
    fireEvent.click(screen.getByRole("button", { name: DEFAULT_LABELS.decision_repair_scan_btn }));

    const apply = await screen.findByRole("button", { name: DEFAULT_LABELS.answer_relink_apply_btn.replace("{count}", "1") });
    expect(screen.getByText(DEFAULT_LABELS.answer_restore_action.replace("{replacement}", "Y"))).toBeTruthy();
    fireEvent.click(apply);
    const dialogButtons = await screen.findAllByRole("button", { name: DEFAULT_LABELS.answer_relink_apply_btn.replace("{count}", "1") });
    fireEvent.click(dialogButtons[dialogButtons.length - 1]!);

    await screen.findByText(DEFAULT_LABELS.answer_relink_done.replace("{count}", "1"));
    const sample = await loadSampleMaster(root, MONTH);
    const entries = deriveCurrentDistribution(await loadDistributionLog(root, MONTH), sample!.rows).entries;
    expect(entries.find((e) => e.xrayImageId === "X")).toMatchObject({ status: "pending", assignedTo: "emp1" });
    expect(liveSampleRows(sample).map((r) => r.xrayImageId)).toEqual(["X"]);
  });

  it("previews an answer stranded under the case's old exceptional id, then copies it under the current id", async () => {
    const importId = "adh-3f8a1b2c-1111-4222-8333-944455556666";
    const store = adhocMonthFolder(importId);
    const base = {
      rngSeed: "s", totalRequested: 1, totalActual: 1, certScanRequested: 0, nonCertScanRequested: 0,
      certScanActual: 0, nonCertScanActual: 1, portAllocations: [], stageAllocations: [],
      drawnAt: new Date().toISOString(), drawnBy: "admin",
    };
    await getPopulationMonthDir(root, MONTH, true);
    await saveSampleMaster(root, store, { ...base, rows: [] } as unknown as SampleMasterData);
    const saved = await upsertItemAnswer(root, store, "emp1", {
      xrayImageId: namespacedXrayImageId(importId, "X"), templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
      lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: "2026-05-02T00:00:00.000Z", answeredBy: "emp1", status: "submitted",
    });
    if (!saved.ok) throw new Error(saved.error);
    await saveSampleMaster(root, MONTH, { ...base, rows: [row("X")] } as SampleMasterData);
    await appendDistributionEvents(root, MONTH, [buildAssignEvent({ xrayImageId: "X", assignedTo: "emp1", eventBy: "admin" })]);

    render(<AnswerRelinkSection />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(DEFAULT_LABELS.answer_relink_title) }));
    await screen.findByRole("option", { name: MONTH });
    fireEvent.click(screen.getByRole("button", { name: DEFAULT_LABELS.decision_repair_scan_btn }));

    const apply = await screen.findByRole("button", { name: DEFAULT_LABELS.answer_relink_apply_btn.replace("{count}", "1") });
    expect(screen.getByText(DEFAULT_LABELS.answer_recover_action)).toBeTruthy();
    expect(screen.queryByText(/ADHOC-/)).toBeNull();
    fireEvent.click(apply);
    const dialogButtons = await screen.findAllByRole("button", { name: DEFAULT_LABELS.answer_relink_apply_btn.replace("{count}", "1") });
    fireEvent.click(dialogButtons[dialogButtons.length - 1]!);

    await screen.findByText(DEFAULT_LABELS.answer_relink_done.replace("{count}", "1"));
    expect((await loadEmployeeAnswers(root, MONTH, "emp1")).items.map((i) => [i.xrayImageId, i.status])).toEqual([["X", "submitted"]]);
  });
});
