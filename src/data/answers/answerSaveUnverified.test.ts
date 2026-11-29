// A save whose segment could not be read back after `close()` ("unverified")
// used to count as landed: the outbox record was dropped and the employee's
// row went green, while the share might never show the bytes to anyone else.
// It must stay queued until a later attempt confirms it, without duplicating
// the answer when it does.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearSimulatedFaults, createMemoryDirectory, setSimulatedFaults } from "../storage/memoryDirectory";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { __resetAppendOnlyEventLogMemosForTests } from "../storage/appendOnlyEventLog";
import { __clearWorkspaceDirCacheForTests, invalidateAnswerEventsLayout } from "../workspace/workspacePaths";
import * as answerLocalMirror from "./answerLocalMirror";
import { __clearAnswerEventsCacheForTests, loadEmployeeAnswers, upsertItemAnswer } from "./answerStorage";
import type { ItemAnswer } from "./answerTypes";

vi.mock("./answerLocalMirror", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./answerLocalMirror")>();
  return {
    ...actual,
    mirrorAnswerLocally: vi.fn(actual.mirrorAnswerLocally),
    markAnswerPendingLocally: vi.fn(actual.markAnswerPendingLocally),
  };
});
const pendingMock = vi.mocked(answerLocalMirror.markAnswerPendingLocally);
const MONTH = "5-may-2026";

const item: ItemAnswer = {
  xrayImageId: "IMG-1",
  answeredBy: "emp-1",
  answers: [{ fieldId: "f", value: "v" }],
  status: "submitted",
  submittedAt: "2026-05-02T00:00:00.000Z",
  templateId: "tpl-1",
  templateVersion: 1,
  lastSavedAt: "2026-05-02T00:00:00.000Z",
};
const identity = { eventId: "evt-unverified-1", eventAt: "2026-05-02T00:00:00.000Z" };

/** Resolve every retry sleep at once; the ladder's timing is not under test. */
async function withoutSleeps<T>(body: () => Promise<T>): Promise<T> {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = ((callback: () => void) => {
    void Promise.resolve().then(callback);
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    return await body();
  } finally {
    globalThis.setTimeout = original;
  }
}

function freshReader(): void {
  __clearWorkspaceDirCacheForTests();
  invalidateAnswerEventsLayout();
  __clearAnswerEventsCacheForTests();
  __resetAppendOnlyEventLogMemosForTests();
}

let root: DirectoryHandleLike;

beforeEach(() => {
  freshReader();
  pendingMock.mockClear();
  root = createMemoryDirectory("unverified");
});

describe("an unverified answer append is not a landed answer", () => {
  it("is queued as pending, then confirmed once by a later attempt", async () => {
    // Every by-name reopen of a segment fails: the append itself writes through
    // the handle it created, so only the read-back is blind.
    setSimulatedFaults(root, [
      { operation: "getFileHandle", nameSuffix: ".ndjson", create: false, errorName: "NotFoundError", times: Number.POSITIVE_INFINITY },
    ]);
    const first = await withoutSleeps(() => upsertItemAnswer(root, MONTH, "emp-1", item, identity));
    expect(first.ok).toBe(false);
    expect(pendingMock).toHaveBeenCalledTimes(1);

    clearSimulatedFaults(root);
    freshReader();
    const second = await withoutSleeps(() => upsertItemAnswer(root, MONTH, "emp-1", item, identity));
    expect(second.ok).toBe(true);

    freshReader();
    const file = await loadEmployeeAnswers(root, MONTH, "emp-1");
    expect(file.items.map((answer) => [answer.xrayImageId, answer.status])).toEqual([["IMG-1", "submitted"]]);
  });
});
