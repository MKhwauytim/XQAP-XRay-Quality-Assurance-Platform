// Global read-only guard for the demo/viewer account.
//
// Exports (XLSX / HTML report downloads) are unaffected because they stream
// straight to a browser download. Mutation entry points should call
// assertWritableMode() (or the UI-level mutation capability helper) rather than
// reporting success for a write that was intentionally blocked.

import { isAppWriteBlocked, OutdatedAppError } from "./appVersionGate";
import { tagError } from "./errorCodes";

let readOnly = false;

export function setReadOnlyMode(enabled: boolean): void {
  readOnly = enabled;
}

export function isReadOnlyMode(): boolean {
  return readOnly;
}

export class ReadOnlyModeError extends Error {
  readonly code = "read_only" as const;

  constructor() {
    super("لا يمكن حفظ التغييرات في وضع العرض للقراءة فقط.");
    this.name = "ReadOnlyModeError";
    // XQ-IO-016 — carried on the instance so the code reaches whichever UI
    // surface reports it, without changing the message or the class.
    tagError(this, "XQ-IO-016");
  }
}

/**
 * Also refuses every write from a copy older than the workspace's minimum app
 * version (`appVersionGate.ts`). Kept separate from `readOnly`, which
 * WorkspaceProvider resets on every mount and so cannot carry the gate.
 */
export function assertWritableMode(): void {
  if (readOnly) throw new ReadOnlyModeError();
  if (isAppWriteBlocked()) throw new OutdatedAppError();
}
