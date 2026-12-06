/**
 * Which question each field id ever asked, across every copy of every template
 * still on the share.
 *
 * An answer stores values by `fieldId`. When the template it was answered under
 * is gone, or was rebuilt so its questions got new ids, the answer's values can
 * no longer be placed under any column, and the results screen shows «—» for
 * all of them. The question TEXT is the stable contract (see
 * `templateAnswerResolution.ts`), so an old field id can be re-pointed at the
 * current template's field asking the same question, provided some copy of the
 * old template still says what that id asked: the live file, its deletion
 * tombstone, or one of the snapshots `saveTemplateFile` records before every
 * edit (`5-system/history/templates/`).
 */
import type { FieldAnswer, ItemAnswer } from "../answers/answerTypes";
import { loadActionHistory } from "../history/actionHistory";
import { listDirectoryEntries } from "../storage/directoryScan";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { logError } from "../storage/errorLogger";
import { getTemplatesRoot } from "../workspace/workspacePaths";
import { normalizeFieldLabel } from "./templateAnswerResolution";
import { loadTemplateIncludingDeleted, loadTemplateIndex, TEMPLATES_INDEX_FILE } from "./templateStorage";
import { TEMPLATE_SELECTION_FILE } from "./templateSelectionStorage";
import type { TemplateSchema } from "./templateTypes";

const DELETED_SUFFIX = ".deleted.bak.json";

/** Template ids named by the templates folder's own files and its index. */
async function knownTemplateIds(directoryHandle: DirectoryHandleLike): Promise<Set<string>> {
  const ids = new Set((await loadTemplateIndex(directoryHandle)).templates.map((t) => t.templateId));
  try {
    for (const entry of await listDirectoryEntries(await getTemplatesRoot(directoryHandle, false))) {
      const name = entry.name;
      if (entry.kind !== "file" || name === TEMPLATES_INDEX_FILE || name === TEMPLATE_SELECTION_FILE) continue;
      if (name.endsWith(DELETED_SUFFIX)) ids.add(name.slice(0, -DELETED_SUFFIX.length));
      else if (name.endsWith(".json") && !name.includes(".json.")) ids.add(name.slice(0, -".json".length));
    }
  } catch (error) {
    logError("templateFieldLabels:list", error);
  }
  return ids;
}

/** field id → the question text it carried in any known copy of any template. */
export async function loadFieldLabelIndex(directoryHandle: DirectoryHandleLike): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const note = (schema: TemplateSchema | null) => {
    for (const field of schema?.fields ?? []) {
      if (!labels.has(field.fieldId) && field.label) labels.set(field.fieldId, field.label);
    }
  };
  for (const templateId of await knownTemplateIds(directoryHandle)) {
    note(await loadTemplateIncludingDeleted(directoryHandle, templateId));
    for (const snapshot of await loadActionHistory<TemplateSchema>(directoryHandle, "templates", templateId)) {
      note(snapshot.state);
    }
  }
  return labels;
}

/**
 * Pure: the answer's values re-pointed at `target`'s fields by question text,
 * or null when not one filled value finds its question there. A value whose
 * question is not found is kept under its old id, so nothing is dropped.
 */
export function remapAnswerByLabel(
  answer: ItemAnswer,
  labelOf: ReadonlyMap<string, string>,
  target: TemplateSchema
): FieldAnswer[] | null {
  const targetIdByLabel = new Map(target.fields.map((f) => [normalizeFieldLabel(f.label), f.fieldId]));
  let placed = 0;
  const remapped = answer.answers.map((a) => {
    const label = labelOf.get(a.fieldId);
    const targetId = label === undefined ? undefined : targetIdByLabel.get(normalizeFieldLabel(label));
    if (targetId === undefined) return a;
    if (a.value !== null && a.value !== "") placed += 1;
    return { fieldId: targetId, value: a.value };
  });
  return placed > 0 ? remapped : null;
}
