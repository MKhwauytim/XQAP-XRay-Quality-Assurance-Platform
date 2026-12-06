/**
 * Rows the results screen shows as «مكتملة» while every answer column reads
 * «—» (field report 2026-12-06).
 *
 * The owner cannot share workspace data, so this works out WHY on the share
 * itself and reports only counts per cause. It reads a month exactly the way
 * `XrayInspectionResults` does for a supervisor (the month's own cases plus the
 * ad-hoc cases linked to it; answers joined on `${xrayImageId}::${assignedTo}`;
 * each answer rendered against its own template) and picks out the rows that
 * screen would show with no value in any answer column, each with the fix
 * the app can make from what is still on the share:
 *
 *  - `answer-under-old-id`: no answer under the case's current id, but the
 *    assignee's answer exists under another spelling of the same image's id —
 *    the case moved from the exceptional cases to the index sample
 *    (`ADHOC-{import}-X` → `X`), or v164.3's prefix stripping rebuilt an
 *    ad-hoc case id (`ADHOC-{new}-ADHOC-{old}-X` → `ADHOC-{new}-X`). Fix: copy
 *    it under the current id. Pending rows count too: their answer is just as
 *    stranded;
 *  - `no-answer`: completed in the distribution log (a supervisor's «تعليم
 *    كمكتمل», or a back-filled import), and no answer anywhere. No fix;
 *  - `empty-values`: an answer is saved, but holds no value. Fix: the newest
 *    earlier values its value history (`valueHistory`) still holds;
 *  - `template-missing`: the answer's own template cannot be loaded, so the
 *    screen falls back to the active template, whose field ids it never used;
 *  - `fields-not-in-template`: the template loads, but holds none of the
 *    answer's field ids (it was rebuilt). Fix for both: re-point each value at
 *    the field asking the same question, via any old copy of the template
 *    (`templateFieldLabels.ts`);
 *  - `unknown`: none of the above (reported so it is not hidden).
 *
 * Fixes are admin-triggered and re-planned from a fresh read. Each is one
 * ordinary save in the assignee's own chain; the value it replaces lands in the
 * answer's value history, and a copied answer's original stays where it was.
 * Nothing is deleted. No new on-disk shape.
 */
import { loadAllEmployeeFiles, loadEmployeeAnswers, upsertItemAnswer } from "../answers/answerStorage";
import type { EmployeeAnswerFile, FieldAnswer, ItemAnswer } from "../answers/answerTypes";
import { answerUserKey } from "../answers/answerUser";
import { loadAdhocEntriesForEmployeeView, monthFolderForEntry } from "../adhocImport/adhocImportEmployeeView";
import { originalXrayImageIdAnyImport } from "../adhocImport/adhocImportModel";
import { loadDistributionLog } from "../distribution/distributionStorage";
import { deriveCurrentDistribution } from "../distribution/distributionLog";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { MonthClosedError, ensureMonthWritable } from "../population/monthLock";
import { loadSampleMaster } from "../sampling/sampleStorage";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { getLabels } from "../labels/labelsStore";
import {
  getAnswerValueByLabel,
  mergeTemplateFields,
  resolveAnswerTemplates,
  resolveTemplateForAnswer,
} from "../templates/templateAnswerResolution";
import { loadInspectionTemplateSelection } from "../templates/templateSelectionStorage";
import { loadTemplate } from "../templates/templateStorage";
import { loadFieldLabelIndex, remapAnswerByLabel } from "../templates/templateFieldLabels";
import type { TemplateSchema } from "../templates/templateTypes";
import { classifyAnswerState } from "../tracking/deadlineTracking";
import { adhocStoreStrays, pickStrandedCopy, straysByOriginalId, straysIn, type StrayAnswer } from "./answerRelink";

export type BlankAnswerCause =
  | "answer-under-old-id"
  | "no-answer"
  | "empty-values"
  | "template-missing"
  | "fields-not-in-template"
  | "unknown";

export const BLANK_ANSWER_CAUSES: readonly BlankAnswerCause[] = [
  "answer-under-old-id", "no-answer", "empty-values", "template-missing", "fields-not-in-template", "unknown",
];

export type BlankAnswerFix =
  /** Put these earlier values back. */
  | { kind: "values"; answers: FieldAnswer[] }
  /** Copy this stranded answer under the case's current id. */
  | { kind: "copy"; from: StrayAnswer }
  /** Re-save the values re-pointed at `templateId`'s fields. */
  | { kind: "remap"; answers: FieldAnswer[]; templateId: string; templateVersion: number };

export type BlankAnswerCase = {
  xrayImageId: string;
  assignedTo: string;
  cause: BlankAnswerCause;
  /** What the app can do about it, or null when nothing on the share can bring it back. */
  fix: BlankAnswerFix | null;
};

/** What the diagnosis may search beyond the row itself. */
export type DiagnosisContext = {
  /** Submitted answers not filed under a live case, per original image id. */
  strays: ReadonlyMap<string, StrayAnswer[]>;
  /** Employees (answer-user keys) with answer segments that could not be read. */
  unreadable: ReadonlySet<string>;
  /** field id → question text, from every known copy of every template. */
  labelOf: ReadonlyMap<string, string>;
};

const NO_CONTEXT: DiagnosisContext = { strays: new Map(), unreadable: new Set(), labelOf: new Map() };

function isFilled(value: FieldAnswer["value"] | null | undefined): boolean {
  return value !== null && value !== undefined && value !== "";
}

function hasAnyValue(answers: readonly FieldAnswer[]): boolean {
  return answers.some((a) => isFilled(a.value));
}

/** The newest earlier save that held at least one value. */
function lastFilledValues(answer: ItemAnswer): FieldAnswer[] | null {
  const history = answer.valueHistory ?? [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const previous = history[i]!.previous.answers;
    if (hasAnyValue(previous)) return previous;
  }
  return null;
}

/** No answer under the current id: the assignee's one answer under another spelling of it, if any. */
function strandedCopy(entry: DistributionEntry, ctx: DiagnosisContext): StrayAnswer | null {
  if (ctx.unreadable.has(answerUserKey(entry.assignedTo))) return null;
  const picked = pickStrandedCopy(entry, ctx.strays.get(originalXrayImageIdAnyImport(entry.xrayImageId)) ?? []);
  return picked.kind === "one" ? picked.source : null;
}

function remapFix(answer: ItemAnswer, target: TemplateSchema | null, ctx: DiagnosisContext): BlankAnswerFix | null {
  if (!target) return null;
  const answers = remapAnswerByLabel(answer, ctx.labelOf, target);
  return answers ? { kind: "remap", answers, templateId: target.templateId, templateVersion: target.version } : null;
}

/** Pure: why this row shows every answer column «—», with its fix, or null when it does not. */
export function diagnoseBlankAnswer(
  entry: DistributionEntry,
  answer: ItemAnswer | null,
  templatesById: ReadonlyMap<string, TemplateSchema>,
  activeTemplate: TemplateSchema | null,
  ctx: DiagnosisContext = NO_CONTEXT
): BlankAnswerCase | null {
  const base = { xrayImageId: entry.xrayImageId, assignedTo: entry.assignedTo, fix: null };
  if (!answer) {
    const copy = strandedCopy(entry, ctx);
    if (copy) return { ...base, cause: "answer-under-old-id", fix: { kind: "copy", from: copy } };
  }
  const rowTemplate = resolveTemplateForAnswer(answer, templatesById, activeTemplate);
  if (classifyAnswerState(entry.status, answer, rowTemplate) !== "completed") return null;
  const shown = mergeTemplateFields(templatesById).some((field) =>
    isFilled(getAnswerValueByLabel(answer, field.label, templatesById, activeTemplate))
  );
  if (shown) return null;
  if (!answer) return { ...base, cause: "no-answer" };
  if (!hasAnyValue(answer.answers)) {
    const earlier = lastFilledValues(answer);
    return { ...base, cause: "empty-values", fix: earlier ? { kind: "values", answers: earlier } : null };
  }
  if (answer.templateId && !templatesById.has(answer.templateId)) {
    return { ...base, cause: "template-missing", fix: remapFix(answer, activeTemplate, ctx) };
  }
  const fieldIds = new Set((rowTemplate?.fields ?? []).map((f) => f.fieldId));
  if (!answer.answers.some((a) => fieldIds.has(a.fieldId))) {
    return { ...base, cause: "fields-not-in-template", fix: remapFix(answer, rowTemplate, ctx) };
  }
  return { ...base, cause: "unknown" };
}

type Row = { entry: DistributionEntry; answer: ItemAnswer | null; folder: string };

type MonthRead = { rows: Row[]; cases: BlankAnswerCase[] };

/** The month as the results screen sees it for a supervisor. Fresh read, no caches. */
async function readMonth(directoryHandle: DirectoryHandleLike, monthFolderName: string): Promise<MonthRead> {
  const sample = await loadSampleMaster(directoryHandle, monthFolderName);
  const own = sample
    ? deriveCurrentDistribution(await loadDistributionLog(directoryHandle, monthFolderName), sample.rows).entries
    : [];
  const adhoc = await loadAdhocEntriesForEmployeeView(directoryHandle, "", true, monthFolderName);
  const entries = [...own, ...adhoc].filter((e) => e.status !== "replaced");

  const monthFiles = await loadAllEmployeeFiles(directoryHandle, monthFolderName);
  const files = [...monthFiles, ...(await adhocAnswerFiles(directoryHandle, adhoc, monthFolderName))];
  const items = files.flatMap((f) => f.items);
  const byKey = new Map(items.map((item) => [`${item.xrayImageId}::${item.answeredBy}`, item]));

  const selection = await loadInspectionTemplateSelection(directoryHandle);
  const active = selection?.templateId ? await loadTemplate(directoryHandle, selection.templateId) : null;
  const templatesById = await resolveAnswerTemplates(directoryHandle, active, items);

  const liveInMonth = new Set(own.filter((e) => e.status !== "replaced").map((e) => e.xrayImageId));
  const ctx: DiagnosisContext = {
    strays: straysByOriginalId([
      ...straysIn(monthFolderName, monthFiles, liveInMonth),
      ...(await adhocStoreStrays(directoryHandle)),
    ]),
    unreadable: new Set(files.filter((f) => f.unreadableSegments?.length).map((f) => answerUserKey(f.username))),
    labelOf: await loadFieldLabelIndex(directoryHandle),
  };

  const rows = entries.map((entry) => ({
    entry,
    answer: byKey.get(`${entry.xrayImageId}::${entry.assignedTo}`) ?? null,
    folder: monthFolderForEntry(entry, monthFolderName),
  }));
  const cases = rows.flatMap(({ entry, answer }) => {
    const found = diagnoseBlankAnswer(entry, answer, templatesById, active, ctx);
    return found ? [found] : [];
  });
  return { rows, cases };
}

/**
 * Each ad-hoc assignee's answer file, read STRICTLY: unlike the results
 * screen's fail-soft read, a failure here must stop the repair, never let it
 * mistake an unreadable answer for a missing one and write over it.
 */
async function adhocAnswerFiles(
  directoryHandle: DirectoryHandleLike,
  adhoc: readonly DistributionEntry[],
  monthFolderName: string
): Promise<EmployeeAnswerFile[]> {
  const targets = new Map<string, { folder: string; username: string }>();
  for (const entry of adhoc) {
    const folder = monthFolderForEntry(entry, monthFolderName);
    targets.set(`${folder}::${entry.assignedTo}`, { folder, username: entry.assignedTo });
  }
  const out: EmployeeAnswerFile[] = [];
  for (const { folder, username } of targets.values()) out.push(await loadEmployeeAnswers(directoryHandle, folder, username));
  return out;
}

/** Read-only: every blank row in the month, with its cause and fix. */
export async function scanBlankAnswers(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<{ cases: BlankAnswerCase[] }> {
  return { cases: (await readMonth(directoryHandle, monthFolderName)).cases };
}

export type BlankAnswerRestoreResult = { ok: true; restored: number } | { ok: false; error: string };

/** The answer to save for one fix. */
function fixedItem(c: BlankAnswerCase, fix: BlankAnswerFix, current: ItemAnswer | null): ItemAnswer {
  const lastSavedAt = new Date().toISOString();
  if (fix.kind === "copy") return { ...fix.from.item, xrayImageId: c.xrayImageId, answeredBy: c.assignedTo };
  if (fix.kind === "values") return { ...current!, answers: fix.answers, lastSavedAt };
  return { ...current!, answers: fix.answers, templateId: fix.templateId, templateVersion: fix.templateVersion, lastSavedAt };
}

/** Re-plan from a fresh read, then apply every row's fix. */
export async function applyBlankAnswerRestore(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<BlankAnswerRestoreResult> {
  try {
    await ensureMonthWritable(directoryHandle, monthFolderName);
    const { rows, cases } = await readMonth(directoryHandle, monthFolderName);
    let restored = 0;
    for (const c of cases) {
      if (!c.fix) continue;
      const row = rows.find((r) => r.entry.xrayImageId === c.xrayImageId)!;
      const written = await upsertItemAnswer(directoryHandle, row.folder, c.assignedTo, fixedItem(c, c.fix, row.answer));
      if (!written.ok) return { ok: false, error: written.error };
      restored += 1;
    }
    return { ok: true, restored };
  } catch (error) {
    if (error instanceof MonthClosedError) return { ok: false, error: getLabels().msg_month_closed_write_blocked };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
