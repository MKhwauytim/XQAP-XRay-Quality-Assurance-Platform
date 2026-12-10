/* @vitest-environment jsdom */
// On an admin's sign-in, a hold nobody reviewed for copies elsewhere shows the
// preview; nothing is written until the admin approves, «لاحقاً» writes
// nothing, and a hold with no copies is just marked reviewed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const scan = vi.fn();
const reviewed = vi.fn();
vi.mock("../../data/priorityLock/priorityDuplicateActions", () => ({ scanPriorityDuplicates: (...a: unknown[]) => scan(...a) }));
vi.mock("../../data/priorityLock/priorityLockActions", () => ({ setPriorityReviewed: (...a: unknown[]) => reviewed(...a) }));

import { readUserManagementState, writeUserManagementState, type ManagedLoginUser } from "../../auth/userManagement";
import type { UserPriority } from "../../auth/authTypes";
import type { DirectoryHandleLike } from "../../data/storage/fileSystemAccess";
import { PriorityDuplicatesPrompt } from "./PriorityDuplicatesPrompt";

const PRIORITY: UserPriority = { importId: "adh-1-iso", fileName: "iso.xlsx", setBy: "admin", setAt: "2026-12-10T09:00:00Z", cases: ["adh-1-iso::X1"] };
const SCAN = {
  plan: {},
  folderLabels: { "5-May-2026": "مايو 2026" },
  summary: {
    cases: 2,
    folders: [{ folder: "5-May-2026", copies: 2, finished: 1, unfinished: 1 }],
    copied: 1,
    pulledFrom: [{ username: "sara", count: 1 }],
    skipped: [],
  },
};
const root = {} as DirectoryHandleLike;
let saved: ReturnType<typeof readUserManagementState>;

function hold(priority: UserPriority | undefined) {
  const users = [
    { username: "emp", displayName: "موظف", role: "employee", priority },
    { username: "sara", displayName: "سارة", role: "employee" },
  ] as unknown as ManagedLoginUser[];
  writeUserManagementState({ ...saved, users });
}

describe("PriorityDuplicatesPrompt", () => {
  beforeEach(() => {
    saved = readUserManagementState();
    scan.mockReset().mockResolvedValue(SCAN);
    reviewed.mockReset().mockResolvedValue({ count: 1, result: { links: [], copied: 1, pulled: 1, skipped: 0 } });
  });
  afterEach(() => {
    cleanup();
    writeUserManagementState(saved);
  });

  it("shows where the cases are and what will happen, and settles only on approval", async () => {
    hold(PRIORITY);
    render(<PriorityDuplicatesPrompt directoryHandle={root} actor="admin" />);
    expect(await screen.findByText(/مايو 2026: 2 حالة — مُجاب عليها 1، غير مُجاب عليها 1/)).toBeTruthy();
    expect(screen.getByText(/سحب 1 حالة من سارة/)).toBeTruthy();
    expect(screen.getByText(/عكس النتيجة على 1 حالة/)).toBeTruthy();
    expect(reviewed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "تنفيذ" }));
    await waitFor(() =>
      expect(reviewed).toHaveBeenCalledWith(root, ["emp"], PRIORITY, "admin", true, expect.objectContaining({ scan: SCAN }))
    );
    // The admin is told what happened, instead of the dialog just vanishing.
    expect(await screen.findByText(/عُكست نتيجة 1 حالة مُجابة سابقاً، وسُحبت 1 حالة/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "إغلاق" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("writes nothing when the admin says later", async () => {
    hold(PRIORITY);
    render(<PriorityDuplicatesPrompt directoryHandle={root} actor="admin" />);
    fireEvent.click(await screen.findByRole("button", { name: "لاحقاً" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(reviewed).not.toHaveBeenCalled();
  });

  it("marks a hold with no copies reviewed without asking", async () => {
    scan.mockResolvedValue({ ...SCAN, summary: { ...SCAN.summary, cases: 0 } });
    hold(PRIORITY);
    render(<PriorityDuplicatesPrompt directoryHandle={root} actor="admin" />);
    await waitFor(() => expect(reviewed).toHaveBeenCalledWith(root, ["emp"], PRIORITY, "admin", false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does nothing for a reviewed hold", async () => {
    hold({ ...PRIORITY, duplicatesCheckedAt: "2026-12-10T10:00:00Z" });
    render(<PriorityDuplicatesPrompt directoryHandle={root} actor="admin" />);
    await new Promise((r) => setTimeout(r, 20));
    expect(scan).not.toHaveBeenCalled();
  });
});
