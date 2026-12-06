/* @vitest-environment jsdom */
// The admin diagnosis for rows shown «مكتملة» with every answer column «—»:
// counts per cause only, and a confirmed restore of values a later save blanked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { createMemoryDirectory } from "../../../../data/storage/memoryDirectory";
import type { DirectoryHandleLike } from "../../../../data/storage/fileSystemAccess";
import { clearSession, writeSession } from "../../../../auth/authSession";
import { createEmptyUserManagementState, writeUserManagementState } from "../../../../auth/userManagement";
import { getPopulationMonthDir } from "../../../../data/workspace/workspacePaths";
import { DEFAULT_LABELS } from "../../../../data/labels/labelsStore";
import { setReadOnlyMode } from "../../../../data/storage/readOnlyMode";
import { saveSampleMaster } from "../../../../data/sampling/sampleStorage";
import type { SampleMasterData } from "../../../../data/sampling/sampleTypes";
import type { PreparedPopulationRow } from "../../../../data/population/populationTypes";
import { appendDistributionEvents } from "../../../../data/distribution/distributionStorage";
import { buildAssignEvent } from "../../../../data/distribution/distributionLog";
import { __clearAnswerEventsCacheForTests, loadEmployeeAnswers, upsertItemAnswer } from "../../../../data/answers/answerStorage";
import type { FieldAnswer } from "../../../../data/answers/answerTypes";
import type { TemplateSchema } from "../../../../data/templates/templateTypes";
import { saveTemplate } from "../../../../data/templates/templateStorage";
import { saveInspectionTemplateSelection } from "../../../../data/templates/templateSelectionStorage";
import { BlankAnswerSection } from "./BlankAnswerSection";

const MONTH = "5-may-2026";
let root: DirectoryHandleLike;

vi.mock("../../../../data/workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: root, status: "ready" }),
}));

const row = (id: string) => ({ xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" }) as unknown as PreparedPopulationRow;
const template = {
  templateId: "t1", templateName: "t1", version: 1,
  createdAt: "2026-05-01T00:00:00.000Z", createdBy: "admin", updatedAt: "2026-05-01T00:00:00.000Z", updatedBy: "admin",
  phases: [{ phaseId: "p1", title: "p", description: "", order: 1 }],
  fields: [{ fieldId: "f1", phaseId: "p1", label: "سؤال", type: "text", required: false, options: [], order: 1 }],
} as unknown as TemplateSchema;

async function save(values: FieldAnswer[], at: string): Promise<void> {
  const saved = await upsertItemAnswer(root, MONTH, "emp1", {
    xrayImageId: "A", templateId: "t1", templateVersion: 1, answers: values,
    lastSavedAt: at, submittedAt: "2026-05-02T00:00:00.000Z", answeredBy: "emp1", status: "submitted",
  });
  if (!saved.ok) throw new Error(saved.error);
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

describe("BlankAnswerSection", () => {
  it("counts the blank completed rows by cause, then restores the recoverable one after confirmation", async () => {
    await getPopulationMonthDir(root, MONTH, true);
    await saveTemplate(root, template);
    await saveInspectionTemplateSelection(root, { templateId: "t1", updatedAt: "2026-05-01T00:00:00.000Z", updatedBy: "admin" });
    await saveSampleMaster(root, MONTH, {
      rngSeed: "s", totalRequested: 1, totalActual: 1, certScanRequested: 0, nonCertScanRequested: 0,
      certScanActual: 0, nonCertScanActual: 1, portAllocations: [], stageAllocations: [],
      drawnAt: "2026-05-01T00:00:00.000Z", drawnBy: "admin", rows: [row("A")],
    } as SampleMasterData);
    await appendDistributionEvents(root, MONTH, [buildAssignEvent({ xrayImageId: "A", assignedTo: "emp1", eventBy: "admin" })]);
    await save([{ fieldId: "f1", value: "نعم" }], "2026-05-02T00:00:00.000Z");
    await save([], "2026-05-03T00:00:00.000Z");

    render(<BlankAnswerSection />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(DEFAULT_LABELS.blank_answer_title) }));
    await screen.findByRole("option", { name: MONTH });
    fireEvent.click(screen.getByRole("button", { name: DEFAULT_LABELS.decision_repair_scan_btn }));

    const causeRow = (await screen.findByText(DEFAULT_LABELS.blank_answer_cause_empty_values)).closest("tr")!;
    expect(within(causeRow).getAllByText("1")).toHaveLength(2);

    const label = DEFAULT_LABELS.blank_answer_restore_btn.replace("{count}", "1");
    fireEvent.click(screen.getByRole("button", { name: label }));
    const buttons = await screen.findAllByRole("button", { name: label });
    fireEvent.click(buttons[buttons.length - 1]!);

    await screen.findByText(DEFAULT_LABELS.blank_answer_done.replace("{count}", "1"));
    await screen.findByText(DEFAULT_LABELS.blank_answer_none);
    expect((await loadEmployeeAnswers(root, MONTH, "emp1")).items[0]!.answers).toEqual([{ fieldId: "f1", value: "نعم" }]);
  });
});
