/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { MinAppVersionSection } from "./MinAppVersionSection";
import * as authSession from "../../../../auth/authSession";
import * as actionLog from "../../../../data/audit/actionLog";
import { DEFAULT_LABELS } from "../../../../data/labels/labelsStore";
import {
  getAppVersionGateState,
  RUNNING_APP_VERSION,
  setAppVersionGate,
} from "../../../../data/storage/appVersionGate";
import { createMemoryDirectory } from "../../../../data/storage/memoryDirectory";
import { readWorkspaceSettings } from "../../../../data/workspace/syncSettings";
import { __resetWorkspaceSyncStateForTests } from "../../../../data/workspace/workspaceSync";
import type { AuthSession } from "../../../../auth/authTypes";
import type { DirectoryHandleLike } from "../../../../data/storage/fileSystemAccess";

const mocks = vi.hoisted(() => ({
  directoryHandle: null as unknown,
  canMutate: true,
}));

vi.mock("../../../../data/workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: mocks.directoryHandle, status: "ready" }),
}));

vi.mock("../../../../auth/usePermissions", () => ({
  usePermissions: () => ({
    canMutate: (featureId: string) =>
      featureId === "settings.minAppVersion" ? mocks.canMutate : false,
  }),
}));

const L = DEFAULT_LABELS;

function session(overrides: Partial<AuthSession> = {}): AuthSession {
  return { role: "admin", username: "admin", loginAt: new Date().toISOString(), ...overrides };
}

function newWorkspace(): DirectoryHandleLike {
  const root = createMemoryDirectory("min-version-ws") as unknown as DirectoryHandleLike;
  mocks.directoryHandle = root;
  return root;
}

function confirmDialog(): void {
  const dialog = screen.getByRole("dialog");
  const buttons = dialog.querySelectorAll("button");
  fireEvent.click(buttons[buttons.length - 1]);
}

let recordSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.restoreAllMocks();
  __resetWorkspaceSyncStateForTests();
  setAppVersionGate({ minVersion: null, exempt: false });
  mocks.directoryHandle = null;
  mocks.canMutate = true;
  vi.spyOn(authSession, "readRealSession").mockReturnValue(session());
  recordSpy = vi.spyOn(actionLog, "recordAction").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  setAppVersionGate({ minVersion: null, exempt: false });
});

describe("MinAppVersionSection", () => {
  it("renders nothing for a non-admin or a demo session", () => {
    vi.spyOn(authSession, "readRealSession").mockReturnValue(session({ role: "manager" }));
    const { container, rerender } = render(<MinAppVersionSection />);
    expect(container).toBeEmptyDOMElement();

    vi.spyOn(authSession, "readRealSession").mockReturnValue(session({ mode: "demo" }));
    rerender(<MinAppVersionSection />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the running version, no minimum, exactly two buttons and no text input", () => {
    newWorkspace();
    render(<MinAppVersionSection />);
    expect(screen.getByText(L.settings_min_version_running.replace("{version}", RUNNING_APP_VERSION)))
      .toBeInTheDocument();
    expect(screen.getByText(L.settings_min_version_current.replace("{version}", L.settings_min_version_none)))
      .toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("adopts the running version after confirmation, applies it and records the action", async () => {
    const root = newWorkspace();
    render(<MinAppVersionSection />);

    fireEvent.click(screen.getByRole("button", { name: L.settings_min_version_set }));
    confirmDialog();

    await screen.findByText(L.settings_min_version_saved);
    const read = await readWorkspaceSettings(root);
    expect(read.status === "ok" && read.file.minAppVersion).toBe(RUNNING_APP_VERSION);
    expect(getAppVersionGateState().minVersion).toBe(RUNNING_APP_VERSION);
    expect(recordSpy).toHaveBeenCalledWith(
      root,
      "admin",
      "admin",
      "min-app-version-changed",
      { details: { previousVersion: null, nextVersion: RUNNING_APP_VERSION } }
    );
  });

  it("writes nothing when the confirmation is cancelled", async () => {
    const root = newWorkspace();
    render(<MinAppVersionSection />);
    fireEvent.click(screen.getByRole("button", { name: L.settings_min_version_set }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog.querySelectorAll("button")[0]);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(readWorkspaceSettings(root)).resolves.toEqual({ status: "absent" });
    expect(recordSpy).not.toHaveBeenCalled();
  });

  it("clears an existing minimum", async () => {
    const root = newWorkspace();
    render(<MinAppVersionSection />);
    fireEvent.click(screen.getByRole("button", { name: L.settings_min_version_set }));
    confirmDialog();
    await screen.findByText(L.settings_min_version_saved);

    fireEvent.click(screen.getByRole("button", { name: L.settings_min_version_clear }));
    confirmDialog();

    await screen.findByText(L.settings_min_version_cleared);
    const read = await readWorkspaceSettings(root);
    expect(read.status === "ok" && "minAppVersion" in read.file).toBe(false);
    expect(getAppVersionGateState().minVersion).toBeNull();
  });

  it("disables both buttons without the mutation capability", () => {
    newWorkspace();
    mocks.canMutate = false;
    render(<MinAppVersionSection />);
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
  });
});
