/**
 * «أولوية قصوى» (owner, 2026-12-09): an admin holds an employee to one
 * exceptional file's cases — the Excel's 150, not every exceptional case the
 * system holds, and including the ones an earlier import of the same cases
 * attached — until each one assigned to them has a submitted answer. The
 * account status reads «أولوية قصوى» while set; an admin sets it back to «نشط»
 * to release the employee at any time. Pure: no I/O.
 *
 * A «لا يوجد صورة» submission counts as done: otherwise a case with no image
 * would hold the employee forever.
 */
import type { PriorityLink, UserPriority } from "../../auth/authTypes";
import type { ManagedLoginUser } from "../../auth/userManagement";
import type { ItemAnswer } from "../answers/answerTypes";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { displayXrayImageId } from "../adhocImport/adhocImportEmployeeView";

export type PriorityProgress = { total: number; done: number };

/** A `priority` read from disk, or undefined when absent or malformed. */
export function parseUserPriority(value: unknown): UserPriority | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { importId, fileName, setBy, setAt, cases, links, duplicatesCheckedAt, duplicatesResult } = value as Record<string, unknown>;
  const result = parseDuplicatesResult(duplicatesResult);
  if (typeof importId !== "string" || importId === "") return undefined;
  const parsedLinks = Array.isArray(links) ? links.filter(isPriorityLink) : [];
  return {
    importId,
    fileName: typeof fileName === "string" ? fileName : "",
    setBy: typeof setBy === "string" ? setBy : "",
    setAt: typeof setAt === "string" ? setAt : "",
    cases: Array.isArray(cases) ? cases.filter((key): key is string => typeof key === "string") : [],
    ...(parsedLinks.length > 0 ? { links: parsedLinks } : {}),
    ...(typeof duplicatesCheckedAt === "string" && duplicatesCheckedAt !== "" ? { duplicatesCheckedAt } : {}),
    ...(result ? { duplicatesResult: result } : {}),
  };
}

function parseDuplicatesResult(value: unknown): UserPriority["duplicatesResult"] {
  if (typeof value !== "object" || value === null) return undefined;
  const { copied, pulled, skipped } = value as Record<string, unknown>;
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0);
  return { copied: count(copied), pulled: count(pulled), skipped: count(skipped) };
}

function isPriorityLink(value: unknown): value is PriorityLink {
  if (typeof value !== "object" || value === null) return false;
  const link = value as Record<string, unknown>;
  return ["assignee", "caseKey", "folder", "xrayImageId"].every((key) => typeof link[key] === "string" && link[key] !== "");
}

/** The `priority` key for a user object: present only when set, so an ordinary account stays byte-identical. */
export function priorityField(priority: UserPriority | undefined): { priority?: UserPriority } {
  return priority ? { priority } : {};
}

/**
 * How many of `username`'s live cases among `entries` have a result: the entry
 * is completed, its assignee submitted an answer, or the employee asked for a
 * replacement — that case now waits on an approver whose page a held employee
 * cannot open, so counting it as open would hold them with no way out.
 * Replaced cases are not the employee's to finish.
 */
export function priorityProgress(
  entries: readonly DistributionEntry[],
  answers: readonly ItemAnswer[],
  username: string
): PriorityProgress {
  const submitted = new Set(
    answers.filter((answer) => answer.status === "submitted").map((answer) => `${answer.xrayImageId}::${answer.answeredBy}`)
  );
  const own = entries.filter((entry) => entry.assignedTo === username && entry.status !== "replaced");
  const done = own.filter(
    (entry) =>
      entry.status === "completed" ||
      entry.status === "replacement-requested" ||
      submitted.has(`${entry.xrayImageId}::${username}`)
  ).length;
  return { total: own.length, done };
}

/** Held while any assigned case is unfinished. No assigned case holds nobody. */
export function isPriorityHeld(progress: PriorityProgress): boolean {
  return progress.total > 0 && progress.done < progress.total;
}

/** Roles a priority never holds: the admin must always be able to release it. */
export function isPriorityExempt(role: string): boolean {
  return role === "admin";
}

/** Sets (or, with null, clears) the priority on the named users; others are returned unchanged. */
export function withPriority(
  users: readonly ManagedLoginUser[],
  usernames: ReadonlySet<string>,
  priority: UserPriority | null,
  now: string
): ManagedLoginUser[] {
  return users.map((user) => {
    if (!usernames.has(user.username)) return user;
    const { priority: _previous, ...rest } = user;
    void _previous;
    return priority ? { ...rest, priority, updatedAt: now } : { ...rest, updatedAt: now };
  });
}

/** The imports whose stores hold the held file's cases. */
export function priorityImportIds(priority: UserPriority): string[] {
  return [...new Set(priority.cases.map((key) => key.slice(0, key.indexOf("::"))))].filter((id) => id !== "");
}

/** The held file's entries among `entries`, matched on import and original id. */
export function entriesInPriorityScope<T extends DistributionEntry & { adhocImportId: string }>(
  entries: readonly T[],
  priority: UserPriority
): T[] {
  const scope = new Set(priority.cases);
  return entries.filter((entry) => scope.has(`${entry.adhocImportId}::${displayXrayImageId(entry)}`));
}
