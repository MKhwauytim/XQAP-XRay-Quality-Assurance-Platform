import type { PriorityLink, UserPriority } from "../../auth/authTypes";
import { adhocMonthFolder } from "../adhocImport/adhocImportModel";
import { displayXrayImageId, type AdhocDistributionEntry } from "../adhocImport/adhocImportEmployeeView";
import { listAdhocStoreImportIds, loadAdhocImportIndex } from "../adhocImport/adhocImportStorage";
import { appendWorkspaceAction } from "../audit/actionLog";
import { loadAllEmployeeFiles, loadEmployeeAnswers, upsertItemAnswer } from "../answers/answerStorage";
import type { ItemAnswer } from "../answers/answerTypes";
import { isNoImageSubmission } from "../answers/noImageAnswer";
import { buildReassignEvent, deriveCurrentDistribution } from "../distribution/distributionLog";
import {
  appendDistributionEvents,
  loadDistributionLog,
  refreshDistributionCacheAfterWrite,
} from "../distribution/distributionStorage";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { getLabels } from "../labels/labelsStore";
import { invalidateMonthLockCache, isMonthClosed } from "../population/monthLock";
import { listMonthFolders } from "../population/populationStorage";
import { formatMonthFolderShortLabel } from "../population/monthFolder";
import { loadSampleMaster } from "../sampling/sampleStorage";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { resolveAnswerTemplates, resolveTemplateForAnswer } from "../templates/templateAnswerResolution";
import { loadInspectionTemplateSelection } from "../templates/templateSelectionStorage";
import { loadTemplateIncludingDeleted } from "../templates/templateStorage";
import {
  linksToReflect,
  locationKey,
  planPriorityDuplicates,
  summarizeDuplicates,
  type DuplicatePlan,
  type DuplicateStore,
  type DuplicateSummary,
  type PriorityTarget,
} from "./priorityDuplicates";
import { loadPriorityEntries } from "./priorityEntries";

async function readStore(directoryHandle: DirectoryHandleLike, folder: string): Promise<DuplicateStore | null> {
  const sample = await loadSampleMaster(directoryHandle, folder);
  if (!sample) return null;
  const log = await loadDistributionLog(directoryHandle, folder);
  const files = await loadAllEmployeeFiles(directoryHandle, folder);
  return {
    folder,
    entries: deriveCurrentDistribution(log, sample.rows).entries,
    answers: files.flatMap((file) => file.items.map((item) => ({ ...item, answeredBy: item.answeredBy || file.username }))),
    unverifiable: files.some((file) => file.unreadableSegments?.length),
    closed: await isMonthClosed(directoryHandle, folder).catch(() => true),
  };
}

/** How far a scan or an apply has got, for the admin watching it. */
export type DuplicateProgress = { phase: "read" | "write"; done: number; total: number };
export type OnDuplicateProgress = (progress: DuplicateProgress) => void;

const READ_CONCURRENCY = 4;

/** `folders`, read fresh a few at a time — a share answers several reads faster than one after another. */
async function readStores(
  directoryHandle: DirectoryHandleLike,
  folders: readonly string[],
  onProgress?: OnDuplicateProgress
): Promise<DuplicateStore[]> {
  invalidateMonthLockCache();
  const stores: (DuplicateStore | null)[] = new Array(folders.length).fill(null);
  let next = 0;
  let done = 0;
  onProgress?.({ phase: "read", done, total: folders.length });
  const worker = async () => {
    while (next < folders.length) {
      const index = next++;
      stores[index] = await readStore(directoryHandle, folders[index]!);
      onProgress?.({ phase: "read", done: ++done, total: folders.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, folders.length) }, worker));
  return stores.filter((store): store is DuplicateStore => store !== null);
}

async function allFolders(directoryHandle: DirectoryHandleLike): Promise<string[]> {
  return [
    ...(await listMonthFolders(directoryHandle)).map((info) => info.folderName),
    ...(await listAdhocStoreImportIds(directoryHandle)).map(adhocMonthFolder),
  ];
}

/** A submitted answer is a finished inspection unless it says «لا يوجد صورة». */
async function finishedTest(
  directoryHandle: DirectoryHandleLike,
  stores: readonly DuplicateStore[]
): Promise<(answer: ItemAnswer) => boolean> {
  const selection = await loadInspectionTemplateSelection(directoryHandle);
  const active = selection ? await loadTemplateIncludingDeleted(directoryHandle, selection.templateId) : null;
  const submitted = stores.flatMap((store) => store.answers.filter((answer) => answer.status === "submitted"));
  const templates = await resolveAnswerTemplates(directoryHandle, active, submitted);
  return (answer) => !isNoImageSubmission(answer, resolveTemplateForAnswer(answer, templates, active));
}

function caseKeyOf(entry: AdhocDistributionEntry): string {
  return `${entry.adhocImportId}::${displayXrayImageId(entry)}`;
}

function toTarget(entry: AdhocDistributionEntry): PriorityTarget {
  return { folder: adhocMonthFolder(entry.adhocImportId), xrayImageId: entry.xrayImageId, assignee: entry.assignedTo, caseKey: caseKeyOf(entry) };
}

async function writeCopies(directoryHandle: DirectoryHandleLike, plan: DuplicatePlan, tick: () => void): Promise<void> {
  for (const { target, source } of plan.copy) {
    const written = await upsertItemAnswer(directoryHandle, target.folder, target.assignee, {
      ...source,
      xrayImageId: target.xrayImageId,
      answeredBy: target.assignee,
    });
    if (!written.ok) throw new Error(written.error);
    tick();
  }
}

async function writePulls(
  directoryHandle: DirectoryHandleLike,
  plan: DuplicatePlan,
  actor: string,
  fileName: string,
  tick: (count: number) => void
): Promise<void> {
  const note = getLabels().priority_duplicate_event_note.replace("{file}", fileName);
  for (const folder of new Set(plan.pull.map((pull) => pull.folder))) {
    const events = plan.pull
      .filter((pull) => pull.folder === folder)
      .map((pull) => buildReassignEvent({ xrayImageId: pull.xrayImageId, assignedTo: pull.from, reassignedTo: pull.to, eventBy: actor, notes: note }));
    const appended = await appendDistributionEvents(directoryHandle, folder, events);
    if (!appended.ok) throw new Error(appended.error);
    const sample = await loadSampleMaster(directoryHandle, folder);
    if (sample) await refreshDistributionCacheAfterWrite(directoryHandle, folder, sample.rows);
    tick(events.length);
  }
}

export type DuplicateScan = {
  plan: DuplicatePlan;
  summary: DuplicateSummary;
  /** Folder → what a person calls it: the month, or the exceptional file's name. */
  folderLabels: Record<string, string>;
};

export type DuplicateResult = { links: PriorityLink[]; copied: number; pulled: number; skipped: number };

async function labelFolders(directoryHandle: DirectoryHandleLike, folders: readonly string[]): Promise<Record<string, string>> {
  const index = await loadAdhocImportIndex(directoryHandle).catch(() => []);
  const fileOf = new Map(index.map((entry) => [adhocMonthFolder(entry.importId), entry.fileName]));
  const L = getLabels();
  return Object.fromEntries(
    folders.map((folder) => {
      const file = fileOf.get(folder);
      if (file !== undefined) return [folder, L.priority_duplicates_import_label.replace("{file}", file)];
      return [folder, formatMonthFolderShortLabel(folder)];
    })
  );
}

type Held = { targets: PriorityTarget[]; folders: string[] };

async function heldTargets(directoryHandle: DirectoryHandleLike, priority: UserPriority, actor: string): Promise<Held> {
  const held = (await loadPriorityEntries(directoryHandle, actor, true, priority)).filter((entry) => entry.status !== "replaced");
  const targets = held.map(toTarget);
  return { targets, folders: [...new Set(targets.map((t) => t.folder))] };
}

async function planOver(directoryHandle: DirectoryHandleLike, targets: readonly PriorityTarget[], stores: readonly DuplicateStore[]): Promise<DuplicatePlan> {
  return planPriorityDuplicates(targets, stores, await finishedTest(directoryHandle, stores));
}

/** Read-only: what settling the held file's duplicates would do. Reads every month and import. */
export async function scanPriorityDuplicates(
  directoryHandle: DirectoryHandleLike,
  priority: UserPriority,
  actor: string,
  onProgress?: OnDuplicateProgress
): Promise<DuplicateScan> {
  const { targets } = await heldTargets(directoryHandle, priority, actor);
  const stores = targets.length === 0 ? [] : await readStores(directoryHandle, await allFolders(directoryHandle), onProgress);
  const plan = await planOver(directoryHandle, targets, stores);
  const folderLabels = await labelFolders(directoryHandle, [...new Set(plan.found.map((f) => f.folder))]);
  return { plan, summary: summarizeDuplicates(plan), folderLabels };
}

/**
 * Copies finished answers from elsewhere onto the held cases and takes
 * unfinished copies from other employees (see `priorityDuplicates.ts`).
 * Re-planned from a fresh read right before writing, since the preview may be
 * minutes old — of the held stores and the folders the preview found copies in
 * (`scan`), or of everything without one. Answers first: both halves are
 * idempotent, so a failure is resumed by running it again.
 */
export async function applyPriorityDuplicates(
  directoryHandle: DirectoryHandleLike,
  priority: UserPriority,
  actor: string,
  options: { scan?: DuplicateScan; onProgress?: OnDuplicateProgress } = {}
): Promise<DuplicateResult> {
  const { scan, onProgress } = options;
  const { targets, folders } = await heldTargets(directoryHandle, priority, actor);
  const toRead = scan ? [...new Set([...folders, ...scan.plan.found.map((f) => f.folder)])] : await allFolders(directoryHandle);
  const plan = await planOver(directoryHandle, targets, targets.length === 0 ? [] : await readStores(directoryHandle, toRead, onProgress));
  const total = plan.copy.length + plan.pull.length;
  let done = 0;
  onProgress?.({ phase: "write", done, total });
  await writeCopies(directoryHandle, plan, () => onProgress?.({ phase: "write", done: ++done, total }));
  await writePulls(directoryHandle, plan, actor, priority.fileName, (count) => onProgress?.({ phase: "write", done: (done += count), total }));
  if (total > 0) {
    void appendWorkspaceAction(directoryHandle, {
      actor,
      actorRole: "admin",
      action: "distribution-row-changed",
      target: [...plan.copy.map((c) => c.target.xrayImageId), ...plan.pull.map((p) => p.xrayImageId)].join(","),
      details: { kind: "priority-duplicates", importId: priority.importId, copied: plan.copy.length, pulled: plan.pull.length },
    });
  }
  return { links: plan.links, copied: plan.copy.length, pulled: plan.pull.length, skipped: plan.skipped.length };
}

function stillAssigned(entries: readonly DistributionEntry[], xrayImageId: string, username: string): boolean {
  return entries.some((entry) => entry.xrayImageId === xrayImageId && entry.assignedTo === username && entry.status !== "replaced");
}

/**
 * The held employee's own machine writes their answer to each linked copy, so
 * one inspection finishes the case everywhere. Only into their own answers, only
 * while the copy is still theirs, and only where it has no submitted answer yet.
 */
export async function reflectPriorityAnswers(
  directoryHandle: DirectoryHandleLike,
  username: string,
  priority: UserPriority,
  heldEntries: readonly AdhocDistributionEntry[],
  heldAnswers: readonly ItemAnswer[]
): Promise<number> {
  const links = (priority.links ?? []).filter((link) => link.assignee === username);
  if (links.length === 0) return 0;
  const byCase = new Map<string, ItemAnswer>();
  const answerFor = new Map(heldAnswers.filter((a) => a.answeredBy === username).map((a) => [a.xrayImageId, a]));
  for (const entry of heldEntries) {
    const answer = answerFor.get(entry.xrayImageId);
    if (answer) byCase.set(caseKeyOf(entry), answer);
  }
  let written = 0;
  for (const folder of new Set(links.map((link) => link.folder))) {
    const own = await loadEmployeeAnswers(directoryHandle, folder, username);
    if (own.unreadableSegments?.length) continue;
    const answered = new Set(own.items.filter((i) => i.status === "submitted").map((i) => locationKey(folder, i.xrayImageId)));
    const due = linksToReflect(links.filter((link) => link.folder === folder), username, byCase, answered);
    if (due.length === 0) continue;
    const sample = await loadSampleMaster(directoryHandle, folder);
    if (!sample) continue;
    const entries = deriveCurrentDistribution(await loadDistributionLog(directoryHandle, folder), sample.rows).entries;
    for (const { link, answer } of due) {
      if (!stillAssigned(entries, link.xrayImageId, username)) continue;
      const result = await upsertItemAnswer(directoryHandle, folder, username, { ...answer, xrayImageId: link.xrayImageId, answeredBy: username });
      if (!result.ok) throw new Error(result.error);
      written += 1;
    }
  }
  return written;
}
