// A1: this tab's own submissions, protected against a background reload that
// started before the write and commits after it. Pure rule + one tiny hook, out
// of XrayReferrals.tsx for its `max-lines-per-function` budget.
import { useCallback, useMemo, useRef } from "react";

import type { ItemAnswer } from "../../../../../../data/answers/answerTypes";

/** `savedLocallyOnly`: the submit landed in this browser's outbox, not on the share. */
export type LocalSubmission = { generation: number; item: ItemAnswer; savedLocallyOnly?: boolean };

export function localSubmissionKey(item: Pick<ItemAnswer, "xrayImageId" | "answeredBy">): string {
  return `${item.xrayImageId}::${item.answeredBy}`;
}

/**
 * The loaded answers, with every local submission recorded at a generation
 * NEWER than the load's start put back over a loaded copy that is missing or
 * older. Returns `loaded` itself when nothing applies.
 */
export function mergeLocalSubmissions(
  loaded: ItemAnswer[],
  local: ReadonlyMap<string, LocalSubmission>,
  loadGeneration: number
): ItemAnswer[] {
  const newer = [...local.values()].filter((submission) => submission.generation > loadGeneration);
  if (newer.length === 0) return loaded;
  const byKey = new Map(loaded.map((answer) => [localSubmissionKey(answer), answer]));
  let changed = false;
  for (const { item } of newer) {
    const key = localSubmissionKey(item);
    const onDisk = byKey.get(key);
    if (!onDisk || onDisk.lastSavedAt < item.lastSavedAt) {
      byKey.set(key, item);
      changed = true;
    }
  }
  return changed ? [...byKey.values()] : loaded;
}

/**
 * Keys of local-only submissions recorded after the load began. `settle` puts
 * those answers back, so the load's own (older) pending list does not know
 * them: they must stay "not yet sent" or the row paints green while the answer
 * is still only in this browser.
 */
export function localOnlyKeysNewerThan(local: ReadonlyMap<string, LocalSubmission>, loadGeneration: number): Set<string> {
  const keys = new Set<string>();
  for (const [key, submission] of local) {
    if (submission.generation > loadGeneration && submission.savedLocallyOnly) keys.add(key);
  }
  return keys;
}

/** Forget submissions a load that started after them has already seen on disk. */
export function pruneLocalSubmissions(local: Map<string, LocalSubmission>, loadGeneration: number): void {
  for (const [key, submission] of local) {
    if (submission.generation <= loadGeneration) local.delete(key);
  }
}

export type LocalSubmissionGuard = {
  /** Called by the submit handler after a successful write (to the share or the outbox). */
  record: (item: ItemAnswer, savedLocallyOnly: boolean) => void;
  /** Called at the start of a load; pass the result to `settle`. */
  beginLoad: () => number;
  /**
   * Called with the loaded answers right before they are committed. Returns them
   * with newer local submissions restored, plus the keys among those that are
   * still local-only (see `localOnlyKeysNewerThan`).
   */
  settle: (loaded: ItemAnswer[], loadGeneration: number) => { answers: ItemAnswer[]; localOnlyKeys: Set<string> };
};

export function useLocalSubmissionGuard(): LocalSubmissionGuard {
  const generationRef = useRef(0);
  const submissionsRef = useRef(new Map<string, LocalSubmission>());
  const record = useCallback((item: ItemAnswer, savedLocallyOnly: boolean): void => {
    generationRef.current += 1;
    submissionsRef.current.set(localSubmissionKey(item), { generation: generationRef.current, item, savedLocallyOnly });
  }, []);
  const beginLoad = useCallback((): number => generationRef.current, []);
  const settle = useCallback((loaded: ItemAnswer[], loadGeneration: number) => {
    const answers = mergeLocalSubmissions(loaded, submissionsRef.current, loadGeneration);
    const localOnlyKeys = localOnlyKeysNewerThan(submissionsRef.current, loadGeneration);
    pruneLocalSubmissions(submissionsRef.current, loadGeneration);
    return { answers, localOnlyKeys };
  }, []);
  return useMemo(() => ({ record, beginLoad, settle }), [record, beginLoad, settle]);
}
