/**
 * Workspace-wide settings: the automatic sync cadence and the minimum app
 * version allowed to write (see `../storage/appVersionGate.ts`).
 *
 * WHY A WORKSPACE FILE AND NOT localStorage (owner decision, 2026-08-13): the
 * admin sets the cadence once and every employee on every machine that opens
 * the same folder inherits it. A browser-scoped setting would have to be
 * re-applied per machine and per profile, which is exactly what the owner
 * asked not to happen.
 *
 * WHY ITS OWN FILE: there is no general-purpose workspace settings file to
 * extend. The candidates were all wrong for a value every client reads on
 * every tick — `5-system/backups/auto-backup-settings.json` is backup-policy
 * state living inside the backups folder, `5-system/user-presets/` is
 * per-user, and `3-user-data/users.permissions.json` is the identity and
 * permission matrix (rewritten wholesale by `syncUserManagementToDisk`, so
 * folding an unrelated scalar into it would put the sync cadence at the mercy
 * of every permission save). This is a small, focused file directly under the
 * system root, following the precedent of `restore.inprogress.json` — a bare
 * file under `5-system/` because it describes the workspace as a whole rather
 * than any one feature's folder. The name is deliberately generic
 * (`workspace-settings.json`) so a future workspace-wide scalar can join it
 * instead of spawning another file.
 *
 * BOUNDS (clamped on BOTH write and read-back — the file is plain JSON on a
 * shared folder and anyone can edit it by hand, so a read is never trusted):
 *
 *   - floor 15s. Every automatic run does a permission re-sync plus a probe of
 *     five things (distribution stamp, notifications revision, two directory
 *     listings, the month manifest). On a shared network folder with a real
 *     population that is not free, and every client in the department pays it
 *     independently. Below ~15s the probes start overlapping their own cost
 *     and the File System Access API is being hammered for no perceptible
 *     freshness gain over the 45s default.
 *   - ceiling 30min. Beyond half an hour the automatic path stops being a sync
 *     mechanism in any useful sense: a revoked permission or a supervisor's
 *     decision could sit unseen for most of a working session, and the manual
 *     refresh button becomes the only real path. 30min is the largest value
 *     that still guarantees a couple of automatic runs per shift.
 *
 * Anything outside those bounds — non-integer, NaN, negative, absent, a string,
 * a hand-edited 1 — is clamped (or replaced by the 45s default when it is not a
 * finite number at all) rather than rejected: a malformed settings file must
 * never stop the app from syncing.
 */
import { getLabels } from "../labels/labelsStore";
import {
  compareVersions,
  isValidAppVersion,
  RUNNING_APP_VERSION,
} from "../storage/appVersionGate";
import { casLoop } from "../storage/casLoop";
import { logError } from "../storage/errorLogger";
import { isEnvelope, unwrap } from "../storage/jsonEnvelope";
import { safeReadJson, safeWriteJson } from "../storage/safeWrite";
import { isNotFoundError } from "../storage/transientFileErrors";
import { withResourceLock } from "../storage/webLocks";
import { withWorkspaceWriteAccess } from "../storage/workspaceWriteAccess";
import { getSystemRoot } from "./workspacePaths";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";

export const WORKSPACE_SETTINGS_FILE = "workspace-settings.json";

/** The cadence used when nothing is stored, nothing is readable, or no
 *  workspace is mounted. Unchanged from the hard-coded value it replaces. */
export const DEFAULT_SYNC_INTERVAL_MS = 45_000;
export const MIN_SYNC_INTERVAL_MS = 15_000;
export const MAX_SYNC_INTERVAL_MS = 30 * 60_000;

export type WorkspaceSettingsFile = {
  revision?: number;
  _writeToken?: string;
  updatedAt?: string;
  updatedBy?: string;
  /** Milliseconds between automatic sync runs. */
  syncIntervalMs?: number;
  /**
   * Oldest app version allowed to WRITE to this workspace (`appVersionGate.ts`).
   * Additive and optional, so no migration: an older client's save spreads
   * `...existing` and keeps it.
   */
  minAppVersion?: string;
};

export type SyncSettingsWriteResult = { ok: true } | { ok: false; error: string };

/**
 * Coerce any value at all into a usable interval. Non-finite, non-numeric and
 * absent values fall back to the default; everything else is rounded to a whole
 * millisecond and clamped into [MIN, MAX].
 */
export function clampSyncIntervalMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_SYNC_INTERVAL_MS;
  }
  const rounded = Math.round(value);
  if (rounded < MIN_SYNC_INTERVAL_MS) return MIN_SYNC_INTERVAL_MS;
  if (rounded > MAX_SYNC_INTERVAL_MS) return MAX_SYNC_INTERVAL_MS;
  return rounded;
}

/** True when the value is inside the bounds without needing to be clamped —
 *  used by the Settings editor to reject a bad entry instead of silently
 *  changing what the admin typed. */
export function isSyncIntervalInRange(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= MIN_SYNC_INTERVAL_MS &&
    value <= MAX_SYNC_INTERVAL_MS
  );
}

async function readSettingsFile(
  directoryHandle: DirectoryHandleLike
): Promise<WorkspaceSettingsFile> {
  try {
    const dir = await getSystemRoot(directoryHandle, false);
    const result = await safeReadJson<WorkspaceSettingsFile>(dir, WORKSPACE_SETTINGS_FILE);
    if (result.ok && result.value && typeof result.value === "object") {
      return result.value;
    }
  } catch {
    // A missing 5-system folder or a missing settings file is the normal state
    // of a fresh workspace, not an error worth logging or surfacing.
  }
  return {};
}

export type ReadSyncIntervalOptions = {
  /**
   * A `5-system/` handle the caller has ALREADY resolved. The sync tick opens
   * that directory anyway (for the notifications probe), and on a UNC/SMB share
   * every `getDirectoryHandle` is a network round trip — so re-resolving it here
   * would charge every client one extra round trip per tick, forever, to read a
   * scalar that changes maybe twice a year. Omit it and the directory is
   * resolved normally.
   */
  systemDir?: DirectoryHandleLike | null;
};

/**
 * Outcome of one settings read. `absent` (no file, no `5-system/`) and
 * `unreadable` (the file is there but could not be read or parsed) are kept
 * apart because the minimum-version gate must treat them differently from a
 * successful read: a share hiccup may never lock a client out or let one in.
 */
export type WorkspaceSettingsRead =
  | { status: "ok"; file: WorkspaceSettingsFile }
  | { status: "absent" }
  | { status: "unreadable" };

const ABSENT: WorkspaceSettingsRead = { status: "absent" };
const UNREADABLE: WorkspaceSettingsRead = { status: "unreadable" };

function absentOrUnreadable(error: unknown): WorkspaceSettingsRead {
  return isNotFoundError(error) ? ABSENT : UNREADABLE;
}

function parseSettingsText(text: string): WorkspaceSettingsFile | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const value = isEnvelope(parsed)
      ? unwrap<WorkspaceSettingsFile>(parsed)
      : (parsed as WorkspaceSettingsFile);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** The full `safeReadJson` recovery path — the one case a `.bak` can rescue. */
async function recoverSettingsFile(dir: DirectoryHandleLike): Promise<WorkspaceSettingsRead> {
  try {
    const result = await safeReadJson<WorkspaceSettingsFile>(dir, WORKSPACE_SETTINGS_FILE);
    if (result.ok && result.value && typeof result.value === "object") {
      return { status: "ok", file: result.value };
    }
  } catch {
    // Falls through: present but unrecoverable.
  }
  return UNREADABLE;
}

/**
 * Single-open read of the settings file (perf, ~2026-08-13).
 *
 * `safeReadJson` probes `{file}`, `{file}.bak` and `{file}.tmp` on a miss — three
 * opens. An ABSENT settings file is the normal, permanent state of every
 * workspace whose admin has never changed the cadence, so on the per-tick path
 * that miss ladder was pure recurring cost for an answer ("use the default")
 * that the first `NotFoundError` already gave. This opens the live file once and
 * only falls back to the full `safeReadJson` recovery path when the live file
 * EXISTS but does not parse — i.e. exactly when a `.bak` could still help.
 * Never throws.
 */
export async function readWorkspaceSettings(
  directoryHandle: DirectoryHandleLike | null,
  options?: ReadSyncIntervalOptions
): Promise<WorkspaceSettingsRead> {
  if (!directoryHandle) return ABSENT;
  let dir: DirectoryHandleLike;
  try {
    dir = options?.systemDir ?? (await getSystemRoot(directoryHandle, false));
  } catch (error) {
    return absentOrUnreadable(error);
  }
  let text: string;
  try {
    const handle = await dir.getFileHandle(WORKSPACE_SETTINGS_FILE, { create: false });
    text = await (await handle.getFile()).text();
  } catch (error) {
    return absentOrUnreadable(error);
  }
  const file = parseSettingsText(text);
  return file ? { status: "ok", file } : recoverSettingsFile(dir);
}

/** The cadence a settings read implies: anything but a good read is the default. */
export function syncIntervalFromSettings(read: WorkspaceSettingsRead): number {
  // Clamp on READ-BACK too: the stored value may have been hand-edited on
  // disk, or written by an older/newer build with different bounds.
  return read.status === "ok"
    ? clampSyncIntervalMs(read.file.syncIntervalMs)
    : DEFAULT_SYNC_INTERVAL_MS;
}

/** The stored minimum app version, or null when none is set or it is unparsable. */
export function minAppVersionFromSettings(file: WorkspaceSettingsFile): string | null {
  const value = file.minAppVersion;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return isValidAppVersion(trimmed) ? trimmed : null;
}

/**
 * The workspace's effective sync interval. Never throws and never reports an
 * error for an absent file: any failure at all yields the 45s default, because
 * a settings read must not be able to block boot or stop the sync timer.
 */
export async function readSyncIntervalMs(
  directoryHandle: DirectoryHandleLike | null,
  options?: ReadSyncIntervalOptions
): Promise<number> {
  return syncIntervalFromSettings(await readWorkspaceSettings(directoryHandle, options));
}

type SettingsUpdate = {
  username: string;
  /** Applied to the freshly re-read file on every casLoop attempt. */
  apply: (existing: WorkspaceSettingsFile) => WorkspaceSettingsFile;
  logContext: string;
  conflictError: string;
};

/**
 * Read-modify-write of the settings file. Routed through `casLoop` (unlike
 * `saveAutoBackupSettings`, which documents an exemption for its single-scalar
 * overwrite) because this file holds several workspace-wide settings: a blind
 * whole-object overwrite would drop a concurrent admin's change to another
 * field. `apply` always starts from `...existing`, so fields this build does
 * not know about survive too.
 */
async function updateSettingsFile(
  directoryHandle: DirectoryHandleLike,
  update: SettingsUpdate
): Promise<SyncSettingsWriteResult> {
  try {
    return await withWorkspaceWriteAccess(directoryHandle, async () => {
      // `:rmw` suffix keeps this read-modify-write lock distinct from
      // safeWriteJson's own `${dir.name}/${fileName}` lock — withResourceLock
      // is not reentrant, so a colliding key self-deadlocks.
      const result = await withResourceLock(
        `system/${WORKSPACE_SETTINGS_FILE}:rmw`,
        () =>
          casLoop<{ ok: true }>(
            async (writeToken) => {
              const dir = await getSystemRoot(directoryHandle, true);
              const existing = await readSettingsFile(directoryHandle);
              const nextRevision = (existing.revision ?? 0) + 1;
              const updated: WorkspaceSettingsFile = {
                ...update.apply(existing),
                revision: nextRevision,
                _writeToken: writeToken,
                updatedAt: new Date().toISOString(),
                updatedBy: update.username,
              };
              await safeWriteJson(dir, WORKSPACE_SETTINGS_FILE, updated);
              const verify = await readSettingsFile(directoryHandle);
              if (verify.revision === nextRevision && verify._writeToken === writeToken) {
                return { done: true, result: { ok: true as const } };
              }
              return { done: false };
            },
            {
              context: "workspace:syncSettings",
              maxRetries: 6,
              baseDelayMs: 50,
              conflictError: update.conflictError,
            }
          )
      );
      if ("ok" in result && result.ok === false) {
        return { ok: false, error: result.error };
      }
      return { ok: true };
    });
  } catch (error) {
    logError(update.logContext, error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "خطأ غير معروف.",
    };
  }
}

/** Persist a new cadence. */
export async function saveSyncIntervalMs(
  directoryHandle: DirectoryHandleLike,
  intervalMs: number,
  username: string
): Promise<SyncSettingsWriteResult> {
  // Clamp on WRITE as well as on read — an out-of-range value must never reach
  // disk, whatever the caller believed it was sending.
  const clamped = clampSyncIntervalMs(intervalMs);
  return updateSettingsFile(directoryHandle, {
    username,
    apply: (existing) => ({ ...existing, syncIntervalMs: clamped }),
    logContext: "syncSettings:write",
    conflictError: "تعارض في الكتابة: تعذّر حفظ فترة المزامنة بعد عدة محاولات.",
  });
}

function withoutMinAppVersion(file: WorkspaceSettingsFile): WorkspaceSettingsFile {
  const copy = { ...file };
  delete copy.minAppVersion;
  return copy;
}

/**
 * Set (or, with `null`, clear) the workspace's minimum app version. A value
 * above the version this copy is running is refused: it would lock out every
 * client, including the copy the admin is using to set it.
 */
export async function saveMinAppVersion(
  directoryHandle: DirectoryHandleLike,
  version: string | null,
  username: string
): Promise<SyncSettingsWriteResult> {
  const labels = getLabels();
  const trimmed = version?.trim() ?? null;
  if (trimmed !== null) {
    const comparison = compareVersions(trimmed, RUNNING_APP_VERSION);
    if (comparison === null) return { ok: false, error: labels.settings_min_version_invalid };
    if (comparison > 0) return { ok: false, error: labels.settings_min_version_too_high };
  }
  return updateSettingsFile(directoryHandle, {
    username,
    apply: (existing) =>
      trimmed === null
        ? withoutMinAppVersion(existing)
        : { ...existing, minAppVersion: trimmed },
    logContext: "syncSettings:writeMinAppVersion",
    conflictError: labels.settings_min_version_conflict,
  });
}
