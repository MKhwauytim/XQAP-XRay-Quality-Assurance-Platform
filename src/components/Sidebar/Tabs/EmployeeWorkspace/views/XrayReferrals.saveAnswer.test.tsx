/* @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DistributionEntry } from "../../../../../data/distribution/distributionTypes";
import type { TemplateSchema } from "../../../../../data/templates/templateTypes";
import { getLabels } from "../../../../../data/labels/labelsStore";

const m = vi.hoisted(() => ({
  upsertItemAnswer: vi.fn(),
  upsertItemAnswerOnBehalf: vi.fn(),
  getAnswerSubmitMode: vi.fn(),
  submitAnswerLocalFirst: vi.fn(),
  requestAnswerFlush: vi.fn(),
}));

vi.mock("../../../../../data/answers/answerStorage", async (orig) => ({
  ...(await orig<object>()),
  upsertItemAnswer: m.upsertItemAnswer,
  upsertItemAnswerOnBehalf: m.upsertItemAnswerOnBehalf,
}));
vi.mock("../../../../../data/answers/answerOutbox", () => ({
  getAnswerSubmitMode: m.getAnswerSubmitMode,
  submitAnswerLocalFirst: m.submitAnswerLocalFirst,
  requestAnswerFlush: m.requestAnswerFlush,
}));
vi.mock("../../../../../data/audit/actionLog", async (orig) => ({
  ...(await orig<object>()),
  recordAction: vi.fn(),
}));
vi.mock("../../../../../data/workspace/dataRefreshSignal", async (orig) => ({
  ...(await orig<object>()),
  notifyLocalDataChange: vi.fn(),
}));
vi.mock("../../../../../data/answers/answerDraftStore", async (orig) => ({
  ...(await orig<object>()),
  clearAnswerDraftAndLegacy: vi.fn(),
}));

import { createSaveAnswerHandler } from "./XrayReferrals";

function setup(assignedTo = "alice", pendingRequestIds: string[] = [], onDisk: (id: string, assignee: string) => Promise<boolean> = async () => false) {
  const setAnswers = vi.fn();
  const setStatusMsg = vi.fn();
  const handler = createSaveAnswerHandler({
    directoryHandle: {} as never,
    username: "alice",
    role: "employee",
    activeTpl: { templateId: "t1", version: 1 } as unknown as TemplateSchema,
    selMonth: "5-May-2026",
    canSubmitAnswers: true,
    canAnswerOnBehalf: true,
    setAnswers,
    setStatusMsg,
    ownBroadcastRef: { current: false },
    setDirtyEntryId: vi.fn(),
    recordLocalSubmission: vi.fn(),
    hasOwnPendingRequest: (id: string) => pendingRequestIds.includes(id),
    hasPendingRequestOnDisk: onDisk,
  });
  const entry = { xrayImageId: "img1", assignedTo } as unknown as DistributionEntry;
  return { handler, entry, setAnswers, setStatusMsg };
}

describe("createSaveAnswerHandler local-first", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.upsertItemAnswer.mockResolvedValue({ ok: true });
    m.upsertItemAnswerOnBehalf.mockResolvedValue({ ok: true });
  });

  it("(a) outbox self-save stores locally, skips the share write, requests a flush", async () => {
    m.getAnswerSubmitMode.mockReturnValue("outbox");
    m.submitAnswerLocalFirst.mockResolvedValue({ stored: true });
    const { handler, entry, setAnswers, setStatusMsg } = setup();
    const out = await handler(entry, []);
    expect(out).toEqual({ ok: true });
    expect(m.upsertItemAnswer).not.toHaveBeenCalled();
    expect(setAnswers).toHaveBeenCalledTimes(1);
    expect(setStatusMsg).toHaveBeenCalledWith({ type: "ok", text: getLabels().ew_answer_saved_locally });
    expect(m.requestAnswerFlush).toHaveBeenCalledTimes(1);
  });

  it("(b) storage unavailable falls back to the synchronous share write", async () => {
    m.getAnswerSubmitMode.mockReturnValue("outbox");
    m.submitAnswerLocalFirst.mockResolvedValue({ stored: false });
    const { handler, entry, setStatusMsg } = setup();
    const out = await handler(entry, []);
    expect(out).toEqual({ ok: true });
    expect(m.upsertItemAnswer).toHaveBeenCalledTimes(1);
    expect(m.requestAnswerFlush).not.toHaveBeenCalled();
    expect(setStatusMsg).toHaveBeenCalledWith({ type: "ok", text: "تم التقديم." });
  });

  it("(c) sync mode keeps the old behaviour", async () => {
    m.getAnswerSubmitMode.mockReturnValue("sync");
    const { handler, entry } = setup();
    const out = await handler(entry, []);
    expect(out).toEqual({ ok: true });
    expect(m.submitAnswerLocalFirst).not.toHaveBeenCalled();
    expect(m.upsertItemAnswer).toHaveBeenCalledTimes(1);
  });

  it("(d) answering on behalf never goes local-first", async () => {
    m.getAnswerSubmitMode.mockReturnValue("outbox");
    const { handler, entry } = setup("bob");
    const out = await handler(entry, []);
    expect(out).toEqual({ ok: true });
    expect(m.submitAnswerLocalFirst).not.toHaveBeenCalled();
    expect(m.upsertItemAnswerOnBehalf).toHaveBeenCalledTimes(1);
    expect(m.upsertItemAnswer).not.toHaveBeenCalled();
  });
});

describe("createSaveAnswerHandler with a pending transfer/replacement request", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.getAnswerSubmitMode.mockReturnValue("outbox");
    m.submitAnswerLocalFirst.mockResolvedValue({ stored: true });
    m.upsertItemAnswer.mockResolvedValue({ ok: true });
  });

  // Field report 2026-12-01: the employee filed a request, answered the case while it
  // waited, and the approval then moved or retired the case away from the answer.
  it("refuses a self-submission and writes nothing, locally or on the share", async () => {
    const { handler, entry, setAnswers, setStatusMsg } = setup("alice", ["img1"]);
    const out = await handler(entry, []);
    const text = getLabels().ew_answer_blocked_pending_request;
    expect(out).toEqual({ ok: false, message: text });
    expect(setStatusMsg).toHaveBeenCalledWith({ type: "error", text });
    expect(m.submitAnswerLocalFirst).not.toHaveBeenCalled();
    expect(m.upsertItemAnswer).not.toHaveBeenCalled();
    expect(setAnswers).not.toHaveBeenCalled();
  });

  // Field report 2026-12-08: the request was not in the list loaded with the page
  // (filed later on another PC, or filed in an exceptional case's own folder).
  it("refuses when only the fresh read of the share finds the request", async () => {
    const onDisk = vi.fn(async (id: string, assignee: string) => id === "img1" && assignee === "alice");
    const { handler, entry } = setup("alice", [], onDisk);
    expect(await handler(entry, [])).toEqual({ ok: false, message: getLabels().ew_answer_blocked_pending_request });
    expect(m.submitAnswerLocalFirst).not.toHaveBeenCalled();
  });

  it("refuses a supervisor answering on behalf while the assignee's request is pending", async () => {
    const { handler, entry } = setup("bob", [], async (_id, assignee) => assignee === "bob");
    expect(await handler(entry, [])).toEqual({ ok: false, message: getLabels().ew_answer_blocked_pending_request });
    expect(m.upsertItemAnswerOnBehalf).not.toHaveBeenCalled();
  });

  it("still saves a case with no pending request", async () => {
    const { handler, entry } = setup("alice", ["other"]);
    expect(await handler(entry, [])).toEqual({ ok: true });
    expect(m.submitAnswerLocalFirst).toHaveBeenCalledTimes(1);
  });
});

describe("createSaveAnswerHandler on a retired (replaced) case", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.getAnswerSubmitMode.mockReturnValue("outbox");
    m.submitAnswerLocalFirst.mockResolvedValue({ stored: true });
  });

  // An answer on a retired case is filed under a case nobody sees any more —
  // the same stranding the pending-request guard prevents.
  it("refuses the submission and writes nothing", async () => {
    const { handler, setStatusMsg } = setup();
    const replaced = { xrayImageId: "img1", assignedTo: "alice", status: "replaced" } as unknown as DistributionEntry;
    const text = getLabels().ew_answer_blocked_replaced;
    expect(await handler(replaced, [])).toEqual({ ok: false, message: text });
    expect(setStatusMsg).toHaveBeenCalledWith({ type: "error", text });
    expect(m.submitAnswerLocalFirst).not.toHaveBeenCalled();
    expect(m.upsertItemAnswer).not.toHaveBeenCalled();
  });
});
