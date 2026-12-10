/**
 * The same x-ray in a held file and somewhere else (owner, 2026-12-10): an
 * isolated exceptional import is never matched against months or other
 * imports, so a held case can also sit with another employee, or already carry
 * a finished answer. Without this, two people inspect one image. Matched on the
 * original x-ray image id only (owner's choice). Pure: no I/O.
 *
 *  - A finished answer anywhere (submitted, not «لا يوجد صورة») is copied to the
 *    held employee's case, which then reads green with that result, as if they
 *    had inspected it. Their own answer, even a draft, is never overwritten.
 *  - Otherwise every unfinished copy held by someone else (unstarted, draft,
 *    «لا يوجد صورة») is reassigned to the held employee, and linked, so their
 *    one answer is later written to it too (see `reflectPriorityAnswers`).
 *  - A copy closed as complete without a finished answer stays where it is,
 *    and is reported: the event log never reassigns a completed case.
 *  - Nothing is moved in a closed month, in a store whose answers could not all
 *    be read, or when the held file gives the image to more than one employee.
 */
import type { PriorityLink } from "../../auth/authTypes";
import { originalXrayImageIdAnyImport } from "../adhocImport/adhocImportModel";
import type { ItemAnswer } from "../answers/answerTypes";
import { answerUserKey } from "../answers/answerUser";
import type { DistributionEntry } from "../distribution/distributionTypes";

export type DuplicateStore = {
  folder: string;
  entries: readonly DistributionEntry[];
  /** `answeredBy` is always the file owner. */
  answers: readonly ItemAnswer[];
  /** Some answers could not be read: nothing here may be reassigned. */
  unverifiable: boolean;
  closed: boolean;
};

export type PriorityTarget = { folder: string; xrayImageId: string; assignee: string; caseKey: string };

export type DuplicateCopy = { target: PriorityTarget; source: ItemAnswer; sourceFolder: string };
export type DuplicatePull = { folder: string; xrayImageId: string; from: string; to: string };
/** `completed-no-result`: closed as complete without a finished answer («لا يوجد صورة»); the event log never reassigns a completed case. */
export type DuplicateSkipReason = "month-closed" | "answers-unverifiable" | "several-assignees" | "completed-no-result";
export type DuplicateSkip = { folder: string; xrayImageId: string; reason: DuplicateSkipReason };

/** A copy of a held case found elsewhere, as it stands before anything is done. */
export type FoundCopy = { folder: string; xrayImageId: string; assignedTo: string; status: DistributionEntry["status"]; finished: boolean };

export type DuplicatePlan = {
  /** Held images (original ids) that exist somewhere else. */
  cases: string[];
  found: FoundCopy[];
  copy: DuplicateCopy[];
  pull: DuplicatePull[];
  links: PriorityLink[];
  skipped: DuplicateSkip[];
};

type Located = { store: DuplicateStore; entry: DistributionEntry };

/** One case in one folder. */
export const locationKey = (folder: string, id: string): string => `${folder}|${id}`;

function answersById(stores: readonly DuplicateStore[]): Map<string, ItemAnswer[]> {
  const byId = new Map<string, ItemAnswer[]>();
  for (const store of stores) {
    for (const answer of store.answers) {
      const key = locationKey(store.folder, answer.xrayImageId);
      byId.set(key, [...(byId.get(key) ?? []), answer]);
    }
  }
  return byId;
}

function liveCopiesByOriginal(stores: readonly DuplicateStore[], targetKeys: ReadonlySet<string>): Map<string, Located[]> {
  const byOriginal = new Map<string, Located[]>();
  for (const store of stores) {
    for (const entry of store.entries) {
      if (entry.status === "replaced" || targetKeys.has(locationKey(store.folder, entry.xrayImageId))) continue;
      const original = originalXrayImageIdAnyImport(entry.xrayImageId);
      byOriginal.set(original, [...(byOriginal.get(original) ?? []), { store, entry }]);
    }
  }
  return byOriginal;
}

function latestFinished(
  copies: readonly Located[],
  answers: ReadonlyMap<string, ItemAnswer[]>,
  isFinished: (answer: ItemAnswer) => boolean
): { answer: ItemAnswer; folder: string } | null {
  let best: { answer: ItemAnswer; folder: string } | null = null;
  for (const { store, entry } of copies) {
    for (const answer of answers.get(locationKey(store.folder, entry.xrayImageId)) ?? []) {
      if (answer.status !== "submitted" || !isFinished(answer)) continue;
      if (!best || (answer.submittedAt ?? "") > (best.answer.submittedAt ?? "")) best = { answer, folder: store.folder };
    }
  }
  return best;
}

function hasOwnAnswer(target: PriorityTarget, answers: ReadonlyMap<string, ItemAnswer[]>): boolean {
  const owner = answerUserKey(target.assignee);
  return (answers.get(locationKey(target.folder, target.xrayImageId)) ?? []).some((a) => answerUserKey(a.answeredBy) === owner);
}

function planPulls(targets: readonly PriorityTarget[], copies: readonly Located[], plan: DuplicatePlan): void {
  for (const { store, entry } of copies) {
    if (entry.status === "completed") plan.skipped.push({ folder: store.folder, xrayImageId: entry.xrayImageId, reason: "completed-no-result" });
  }
  const open = copies.filter(({ entry }) => entry.status === "pending");
  if (new Set(targets.map((t) => answerUserKey(t.assignee))).size > 1) {
    for (const { store, entry } of open) plan.skipped.push({ folder: store.folder, xrayImageId: entry.xrayImageId, reason: "several-assignees" });
    return;
  }
  const to = targets[0]!;
  for (const { store, entry } of open) {
    const skip = store.closed ? "month-closed" : store.unverifiable ? "answers-unverifiable" : null;
    if (skip) {
      plan.skipped.push({ folder: store.folder, xrayImageId: entry.xrayImageId, reason: skip });
      continue;
    }
    if (answerUserKey(entry.assignedTo) !== answerUserKey(to.assignee)) {
      plan.pull.push({ folder: store.folder, xrayImageId: entry.xrayImageId, from: entry.assignedTo, to: to.assignee });
    }
    plan.links.push({ assignee: to.assignee, caseKey: to.caseKey, folder: store.folder, xrayImageId: entry.xrayImageId });
  }
}

export function planPriorityDuplicates(
  targets: readonly PriorityTarget[],
  stores: readonly DuplicateStore[],
  isFinished: (answer: ItemAnswer) => boolean
): DuplicatePlan {
  const plan: DuplicatePlan = { cases: [], found: [], copy: [], pull: [], links: [], skipped: [] };
  const answers = answersById(stores);
  const copiesByOriginal = liveCopiesByOriginal(stores, new Set(targets.map((t) => locationKey(t.folder, t.xrayImageId))));
  const targetsByOriginal = new Map<string, PriorityTarget[]>();
  for (const target of targets) {
    const original = originalXrayImageIdAnyImport(target.xrayImageId);
    targetsByOriginal.set(original, [...(targetsByOriginal.get(original) ?? []), target]);
  }
  for (const [original, group] of targetsByOriginal) {
    const copies = copiesByOriginal.get(original) ?? [];
    if (copies.length === 0) continue;
    plan.cases.push(original);
    for (const { store, entry } of copies) {
      const done = (answers.get(locationKey(store.folder, entry.xrayImageId)) ?? []).some((a) => a.status === "submitted" && isFinished(a));
      plan.found.push({ folder: store.folder, xrayImageId: entry.xrayImageId, assignedTo: entry.assignedTo, status: entry.status, finished: done });
    }
    const finished = latestFinished(copies, answers, isFinished);
    if (finished) {
      for (const target of group) {
        if (!hasOwnAnswer(target, answers)) plan.copy.push({ target, source: finished.answer, sourceFolder: finished.folder });
      }
      continue;
    }
    planPulls(group, copies, plan);
  }
  return plan;
}

/**
 * Pure: the links whose copy still needs the held employee's answer — they
 * submitted the held case, and have no submitted answer on the copy yet.
 */
export function linksToReflect(
  links: readonly PriorityLink[],
  username: string,
  heldAnswers: ReadonlyMap<string, ItemAnswer>,
  answeredCopies: ReadonlySet<string>
): { link: PriorityLink; answer: ItemAnswer }[] {
  const me = answerUserKey(username);
  return links.flatMap((link) => {
    if (answerUserKey(link.assignee) !== me || answeredCopies.has(locationKey(link.folder, link.xrayImageId))) return [];
    const answer = heldAnswers.get(link.caseKey);
    return answer?.status === "submitted" ? [{ link, answer }] : [];
  });
}

export type FolderSummary = { folder: string; copies: number; finished: number; unfinished: number };

export type DuplicateSummary = {
  cases: number;
  folders: FolderSummary[];
  /** Held cases that take a finished result from elsewhere. */
  copied: number;
  /** Per employee who loses cases. */
  pulledFrom: { username: string; count: number }[];
  skipped: { reason: DuplicateSkipReason; count: number }[];
};

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
}

/** Pure: what the admin is shown before anything is written. */
export function summarizeDuplicates(plan: DuplicatePlan): DuplicateSummary {
  const folders = [...new Set(plan.found.map((f) => f.folder))].map((folder) => {
    const here = plan.found.filter((f) => f.folder === folder);
    const finished = here.filter((f) => f.finished).length;
    return { folder, copies: here.length, finished, unfinished: here.length - finished };
  });
  return {
    cases: plan.cases.length,
    folders,
    copied: plan.copy.length,
    pulledFrom: [...countBy(plan.pull, (p) => p.from)].map(([username, count]) => ({ username, count })).sort((a, b) => b.count - a.count),
    skipped: [...countBy(plan.skipped, (s) => s.reason)].map(([reason, count]) => ({ reason: reason as DuplicateSkipReason, count })),
  };
}
