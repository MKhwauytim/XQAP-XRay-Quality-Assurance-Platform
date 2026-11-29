/**
 * Minimum app version gate (owner decision, 2026-11-29).
 *
 * The app is one HTML file on a Windows share. A stale copy (cached, or saved
 * locally) kept writing answers in an on-disk format current clients never
 * read, so an employee's work was invisible to everyone else. The admin can
 * now stamp a minimum version into `5-system/workspace-settings.json`; a copy
 * older than that may still READ the workspace but must not write to it.
 *
 * `exempt` is the admin / demo session: they see the banner but keep writing,
 * so the admin can never lock themselves out of lowering or clearing the
 * minimum. The minimum itself arrives from the settings read the sync path
 * already does (`workspaceSync.refreshSyncIntervalFromDisk`).
 *
 * `__APP_VERSION__` is read here and nowhere else in the gate's code path.
 */
import { errorCodeMessage, tagError } from "./errorCodes";

export const RUNNING_APP_VERSION: string = __APP_VERSION__;

export type AppVersionGateState = {
  readonly runningVersion: string;
  readonly minVersion: string | null;
  readonly exempt: boolean;
  /** Running version is below a parsable minimum. */
  readonly outdated: boolean;
};

const VERSION_PATTERN = /^v?(\d+(?:\.\d+)*)$/;

function parseVersion(value: string): number[] | null {
  const match = VERSION_PATTERN.exec(value.trim());
  return match ? match[1].split(".").map(Number) : null;
}

/**
 * Dotted-numeric comparison: -1, 0 or 1, with missing segments read as 0
 * (`161.2` equals `161.2.0`). `null` when either side is unparsable — callers
 * treat that as "no minimum" so a hand-edited file can never lock anyone out.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

/** True when `version` is a version the gate can compare. */
export function isValidAppVersion(version: string): boolean {
  return parseVersion(version) !== null;
}

function buildState(minVersion: string | null, exempt: boolean): AppVersionGateState {
  const outdated =
    minVersion !== null && compareVersions(RUNNING_APP_VERSION, minVersion) === -1;
  return { runningVersion: RUNNING_APP_VERSION, minVersion, exempt, outdated };
}

let state: AppVersionGateState = buildState(null, false);
const listeners = new Set<() => void>();

/** Update the gate. Omitted fields keep their current value. */
export function setAppVersionGate(
  next: { minVersion?: string | null; exempt?: boolean }
): void {
  const minVersion = next.minVersion === undefined ? state.minVersion : next.minVersion;
  const exempt = next.exempt ?? state.exempt;
  if (minVersion === state.minVersion && exempt === state.exempt) return;
  state = buildState(minVersion, exempt);
  for (const listener of [...listeners]) listener();
}

/** Stable snapshot (replaced only on change) — safe for useSyncExternalStore. */
export function getAppVersionGateState(): AppVersionGateState {
  return state;
}

export function subscribeToAppVersionGate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The running copy is older than the workspace's minimum (exempt or not). */
export function isAppOutdated(): boolean {
  return state.outdated;
}

/** Workspace writes must be refused: outdated and not an exempt session. */
export function isAppWriteBlocked(): boolean {
  return state.outdated && !state.exempt;
}

export class OutdatedAppError extends Error {
  readonly code = "app_outdated" as const;

  constructor() {
    super(errorCodeMessage("XQ-IO-040"));
    this.name = "OutdatedAppError";
    tagError(this, "XQ-IO-040");
  }
}
