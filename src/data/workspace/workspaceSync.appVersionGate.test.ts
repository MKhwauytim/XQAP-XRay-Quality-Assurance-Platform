import { afterEach, describe, expect, it } from "vitest";

import {
  isAppOutdated,
  isAppWriteBlocked,
  RUNNING_APP_VERSION,
  setAppVersionGate,
} from "../storage/appVersionGate";
import { createMemoryDirectory } from "../storage/memoryDirectory";
import { safeWriteJson } from "../storage/safeWrite";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { WORKSPACE_SETTINGS_FILE } from "./syncSettings";
import { getSystemRoot } from "./workspacePaths";
import { __resetWorkspaceSyncStateForTests, refreshSyncIntervalFromDisk } from "./workspaceSync";

const aboveRunning = `${Number(RUNNING_APP_VERSION.split(".")[0]) + 1}.0.0`;

async function workspaceWithMinimum(minAppVersion: string | undefined): Promise<DirectoryHandleLike> {
  const root = createMemoryDirectory("gate-root") as unknown as DirectoryHandleLike;
  const dir = await getSystemRoot(root, true);
  await safeWriteJson(dir, WORKSPACE_SETTINGS_FILE, { revision: 1, minAppVersion });
  return root;
}

function unreadableSystemDir(): DirectoryHandleLike {
  const failing = async (): Promise<never> => {
    const error = new Error("share went away");
    error.name = "NotReadableError";
    throw error;
  };
  return { name: "5-system", getFileHandle: failing, getDirectoryHandle: failing } as unknown as DirectoryHandleLike;
}

afterEach(() => {
  setAppVersionGate({ minVersion: null, exempt: false });
  __resetWorkspaceSyncStateForTests();
});

describe("refreshSyncIntervalFromDisk — minimum app version gate", () => {
  it("blocks writes when the workspace minimum is above this copy", async () => {
    await refreshSyncIntervalFromDisk(await workspaceWithMinimum(aboveRunning));
    expect(isAppOutdated()).toBe(true);
    expect(isAppWriteBlocked()).toBe(true);
  });

  it("does not block an admin/demo session, which still sees itself as outdated", async () => {
    setAppVersionGate({ exempt: true });
    await refreshSyncIntervalFromDisk(await workspaceWithMinimum(aboveRunning));
    expect(isAppOutdated()).toBe(true);
    expect(isAppWriteBlocked()).toBe(false);
  });

  it("is open when the minimum equals this copy", async () => {
    await refreshSyncIntervalFromDisk(await workspaceWithMinimum(RUNNING_APP_VERSION));
    expect(isAppOutdated()).toBe(false);
  });

  it("unblocks once a good read shows the minimum was cleared", async () => {
    const root = await workspaceWithMinimum(undefined);
    setAppVersionGate({ minVersion: aboveRunning });
    await refreshSyncIntervalFromDisk(root);
    expect(isAppOutdated()).toBe(false);
  });

  it("keeps a block in place when the settings file is unreadable", async () => {
    const root = await workspaceWithMinimum(undefined);
    setAppVersionGate({ minVersion: aboveRunning });
    await refreshSyncIntervalFromDisk(root, unreadableSystemDir());
    expect(isAppWriteBlocked()).toBe(true);
  });

  it("does not start blocking on an unreadable read either", async () => {
    const root = await workspaceWithMinimum(aboveRunning);
    await refreshSyncIntervalFromDisk(root, unreadableSystemDir());
    expect(isAppWriteBlocked()).toBe(false);
  });
});
