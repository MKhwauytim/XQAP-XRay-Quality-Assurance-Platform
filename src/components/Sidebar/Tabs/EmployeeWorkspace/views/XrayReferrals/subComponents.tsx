/* eslint-disable react-refresh/only-export-components -- mirrors the file-level disable already
   used by Tabs/EmployeeWorkspace/index.tsx etc.: this sibling file legitimately exports both
   sub-components and the pure helper functions/constants they (and the main XrayReferrals
   component) share. */
import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { ModalShell } from "../../../../../ModalShell/ModalShell";
import { readUserManagementState, userDisplayName } from "../../../../../../auth/userManagement";
import type { AnswerSaveOutcome, FieldAnswer, ItemAnswer } from "../../../../../../data/answers/answerTypes";
import { isNoImageSubmission } from "../../../../../../data/answers/noImageAnswer";
import type { DistributionEntry } from "../../../../../../data/distribution/distributionTypes";
import { isAssignableSampleRole } from "../../../../../../data/distribution/bulkAssignment";
import {
  planReassignment,
  type ReassignSkipReason,
} from "../../../../../../data/referral/planReassignment";
import type { StageAliasMappings } from "../../../../../../data/population/populationConfig";
import type { TemplateSchema } from "../../../../../../data/templates/templateTypes";
import { displayAnswerState } from "../../../../../../data/tracking/deadlineTracking";
import { ANSWER_STATUS_BADGE_CLASS, answerStatusLabel } from "../answerStatusDisplay";
import { resolveTemplateForAnswer } from "../../../../../../data/templates/templateAnswerResolution";
import type { ColConfig, DataTableCol } from "../../../../../../components/DataTable";
import {
  formatDate,
  looksLikeDate,
  type DateFormatMode,
} from "../../../../../../components/DataTable/utils";
import InspectionPanel from "../../../../../../components/InspectionPanel";
import Pagination from "../../../../../../components/Pagination/Pagination";
import { clampPage, pageSlice } from "../../../../../../utils/paginationUtils";
import { useLabels, type Labels } from "../../../../../../data/labels/useLabels";
import { resolveDateFormat } from "../../../../../../data/preferences/hijriDateStore";
import { useHijriDates } from "../../../../../../data/preferences/useHijriDates";
import HijriDateToggle from "../../../../../HijriDateToggle/HijriDateToggle";
import { isUndistributedEntry } from "./undistributedEntries";
import { CASE_FILTERS, STUDY_FILTERS, isCaseFilterAvailable, type CaseFilter, type CaseFilterCounts, type CaseFilterState, type StudyFilter, type StudyFilterCounts } from "./caseFilter";
import type { CertScanFilter } from "../../../../../../data/population/certScanFilter";
import CertScanFilterChips from "../../../../../CertScanFilterChips/CertScanFilterChips";
import { certScanStatusFilterProps } from "../certScanColumn";
import { adhocFileOf, displayXrayImageId } from "../../../../../../data/adhocImport/adhocImportEmployeeView";
import { caseOriginLabel } from "../../../../../../data/adhocImport/caseOrigin";
import { formatStageLabel } from "../../../../../../data/population/stageHelpers";
import type { ReplacementIndexRow } from "../../../../../../data/population/replacementIndexTypes";
import type { PersonalStats, PersonalQuota, ReplacementDialogState, ReassignModalState } from "../XrayReferrals";

/** Shared with population/adhoc browse presets — see BrowsePresetDatasetKind. */
export const REFERRALS_PRESET_KEY = "xray-referrals";

// ── Column definitions ────────────────────────────────────────────────────────

/** Sentinel column id for the row-selection checkbox. Not stored in presets. */
export const SELECT_COL_ID = "__select__";

export function buildXrayColumns(L: Labels): DataTableCol<DistributionEntry>[] {
  return [
  { id: "xrayImageId",            label: L.col_xray_image_id,             widthFr: 20, alwaysVisible: true, filterKind: "text", accessor: (e) => displayXrayImageId(e) },
  { id: "caseOrigin",             label: L.case_origin_column,            widthFr: 9,  filterKind: "multiselect", accessor: (e) => caseOriginLabel(e.xrayImageId) },
  { id: "adhocFile",              label: L.col_adhoc_file,                widthFr: 12, filterKind: "multiselect", accessor: (e) => adhocFileOf(e) },
  { id: "stage",                  label: L.col_stage,                     widthFr: 8,  accessor: (e) => formatStageLabel(e.row.stage) },
  { id: "assignedTo",             label: L.col_xray_quality_expert,       widthFr: 9,  adminOnly: true,     accessor: (e) => (isUndistributedEntry(e) ? L.excel_rows_not_distributed : userDisplayName(e.assignedTo)) },
  { id: "portName",               label: L.col_port_name,                 widthFr: 13, accessor: (e) => e.row.portName },
  { id: "xrayEntryDate",          label: L.col_xray_entry_date,           widthFr: 11, isDate: true,        accessor: (e) => e.row.xrayEntryDate },
  { id: "lastEventAt",            label: L.col_distribution_date,         widthFr: 11, isDate: true,        accessor: (e) => e.lastEventAt ?? null },
  { id: "plateOrContainerNumber", label: L.col_plate_or_container_number, widthFr: 11, accessor: (e) => e.row.plateOrContainerNumber },
  { id: "answerStatus",           label: L.col_answer_status,             widthFr: 9,  filterKind: "status",
    statusOptions: [
      { value: "all",       label: L.status_all },
      { value: "submitted", label: L.status_completed },
      { value: "on_hold",   label: L.status_on_hold },
      { value: "reopened",  label: L.status_reopened },
      { value: "draft",     label: L.status_draft },
      { value: "pending",   label: L.status_pending },
      { value: "replaced",  label: L.status_replaced },
    ],
    accessor: () => null,
  },
  { id: "submittedAt",            label: L.col_expert_observation_date,   widthFr: 13, isDate: true, accessor: () => null },
  { id: "xrayLevelOneResult",     label: L.col_xray_l1_result,            widthFr: 8,  accessor: (e) => e.row.xrayLevelOneResult || L.result_not_recorded },
  { id: "xrayLevelTwoResult",     label: L.col_xray_l2_result,            widthFr: 8,  accessor: (e) => e.row.xrayLevelTwoResult || L.result_not_recorded },
  { id: "certScanStatus",         label: L.col_certscan_status,           widthFr: 9,  ...certScanStatusFilterProps(L), accessor: (e) => e.row.certScanStatus },
  { id: "declarationNumber",      label: L.col_declaration_number,        widthFr: 11, accessor: (e) => e.row.declarationNumber },
  { id: "declarationDate",        label: L.col_declaration_date,          widthFr: 11, isDate: true,        accessor: (e) => e.row.declarationDate },
  { id: "chassisNumber",          label: L.col_chassis_number,            widthFr: 11, accessor: (e) => e.row.chassisNumber },
  { id: "manifestNumber",         label: L.col_manifest_number,           widthFr: 11, accessor: (e) => e.row.manifestNumber ?? null },
  { id: "movementType",           label: L.col_movement_type,             widthFr: 9,  accessor: (e) => e.row.movementType },
  { id: "portCode",               label: L.col_port_code,                 widthFr: 8,  accessor: (e) => e.row.portCode },
  { id: "portType",               label: L.col_port_type,                 widthFr: 8,  accessor: (e) => e.row.portType },
  { id: "targetedByRiskEngine",   label: L.col_targeted_by_risk,          widthFr: 10, accessor: (e) => e.row.targetedByRiskEngine },
  { id: "riskMessage",            label: L.col_risk_message,              widthFr: 15, accessor: (e) => e.row.riskMessage },
  { id: "biEnrichmentStatus",     label: L.col_bi_enrichment_status,      widthFr: 10, accessor: (e) => e.row.biEnrichmentStatus },
  { id: "reportNumber",           label: L.col_report_number,             widthFr: 10, accessor: (e) => e.row.reportNumber },
  ];
}

export const DEFAULT_VISIBLE = [
  "xrayImageId", "stage", "portName", "xrayEntryDate",
  "declarationNumber", "declarationDate",
  "plateOrContainerNumber", "xrayLevelOneResult", "xrayLevelTwoResult",
];

export function buildDefaultColConfig(columns: DataTableCol<DistributionEntry>[]): ColConfig {
  const visible = new Set(DEFAULT_VISIBLE);
  // Order follows DEFAULT_VISIBLE's intended arrangement first (so the sticky
  // answerStatus column lands right next to the sticky xrayImageId column
  // instead of wherever it happens to sit in buildXrayColumns's definition
  // order), then appends any remaining columns.
  const known = new Set(columns.map((column) => column.id));
  const orderedVisible = DEFAULT_VISIBLE.filter((id) => known.has(id));
  const orderedVisibleSet = new Set(orderedVisible);
  const rest = columns.map((column) => column.id).filter((id) => !orderedVisibleSet.has(id));
  return {
    order: [...orderedVisible, ...rest],
    hidden: columns.filter((column) => !visible.has(column.id)).map((column) => column.id),
    dateFmt: {},
    widths: {},
  };
}

export function loadLocalColConfig(): ColConfig | null {
  return null;
}

/**
 * The queue's live column set: the label-derived base columns from
 * `buildXrayColumns`, with the two accessors that need runtime data injected,
 * and the selection checkbox prepended when the viewer can act on a selection.
 *
 * Pure, and deliberately module-scope rather than inline in `XrayReferrals`'s
 * `useMemo`. That component sits on `max-lines-per-function`'s 1450-line
 * ceiling, and the repo's PR report is explicit that a raise is paid for with a
 * refactor rather than a bigger number — so a self-contained block like this one
 * belongs next to `buildXrayColumns`, which already owns the same concern.
 *
 * The caller keeps the memo; this function keeps the logic.
 */
export function buildReferralTableColumns(
  baseColumns: DataTableCol<DistributionEntry>[],
  stageMappings: StageAliasMappings | undefined,
  canReassignSamples: boolean,
  answersMap: Map<string, ItemAnswer>
): DataTableCol<DistributionEntry>[] {
  const mapped = baseColumns.map((col) => {
    if (col.id === "stage") {
      return { ...col, accessor: (entry: DistributionEntry) => formatStageLabel(entry.row.stage, stageMappings) };
    }
    // The submitted-at timestamp lives on the answer, not the distribution entry,
    // so inject an accessor that reads it from the answers map (renders + exports).
    if (col.id === "submittedAt") {
      return {
        ...col,
        accessor: (entry: DistributionEntry) =>
          answersMap.get(`${entry.xrayImageId}::${entry.assignedTo}`)?.submittedAt ?? null,
      };
    }
    return col;
  });
  // Checkbox column: rendered exactly when the user can act on a selection —
  // the same flag that renders the selection bar, so a checkbox never appears
  // without the button that consumes it. The accessor returns a stable empty
  // string; actual checked state is read from selectedIds inside renderCell so
  // the caller's memo doesn't re-create on every checkbox tick.
  if (!canReassignSamples) return mapped;
  const selectCol: DataTableCol<DistributionEntry> = {
    id: SELECT_COL_ID,
    label: "",
    widthFr: 3,
    alwaysVisible: true,
    accessor: () => "",
  };
  return [selectCol, ...mapped];
}

export function getVisibleReferralColumns(
  columns: DataTableCol<DistributionEntry>[],
  cfg: ColConfig,
  isAdmin: boolean
): DataTableCol<DistributionEntry>[] {
  // Reconcile the saved column order with the current column set (mirrors
  // DataTable/index.tsx's own normalizedOrder reconciliation):
  //  • keep known ids in their saved position,
  //  • prepend any missing alwaysVisible columns,
  //  • append any other column added to buildXrayColumns after this preset was
  //    saved — otherwise it would silently vanish from the referral-request
  //    preview forever for any user with a saved layout.
  const known = new Set(columns.map((column) => column.id));
  const kept = cfg.order.filter((id) => known.has(id));
  const keptSet = new Set(kept);
  const missingAlways = columns.filter((column) => column.alwaysVisible && !keptSet.has(column.id)).map((column) => column.id);
  const missingRest = columns.filter((column) => !column.alwaysVisible && !keptSet.has(column.id)).map((column) => column.id);
  const order = [...missingAlways, ...kept, ...missingRest];
  return order
    .map((id) => columns.find((column) => column.id === id))
    .filter((column): column is DataTableCol<DistributionEntry> => Boolean(column))
    .filter((column) =>
      column.id !== SELECT_COL_ID &&
      !cfg.hidden.includes(column.id) &&
      (!column.adminOnly || isAdmin)
    );
}

export function pct(n: number, d: number): number {
  return d === 0 ? 0 : Math.round((n / d) * 100);
}

// ── Reassignment request dialog (shared by every sample-choosing method) ──────

export function QueueToolbar({
  labels,
  templates,
  selectedTemplateId,
  activeTemplate,
  canSetTemplate,
  onTemplateChange,
  onReloadTemplate,
}: {
  labels: Labels;
  templates: Array<{ templateId: string; templateName: string; version: number }>;
  selectedTemplateId: string;
  activeTemplate: TemplateSchema | null;
  canSetTemplate: boolean;
  onTemplateChange: (id: string) => void;
  onReloadTemplate: () => void;
}) {
  return (
    <div className="ew-ref-queue-toolbar">
      <label className="ew-label" htmlFor="ref-tpl">
        {labels.label_template}
        <div className="ew-ref-template-control">
          {canSetTemplate ? (
            <select
              id="ref-tpl"
              className="ew-select"
              value={selectedTemplateId}
              onChange={(e) => onTemplateChange(e.target.value)}
            >
              <option value="">اختر نموذجاً...</option>
              {templates.map((t) => (
                <option key={t.templateId} value={t.templateId}>
                  {t.templateName} (v{t.version})
                </option>
              ))}
            </select>
          ) : (
            <div className="ew-template-locked" id="ref-tpl">
              {activeTemplate ? `${activeTemplate.templateName} (v${activeTemplate.version})` : "لم يتم تعيين نموذج"}
            </div>
          )}
          {selectedTemplateId && (
            <button
              type="button"
              className="ew-btn-secondary ew-btn-sm"
              title="إعادة تحميل النموذج من القرص"
              aria-label="إعادة تحميل النموذج من القرص"
              onClick={onReloadTemplate}
              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
            ><RotateCw size={14} /></button>
          )}
        </div>
      </label>
    </div>
  );
}

/**
 * The one selection bar for إسناد لموظف آخر, used by every role that may file a
 * reassignment — personal-scope employees and oversight roles alike.
 *
 * There used to be two bars: a personal `SelectionActionBar` ("إحالة المحدد",
 * manual selection only) and an oversight `BulkReassignSelectionBar` ("إعادة
 * تعيين المحدد" / "إعادة تعيين الكل المطابق للتصفية"). They opened the same
 * dialog and wrote the same request, so the split bought nothing and cost
 * three different names for one action plus an arbitrary capability gap — only
 * oversight roles could act on "everything matching the filter". One bar, one
 * name, both selection methods for everyone who holds the permission.
 *
 * Two counts sit side by side so "everything currently filtered" is never
 * conflated with "only what I've ticked". `filteredCount` is fed from
 * DataTable's `onFilteredRowsChange`, which reports the whole filtered set
 * pre-pagination, i.e. all pages — not the visible page.
 *
 * Every count on a *button* is an eligible count (see `planReassignment`):
 * the number shown is the number of samples the click will actually request.
 * The raw selection/filter totals are shown as context next to it when they
 * differ, so nothing is hidden — but the button never promises a number the
 * submit path will then quietly reduce.
 */
export function ReassignSelectionBar({
  selectedCount,
  eligibleSelectedCount,
  filteredCount,
  eligibleFilteredCount,
  onReassignSelected,
  onReassignFiltered,
  onSelectAllFiltered,
  onClear,
  canReassign = true,
  extraActions,
}: {
  /** False for a user who may not file reassignments: the bar then carries only `extraActions`. */
  canReassign?: boolean;
  /** Further bulk actions on the filtered set (bulk reopen request). */
  extraActions?: ReactNode;
  /** Rows the user has ticked, including any now-ineligible ones. */
  selectedCount: number;
  /** Of those, the ones a reassignment request can actually carry. */
  eligibleSelectedCount: number;
  /** Rows matching the active filter/search across all pages. */
  filteredCount: number;
  /** Of those, the ones a reassignment request can actually carry. */
  eligibleFilteredCount: number;
  onReassignSelected: () => void;
  onReassignFiltered: () => void;
  onSelectAllFiltered: () => void;
  onClear: () => void;
}) {
  const ar = (n: number) => n.toLocaleString("ar-SA-u-nu-latn");

  return (
    <div className="ew-selection-bar" role="region" aria-label="إجراءات إسناد العينات">
      {canReassign && <strong>{ar(selectedCount)} محددة يدوياً</strong>}
      <span>
        {ar(filteredCount)} مطابقة للتصفية/البحث الحالي (كل الصفحات)
        {canReassign && eligibleFilteredCount !== filteredCount
          ? ` — ${ar(eligibleFilteredCount)} قابلة للإسناد`
          : ""}
      </span>
      <div className="ew-selection-actions">
        {extraActions}
        {canReassign && (<>
        <button
          type="button"
          className="ew-btn-referral"
          disabled={eligibleSelectedCount === 0}
          title={
            selectedCount > eligibleSelectedCount
              ? `${ar(selectedCount - eligibleSelectedCount)} من العينات المحددة مكتملة أو مستبدلة — لا يمكن إسنادها`
              : undefined
          }
          onClick={onReassignSelected}
        >
          إسناد المحدد ({ar(eligibleSelectedCount)})
        </button>
        <button
          type="button"
          className="ew-btn-referral"
          disabled={eligibleFilteredCount === 0}
          onClick={onReassignFiltered}
        >
          إسناد الكل المطابق للتصفية ({ar(eligibleFilteredCount)})
        </button>
        <button
          type="button"
          className="ew-btn-secondary ew-btn-sm"
          onClick={onSelectAllFiltered}
          disabled={eligibleFilteredCount === 0}
        >
          تحديد الكل المطابق
        </button>
        <button
          type="button"
          className="ew-btn-secondary ew-btn-sm"
          onClick={onClear}
          disabled={selectedCount === 0}
        >
          إلغاء التحديد
        </button>
        </>)}
      </div>
    </div>
  );
}

const REASSIGN_SKIP_LABELS: Record<ReassignSkipReason, string> = {
  "not-found": "غير موجودة في التوزيع الحالي",
  "terminal-completed": "مكتملة — تحتاج إعادة فتح أولاً",
  "terminal-replaced": "مستبدلة",
  "already-assigned-to-target": "معيّنة للموظف المستهدف بالفعل",
};

/**
 * The single reassignment dialog for ALL three ways of choosing samples — one
 * sample from the inspection panel ("إسناد لموظف آخر"), a manual multi-select,
 * or every row matching the active filter. Only `state.source` and the id list
 * differ; the eligibility planning, the request that gets written, and the
 * approval it goes through are identical, so they must not be able to drift.
 */
export function ReassignModal({
  state,
  entries,
  visibleColumns,
  dateFmt,
  answersMap,
  template,
  templatesById,
  currentUser,
  busy,
  error,
  onClose,
  onConfirm,
  direct = false,
}: {
  state: Exclude<ReassignModalState, null>;
  entries: DistributionEntry[];
  /** Columns/format/answers backing the per-sample preview under each id. */
  visibleColumns: DataTableCol<DistributionEntry>[];
  dateFmt: Record<string, DateFormatMode>;
  answersMap: Map<string, ItemAnswer>;
  /** Fallback template — see `templatesById`. */
  template: TemplateSchema | null;
  /** Optional: every template actually referenced by a loaded answer, so each
   *  previewed id resolves against the template ITS OWN answer was submitted
   *  under rather than always the single active template. */
  templatesById?: ReadonlyMap<string, TemplateSchema>;
  currentUser: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (toEmployee: string, reason: string) => void;
  /** The user may approve transfers, so the request is approved in the same click. */
  direct?: boolean;
}) {
  const [toEmployee, setToEmployee] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const entriesById = useMemo(
    () => new Map(entries.map((entry) => [entry.xrayImageId, entry])),
    [entries]
  );

  const employees = readUserManagementState()
    .users.filter((u) => u.isActive && u.username !== currentUser && isAssignableSampleRole(u))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "ar"));

  // Recomputed with the SAME pure planner the submit path uses
  // (referral/planReassignment.ts) — the dialog and the actual write can never disagree
  // about what is eligible, since they share one implementation.
  const plan = useMemo(
    () => (toEmployee ? planReassignment(entries, state.xrayImageIds, toEmployee) : null),
    [entries, state.xrayImageIds, toEmployee]
  );

  const skipCounts = useMemo(() => {
    const m = new Map<ReassignSkipReason, number>();
    for (const s of plan?.skipped ?? []) m.set(s.reason, (m.get(s.reason) ?? 0) + 1);
    return [...m.entries()];
  }, [plan]);

  const fromBreakdown = useMemo(() => {
    const m = new Map<string, number>();
    for (const row of plan?.eligible ?? []) m.set(row.assignedTo, (m.get(row.assignedTo) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [plan]);

  const eligibleCount = plan?.eligible.length ?? 0;
  const canSubmit = toEmployee.trim() !== "" && reason.trim() !== "" && confirmed && eligibleCount > 0 && !busy;

  function handleSubmit(): void {
    if (!canSubmit) return;
    onConfirm(toEmployee, reason.trim());
  }

  const count = state.xrayImageIds.length.toLocaleString("ar-SA-u-nu-latn");
  const sourceLabel = state.source === "filtered"
    ? `كل العينات المطابقة للتصفية الحالية (${count})`
    : state.source === "single"
      ? "عينة واحدة من نموذج الفحص"
      : `العينات المحددة يدوياً (${count})`;

  return (
    <ModalShell variant="ew" title="إسناد لموظف آخر" subtitle={sourceLabel} onClose={onClose}>
      {/* Scroll body. `.ew-replace-modal` is a bounded flex column with
          `overflow: hidden`, so without an internal scroller a long selection
          (hundreds of sample ids, an expanded preview, a skip breakdown) simply
          got clipped and the action row below was pushed out of reach. Same
          shape as MappingSettingsModal's `{ flex: 1, overflowY: "auto" }` body.
          `minHeight: 0` is what actually lets a flex item shrink below its
          content height and scroll. */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }} data-testid="reassign-modal-scroll">
      <div className="ew-replace-reason">
        <label className="ew-field-label" htmlFor="bulk-reassign-to-emp">
          الموظف المستلم <span className="ew-required">*</span>
        </label>
        <select
          id="bulk-reassign-to-emp"
          className="ew-select"
          value={toEmployee}
          onChange={(e) => { setToEmployee(e.target.value); setConfirmed(false); }}
        >
          <option value="">اختر موظفاً...</option>
          {employees.map((u) => (
            <option key={u.username} value={u.username}>
              {u.displayName} ({u.username})
            </option>
          ))}
        </select>

        <label className="ew-field-label" htmlFor="bulk-reassign-reason" style={{ marginTop: 12 }}>
          سبب الإحالة <span className="ew-required">*</span>
        </label>
        <textarea
          id="bulk-reassign-reason"
          className="ew-input ew-textarea"
          rows={2}
          placeholder="اذكر سبب الإحالة..."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>

      <div className="ew-replace-reason" style={{ paddingTop: 8 }}>
        <details className="ew-referral-ids-summary">
          <summary>عرض معرفات العينات ({state.xrayImageIds.length.toLocaleString("ar-SA-u-nu-latn")})</summary>
          <div className="ew-referral-ids-list">
            {state.xrayImageIds.map((id) => {
              const entry = entriesById.get(id);
              const isExpanded = expandedId === id;
              return (
                <div key={id} className="ew-referral-id-item">
                  <button
                    type="button"
                    className={`dt-mono ew-referral-id-chip${isExpanded ? " active" : ""}`}
                    onClick={() => setExpandedId((current) => (current === id ? null : id))}
                    aria-expanded={isExpanded}
                    title="عرض بيانات العينة"
                  >
                    {entry ? displayXrayImageId(entry) : id}
                  </button>
                  {isExpanded && entry ? (
                    <ReferralSamplePreview
                      entry={entry}
                      visibleColumns={visibleColumns}
                      dateFmt={dateFmt}
                      answersMap={answersMap}
                      template={template}
                      templatesById={templatesById}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </details>
      </div>

      {toEmployee && plan && (
        <div className="ew-replace-reason" style={{ paddingTop: 4 }}>
          {/* One plain-text node (no nested <strong>) so the exact wording is
             reliably matchable in tests without a custom textContent matcher. */}
          <p>{direct
            ? `سيتم إرسال طلب إحالة ${eligibleCount.toLocaleString("ar-SA-u-nu-latn")} عينة إلى ${toEmployee} واعتماده فوراً — تنتقل العينات مباشرة.`
            : `سيتم إرسال طلب إحالة ${eligibleCount.toLocaleString("ar-SA-u-nu-latn")} عينة إلى ${toEmployee} — بانتظار الاعتماد.`}</p>
          {fromBreakdown.length > 1 && (
            <p style={{ fontSize: 12, opacity: 0.8, margin: "4px 0 0" }}>
              {`سيُنشأ طلب منفصل لكل موظف مصدر (${fromBreakdown.length.toLocaleString("ar-SA-u-nu-latn")} طلبات) ليعتمدها المشرف كلٌّ على حدة.`}
            </p>
          )}
          {fromBreakdown.length > 0 && (
            <ul className="ew-referral-ids-list" style={{ listStyle: "none", padding: 0, margin: "6px 0" }}>
              {fromBreakdown.map(([from, count]) => (
                <li key={from}>
                  من: <strong>{from}</strong> — {count.toLocaleString("ar-SA-u-nu-latn")}
                </li>
              ))}
            </ul>
          )}
          {skipCounts.length > 0 && (
            <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 8, padding: "8px 12px", background: "var(--c-warning-bg)", border: "1px solid var(--c-warning-border)", borderRadius: 8, fontSize: 12, color: "var(--c-warning)" }}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <div>لن يتم تضمين {plan.skipped.length.toLocaleString("ar-SA-u-nu-latn")} عينة:</div>
                <ul style={{ margin: "4px 0 0", paddingInlineStart: 18 }}>
                  {skipCounts.map(([reasonKey, count]) => (
                    <li key={reasonKey}>
                      {REASSIGN_SKIP_LABELS[reasonKey]} — {count.toLocaleString("ar-SA-u-nu-latn")}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {eligibleCount === 0 && (
            <p className="ew-replace-error" role="alert">لا توجد عينات صالحة للإحالة ضمن هذا الاختيار.</p>
          )}
          <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={eligibleCount === 0}
            />
            أؤكد مراجعة الملخص أعلاه ورغبتي بإرسال طلب الإحالة
          </label>
        </div>
      )}

      {error ? (
        <div className="ew-replace-reason" style={{ paddingTop: 0 }}>
          <p className="ew-replace-error" role="alert">{error}</p>
        </div>
      ) : null}
      </div>

      <div className="ew-replace-reason" style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingBottom: 16 }}>
        <button type="button" className="ew-btn-secondary" onClick={onClose}>إلغاء</button>
        <button
          type="button"
          className="ew-btn-primary"
          disabled={!canSubmit}
          onClick={handleSubmit}
        >
          {busy ? "جاري الإرسال..." : error ? "إعادة المحاولة" : "إرسال طلب الإحالة"}
        </button>
      </div>
    </ModalShell>
  );
}

export function SampleDetailPanel({
  entry,
  template,
  savedAnswer,
  readonly,
  onClose,
  onSave,
  onReplace,
  onReassign,
  onReopen,
  onRequestReopen,
  onDraftDirty,
  draftKey,
  legacyDraftKey,
  onPrevSample,
  onNextSample,
  hasPrevSample,
  hasNextSample,
}: {
  entry: DistributionEntry;
  template: TemplateSchema | null;
  savedAnswer: ItemAnswer | null;
  readonly: boolean;
  onClose: () => void;
  onSave: (ans: FieldAnswer[]) => Promise<AnswerSaveOutcome | void>;
  onReplace?: (entry: DistributionEntry) => void;
  onReassign?: (entry: DistributionEntry) => void;
  onReopen?: (reason: string) => void;
  onRequestReopen?: (reason: string) => void;
  /** Forwarded straight through — see InspectionPanel's own docblock. */
  onDraftDirty?: () => void;
  /**
   * Previous/next sample navigation, forwarded straight through. The `key`
   * below is what makes the handoff's "reset the panel to phase 1 on switch"
   * requirement automatic: an accepted switch changes `entry.xrayImageId`, the
   * panel remounts, and its phase/answer state is seeded fresh. That same key
   * is why the caller must guard an unsaved draft BEFORE calling these — a
   * remount is exactly what destroys typed-but-unsaved input.
   */
  onPrevSample?: () => void;
  onNextSample?: () => void;
  hasPrevSample?: boolean;
  hasNextSample?: boolean;
  /** Forwarded straight through — see InspectionPanel's own docblock. */
  draftKey?: string;
  /** Forwarded straight through — see InspectionPanel's own docblock (A1 fix round 1). */
  legacyDraftKey?: string | null;
}) {
  return (
    <InspectionPanel
      key={entry.xrayImageId}
      entry={entry}
      template={template}
      savedAnswer={savedAnswer}
      readonly={readonly}
      onClose={onClose}
      onSave={onSave}
      onReplace={onReplace}
      onReassign={onReassign}
      onReopen={onReopen}
      onRequestReopen={onRequestReopen}
      onDraftDirty={onDraftDirty}
      draftKey={draftKey}
      legacyDraftKey={legacyDraftKey}
      onPrevSample={onPrevSample}
      onNextSample={onNextSample}
      hasPrevSample={hasPrevSample}
      hasNextSample={hasNextSample}
    />
  );
}

export function ReferralSamplePreview({
  entry,
  visibleColumns,
  dateFmt,
  answersMap,
  template,
  templatesById,
}: {
  entry: DistributionEntry;
  visibleColumns: DataTableCol<DistributionEntry>[];
  dateFmt: Record<string, DateFormatMode>;
  answersMap: Map<string, ItemAnswer>;
  template: TemplateSchema | null;
  templatesById?: ReadonlyMap<string, TemplateSchema>;
}) {
  const L = useLabels();
  const hijriDates = useHijriDates();
  return (
    <div className="ew-referral-sample-preview">
      {visibleColumns.map((column) => (
        <div key={column.id} className="ew-referral-sample-field">
          <span>{column.label}</span>
          <strong>{getReferralPreviewValue(entry, column, dateFmt, answersMap, template, L, templatesById, hijriDates)}</strong>
        </div>
      ))}
    </div>
  );
}

export function getReferralPreviewValue(
  entry: DistributionEntry,
  column: DataTableCol<DistributionEntry>,
  dateFmt: Record<string, DateFormatMode>,
  answersMap: Map<string, ItemAnswer>,
  template: TemplateSchema | null,
  labels: Labels,
  templatesById?: ReadonlyMap<string, TemplateSchema>,
  hijriDates = false
): string {
  if (column.id === "answerStatus") {
    const answer = answersMap.get(`${entry.xrayImageId}::${entry.assignedTo}`);
    const rowTemplate = answer && templatesById ? resolveTemplateForAnswer(answer, templatesById, template) : template;
    return answerStatusLabel(displayAnswerState(entry.status, answer, rowTemplate), labels);
  }

  const raw = column.accessor(entry);
  if (!raw) return labels.value_empty;
  if (column.isDate || looksLikeDate(raw)) {
    return formatDate(raw, resolveDateFormat(column.id, dateFmt[column.id], hijriDates));
  }
  return raw;
}

// ── StatusBadge ───────────────────────────────────────────────────────────────

/**
 * A submitted "لا يوجد صورة" answer is real work done — the template makes
 * it a valid, complete submission — but it is not a finished inspection:
 * there is nothing to inspect until an image turns up. It renders as
 * `status_on_hold` ("معلق"), distinct from both a real completion and an
 * untouched assignment.
 */
export function StatusBadge({
  answer,
  entryStatus,
  template,
  labels,
  unsynced = false,
}: {
  answer?: ItemAnswer;
  entryStatus: string;
  template: TemplateSchema | null;
  labels: Labels;
  /** Submitted on this device but not yet written to the share (outbox). */
  unsynced?: boolean;
}) {
  if (entryStatus === "replaced")
    return <span className="ew-status-badge" style={{ background: "#f1f5f9", color: "#64748b" }}>{labels.status_replaced}</span>;
  if (answer?.status === "submitted" && unsynced) {
    return <span className="ew-status-badge ew-badge-saving" title={labels.status_saving_title}>{labels.status_saving}</span>;
  }
  const state = displayAnswerState(entryStatus, answer, template);
  if (state === "replaced") return null;
  return <span className={`ew-status-badge ${ANSWER_STATUS_BADGE_CLASS[state]}`}>{answerStatusLabel(state, labels)}</span>;
}

export function ReferralStatsStrip({
  stats,
  quota,
  username,
  scope = "own",
  scopeEmployeeName = "",
  caseFilter = "all",
  certScan = "any",
}: {
  stats: PersonalStats;
  quota: PersonalQuota;
  username: string;
  /**
   * Whose numbers `stats` actually describes. An oversight user switched to the
   * "الكل" view feeds this strip the WHOLE workspace's entries, narrowed by the
   * active case chip (see `computePersonalStats` in XrayReferrals.tsx), so
   * labelling it "إحصائياتي" there misattributed every figure to the current
   * user. Defaults to "own", which is what a personal-scope user always sees.
   *
   * "employee" is the third case the scope picker introduced: the figures belong
   * to one NAMED other employee. It is neither "own" nor "all" — reusing either
   * would attribute another person's workload to the reader or to the whole
   * workspace — so it names its subject via `scopeEmployeeName`.
   */
  scope?: "own" | "all" | "employee";
  /** Display name behind the figures when `scope` is "employee". */
  scopeEmployeeName?: string;
  /** The active case chip; the title names it so the reader knows the figures are narrowed. */
  caseFilter?: CaseFilter;
  /** The active CertScan chip (C2); the title names it too — the figures are narrowed by it. */
  certScan?: CertScanFilter;
}) {
  const isAllScope = scope === "all";
  // True whenever the figures are NOT the reader's own — the quota caveat and
  // the "these are not your numbers" wording apply to both foreign scopes.
  const isForeignScope = scope !== "own";
  const L = useLabels();
  const named = (key: string): string => key.replace("{name}", scopeEmployeeName);
  const caseSuffix =
    caseFilter === "risk-targeted"
      ? L.ew_stats_case_suffix.replace("{filter}", L.ew_stats_case_risk_targeted)
      : caseFilter === "adhoc"
        ? L.ew_stats_case_suffix.replace("{filter}", L.ew_stats_case_adhoc)
        : "";
  const certScanSuffix =
    certScan === "any"
      ? ""
      : L.ew_stats_case_suffix.replace(
          "{filter}",
          certScan === "certscan" ? L.certscan_filter_certscan : L.certscan_filter_noncertscan
        );
  const doneToday = stats.completedToday.toLocaleString("ar-SA-u-nu-latn");
  // Compared against the quota only when both describe the reader: a team or
  // other-employee count over the reader's own quota would be meaningless.
  const doneTodayTitle = quota && !isForeignScope
    ? L.ew_done_today_tile_title
        .replace("{done}", doneToday)
        .replace("{daily}", quota.dailyQuota.toLocaleString("ar-SA-u-nu-latn"))
    : L.ew_done_today_tile_title_plain.replace("{done}", doneToday);
  const statsItems: { label: string; value: string; tone: string; title?: string }[] = [
    // The daily quota is always the CURRENT user's own frozen quota, never a
    // workspace aggregate, so it is disambiguated rather than relabelled when
    // the surrounding figures switch to workspace scope.
    {
      label: isForeignScope ? L.ew_quota_tile_label_mine : L.ew_quota_tile_label,
      value: quota ? quota.dailyQuota.toLocaleString("ar-SA-u-nu-latn") : "—",
      tone: "quota",
    },
    { label: L.ew_done_today_tile_label, value: doneToday, tone: "done", title: doneTodayTitle },
    { label: "الإجمالي", value: stats.assigned.toLocaleString("ar-SA-u-nu-latn"), tone: "total" },
    { label: "مكتملة", value: stats.submitted.toLocaleString("ar-SA-u-nu-latn"), tone: "done" },
    { label: "معلقة", value: stats.onHold.toLocaleString("ar-SA-u-nu-latn"), tone: "hold" },
    { label: "لم تبدأ", value: stats.notStarted.toLocaleString("ar-SA-u-nu-latn"), tone: "pending" },
    // Only when there is something to report: an answer still in this browser.
    ...(stats.unsent > 0
      ? [{ label: L.ew_unsent_tile_label, value: stats.unsent.toLocaleString("ar-SA-u-nu-latn"), tone: "hold", title: L.ew_unsent_tile_title }]
      : []),
    { label: "المستبدلة \\ المحالة", value: stats.replaced.toLocaleString("ar-SA-u-nu-latn"), tone: "replaced" },
    { label: "نسبة الإنجاز", value: `${stats.completionPct}%`, tone: "done" },
  ];
  // C3: `daysRemaining` is the frozen working-day window (Sun–Thu), not a
  // countdown — hence «أيام العمل», not «الأيام المتبقية».
  const quotaTitle = quota
    ? L.ew_quota_tile_title
        .replace("{daily}", quota.dailyQuota.toLocaleString("ar-SA-u-nu-latn"))
        .replace("{total}", quota.sampleCount.toLocaleString("ar-SA-u-nu-latn"))
        .replace("{days}", quota.daysRemaining.toLocaleString("ar-SA-u-nu-latn"))
    : L.ew_quota_tile_title_none;

  return (
    <section
      className="ew-ref-stats"
      aria-label={
        scope === "employee"
          ? named(L.ew_queue_stats_employee_aria)
          : isAllScope ? "إحصائيات جميع الموظفين" : "إحصائياتي"
      }
    >
      <div className="ew-ref-stats-title" title={quotaTitle}>
        <strong>
          {scope === "employee"
            ? named(L.ew_queue_stats_employee_title)
            : isAllScope ? "متابعة العمل — جميع الموظفين" : "متابعة العمل"}
          {caseSuffix}{certScanSuffix}
        </strong>
      </div>

      <div className="ew-ref-stats-inline">
        {statsItems.map((item) => (
          <span key={item.label} className={`ew-ref-stat-token ew-ref-stat-token--${item.tone}`} title={item.title}>
            <em>{item.label}</em>
            <strong>{item.value}</strong>
          </span>
        ))}
      </div>

      <div
        className="ew-ref-progress"
        title={
          scope === "employee"
            ? named(L.ew_queue_stats_employee_scope)
            : isAllScope ? "نطاق العرض: جميع الموظفين" : `المستخدم: ${username}`
        }
      >
        <div className="ew-ref-progress-track" aria-hidden="true">
          <div
            className="ew-ref-progress-fill"
            style={{ width: `${stats.completionPct}%` }}
          />
        </div>
      </div>
    </section>
  );
}

export function isStudyCompleted(
  entry: DistributionEntry,
  answersMap: Map<string, ItemAnswer>
): boolean {
  if (entry.status === "completed") return true;
  return answersMap.get(`${entry.xrayImageId}::${entry.assignedTo}`)?.status === "submitted";
}

/**
 * Whether a row may be painted completed (green). A submission still queued in
 * this browser's outbox (`unsyncedKeys`, `${xrayImageId}::${assignee}`) is not:
 * nobody else can see it yet, and a green row told employees their work was
 * recorded while the admin found the case unanswered.
 */
export function isCompletedOnShare(
  entry: DistributionEntry,
  answersMap: Map<string, ItemAnswer>,
  unsyncedKeys: ReadonlySet<string>
): boolean {
  if (entry.status === "completed") return true;
  return isStudyCompleted(entry, answersMap) && !unsyncedKeys.has(`${entry.xrayImageId}::${entry.assignedTo}`);
}

/**
 * A submitted "لا يوجد صورة" answer, and not (yet) a supervisor-finalized
 * completion. `entry.status === "completed"` always wins over the answer
 * content — a supervisor who manually closed the row out is a real, final
 * decision that a stale "لا يوجد صورة" answer must not override.
 */
export function isOnHoldEntry(
  entry: DistributionEntry,
  answersMap: Map<string, ItemAnswer>,
  template: TemplateSchema | null,
  templatesById?: ReadonlyMap<string, TemplateSchema>
): boolean {
  if (entry.status === "completed") return false;
  const answer = answersMap.get(`${entry.xrayImageId}::${entry.assignedTo}`);
  const rowTemplate = templatesById ? resolveTemplateForAnswer(answer, templatesById, template) : template;
  return isNoImageSubmission(answer, rowTemplate);
}

/**
 * Who may type into the inspection panel for the row it is currently showing,
 * and what the reader must be told when they may not.
 *
 * The panel used to be flatly read-only on anyone else's row. The
 * `answer-on-behalf` feature opens that up, but under one hard rule: a foreign
 * row is editable ONLY while it is still unanswered. An answer its owner has
 * already submitted must never be overwritten from this path — the way to
 * correct one is «إعادة فتح الإجابة», which leaves an auditable trail. "Already
 * answered" is `isStudyCompleted` above, the same test the queue itself uses,
 * so the panel and the row colouring can never disagree about it.
 *
 * The reader's OWN row is untouched by all of this: they may still revisit and
 * re-save their own answer exactly as before, answered or not. Only answering
 * for someone else carries the unanswered restriction.
 *
 * Every blocked case names its reason. A read-only form with no explanation is
 * the failure this replaces — the reader could not tell "you lack the feature"
 * from "this one is already done" from "the app is broken".
 */
export type PanelAuthoring = {
  readonly: boolean;
  /** The assignee whose file the answer will be filed under, when the reader is
   *  authoring for someone else; null for an ordinary self-answer. */
  onBehalfOf: string | null;
  reason: "on-behalf" | "locked-answered" | "locked-no-permission" | "undistributed" | null;
};

export function resolvePanelAuthoring(input: {
  /** Null when no row is open — answers "read-only, say nothing". */
  entry: DistributionEntry | null;
  username: string;
  answersMap: Map<string, ItemAnswer>;
  canSubmitAnswers: boolean;
  canAnswerOnBehalf: boolean;
}): PanelAuthoring {
  const { entry, username, answersMap, canSubmitAnswers, canAnswerOnBehalf } = input;
  if (!entry) return { readonly: true, onBehalfOf: null, reason: null };
  // A sample row nobody has been given yet: shown, never answered from here.
  if (isUndistributedEntry(entry)) return { readonly: true, onBehalfOf: null, reason: "undistributed" };
  if (entry.assignedTo === username) {
    return { readonly: !canSubmitAnswers, onBehalfOf: null, reason: null };
  }
  if (!canSubmitAnswers || !canAnswerOnBehalf) {
    return { readonly: true, onBehalfOf: null, reason: "locked-no-permission" };
  }
  if (isStudyCompleted(entry, answersMap)) {
    return { readonly: true, onBehalfOf: null, reason: "locked-answered" };
  }
  return { readonly: false, onBehalfOf: entry.assignedTo, reason: "on-behalf" };
}

/** The one-line explanation above the panel for a `PanelAuthoring.reason`. */
export function PanelAuthoringNotice({
  authoring,
  assignee,
}: {
  authoring: PanelAuthoring;
  /** Display name (or username) of the row's assignee. */
  assignee: string;
}) {
  const L = useLabels();
  if (authoring.reason === null) return null;
  const text = {
    "on-behalf": L.ew_panel_on_behalf_notice,
    "locked-answered": L.ew_panel_locked_answered,
    "locked-no-permission": L.ew_panel_locked_no_permission,
    undistributed: L.ew_panel_undistributed,
  }[authoring.reason];
  return (
    <p
      className={authoring.reason === "on-behalf" ? "ew-msg-info" : "ew-msg-warn"}
      role="status"
    >
      {text.replace("{name}", assignee)}
    </p>
  );
}


export function ReplacementDialog({
  state,
  stageMappings,
  error,
  busy,
  onClose,
  onSelect,
}: {
  state: Exclude<ReplacementDialogState, null>;
  stageMappings?: StageAliasMappings;
  error: string | null;
  busy: boolean;
  onClose: () => void;
  onSelect: (row: ReplacementIndexRow, reason: string, fromRecommended: boolean) => void;
}) {
  const [tab, setTab] = useState<"recommended" | "all">(
    state.recommended.length > 0 ? "recommended" : "all"
  );
  const [reason, setReason] = useState("");
  const [page, setPage] = useState(1);
  const hijriDates = useHijriDates();
  const rows = tab === "recommended" ? state.recommended : state.all;
  const safePage = clampPage(page, rows.length);
  const pagedRows = pageSlice(rows, safePage);
  const stageLabel = formatStageLabel(state.entry.row.stage, stageMappings);
  const reasonTrimmed = reason.trim();
  const canSelect = reasonTrimmed.length > 0;
  const isRecommended = tab === "recommended";

  return (
    <ModalShell
      variant="ew"
      title="استبدال العينة"
      subtitle={`${displayXrayImageId(state.entry)} · ${stageLabel} · ${state.entry.row.portName ?? "—"}`}
      onClose={onClose}
    >
      <div className="ew-replace-reason">
        <label className="ew-field-label" htmlFor="replace-reason">
          سبب الاستبدال <span className="ew-required">*</span>
        </label>
        <textarea
          id="replace-reason"
          className="ew-input ew-textarea"
          rows={3}
          placeholder="اذكر سبب طلب الاستبدال..."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {!canSelect && (
          <p className="ew-replace-reason-hint">يجب إدخال سبب الاستبدال قبل اختيار البديل.</p>
        )}
        {error ? (
          <p className="ew-replace-error" role="alert">{error}</p>
        ) : null}
      </div>

      <div className="ew-replace-tabs">
        <button
          type="button"
          className={tab === "recommended" ? "active" : ""}
          onClick={() => { setTab("recommended"); setPage(1); }}
        >
          الموصى بها ({state.recommended.length})
        </button>
        <button
          type="button"
          className={tab === "all" ? "active" : ""}
          onClick={() => { setTab("all"); setPage(1); }}
        >
          كل البدائل ({state.all.length})
        </button>
      </div>

      {!isRecommended && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "0 0 10px", padding: "8px 12px", background: "var(--c-warning-bg)", border: "1px solid var(--c-warning-border)", borderRadius: 8, fontSize: 12, color: "var(--c-warning)" }}>
          <AlertTriangle size={14} style={{ flexShrink: 0 }} /> الاستبدال من هذه القائمة يحتاج موافقة المشرف — سيُرسل كطلب معلق في اعتماد الطلبات.
        </div>
      )}

      {rows.length === 0 ? (
        <div className="ew-replace-empty">
          لا توجد بدائل غير معينة في {tab === "recommended" ? "نفس المنفذ والمستوى" : "نفس المستوى"}.
        </div>
      ) : (
        <div className="ew-replace-list">
          {pagedRows.map((row) => (
            <article key={row.xrayImageId} className="ew-replace-row">
              <div>
                <strong>{row.xrayImageId}</strong>
                <span>
                  {row.portName ?? "—"} · {formatStageLabel(row.stage, stageMappings)}
                </span>
                <span>
                  {row.xrayEntryDate ? formatDate(row.xrayEntryDate, resolveDateFormat("xrayEntryDate", "date", hijriDates)) : "—"} ·{" "}
                  {row.plateOrContainerNumber ?? "—"}
                </span>
              </div>
              <button
                type="button"
                className={isRecommended ? "ew-btn-primary" : "ew-btn-warning"}
                disabled={!canSelect || busy}
                title={canSelect ? undefined : "أدخل سبب الاستبدال أولاً"}
                onClick={() => onSelect(row, reasonTrimmed, isRecommended)}
              >
                {busy ? "جاري التنفيذ..." : isRecommended ? "اختيار" : "طلب استبدال"}
              </button>
            </article>
          ))}
        </div>
      )}
      <Pagination page={safePage} totalItems={rows.length} onPageChange={setPage} itemLabel="بديل" />
    </ModalShell>
  );
}

// ── Queue segmented controls (above the table) ──────────────────────────────

/**
 * The OVERSIGHT scope picker — "whose queue am I looking at?".
 *
 * Replaces the old two-button «الكل» / «المحالة لي» switcher. That control could
 * only say "mine" or "everyone", but the job it exists for is to open ONE named
 * employee's queue — someone on leave with hundreds of unfinished samples — and
 * act on it. A `<select>` rather than a chip row because this queue's toolbar is
 * `flex-wrap: nowrap; overflow-x: auto` (XrayReferrals.css): one chip per
 * employee overflows it the moment the workspace has more than a handful. The
 * case-filter chips below stay chips — they are a fixed set of three.
 *
 * Still rendered only when `canSeeAll`: an ordinary employee's queue is already
 * scoped to them, and offering them a picker would force the full workspace read
 * their mirror fast path exists to avoid.
 */
export const QUEUE_SCOPE_ALL = "__all__";

export type QueueScopeOption = {
  username: string;
  displayName: string;
  /** Rows this employee holds in the CURRENT month's loaded queue. */
  count: number;
  isSelf: boolean;
};

/**
 * The picker's option list: the assignable roster UNION everyone who actually
 * holds a row.
 *
 * Neither source alone is right. The roster alone silently loses the employee
 * whose account was deactivated while their queue still holds work — precisely
 * the "on leave with 500 unfinished samples" case this control was asked for.
 * `entries` alone hides an active employee with zero rows, so a supervisor
 * checking "does X have anything?" would find no option at all and could not
 * tell "nothing assigned" from "not offered". The union answers both, and the
 * per-option count (taken from `entries`) makes the difference visible before
 * the switch. The current user is always present, marked as themselves — unlike
 * ReassignModal's roster, which excludes them because you cannot reassign work
 * to yourself; here your own queue is the DEFAULT thing to look at.
 *
 * Falls back to the raw username as a display name for anyone the roster does
 * not know, so an unknown assignee is still reachable rather than unnamed.
 */
export function buildQueueScopeOptions(
  entries: DistributionEntry[],
  currentUser: string
): QueueScopeOption[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.assignedTo, (counts.get(entry.assignedTo) ?? 0) + 1);
  }
  const names = new Map<string, string>();
  for (const user of readUserManagementState().users) {
    if (user.isActive && isAssignableSampleRole(user)) names.set(user.username, user.displayName);
  }
  if (currentUser) names.set(currentUser, names.get(currentUser) ?? currentUser);
  for (const assignee of counts.keys()) {
    if (assignee && !names.has(assignee)) names.set(assignee, assignee);
  }
  return [...names.entries()]
    .map(([username, displayName]) => ({
      username,
      displayName,
      count: counts.get(username) ?? 0,
      isSelf: username === currentUser,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "ar"));
}

export function QueueScopePicker({
  value,
  options,
  totalCount,
  onChange,
}: {
  /** A username, or `QUEUE_SCOPE_ALL`. */
  value: string;
  options: QueueScopeOption[];
  /** Rows in the unscoped queue — the count shown against «الكل». */
  totalCount: number;
  onChange: (next: string) => void;
}) {
  const L = useLabels();
  return (
    <select
      className="ew-select ew-queue-scope-select"
      aria-label={L.ew_queue_scope_label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value={QUEUE_SCOPE_ALL}>
        {L.ew_queue_scope_all.replace("{count}", String(totalCount))}
      </option>
      {options.map((option) => (
        <option key={option.username} value={option.username}>
          {(option.isSelf ? L.ew_queue_scope_option_self : L.ew_queue_scope_option)
            .replace("{name}", option.displayName)
            .replace("{count}", String(option.count))}
        </option>
      ))}
    </select>
  );
}

/**
 * The queue toolbar's right-side controls: the «هجري / ميلادي» date switch
 * (every role) and `QueueScopePicker` (oversight only). Extracted purely to
 * keep `XrayReferrals`'s render under `check:complexity`'s function line budget.
 */
export function XrQueueToolbarExtras({
  canSeeAll, scopeEmployee, scopeOptions, totalCount, onChangeScope,
}: {
  canSeeAll: boolean;
  scopeEmployee: string;
  scopeOptions: QueueScopeOption[];
  totalCount: number;
  onChangeScope: (next: string) => void;
}) {
  return (
    <>
      <HijriDateToggle />
      {canSeeAll && (
        <QueueScopePicker
          value={scopeEmployee}
          options={scopeOptions}
          totalCount={totalCount}
          // Selection is DELIBERATELY not cleared here: ids already persist across
          // case-filter changes and silent refreshes, are re-validated against
          // entriesById before anything is submitted, and reaching across employees
          // is the whole point of the bulk-reassign flow.
          onChange={onChangeScope}
        />
      )}
    </>
  );
}

/**
 * «جميع الحالات» / «مستهدف المؤشر» / «حالات استثنائية» — the case filter.
 *
 * Deliberately NOT gated on `canSeeAll`, unlike the scope switcher above: an
 * ordinary employee is the primary user of this control — the owner's stated
 * goal is that they can "identify and reach" the targeted and the exceptional
 * cases in their own queue.
 *
 * Each chip carries its count, which is what makes the control scannable
 * BEFORE it is clicked. Counts come from `countCaseFilters` over the same
 * scope-filtered set the chips then narrow, so a chip that says 7 always opens
 * onto exactly 7 rows. The three buckets overlap by design (an ad-hoc row can
 * also be engine-targeted), so they do not sum to «جميع الحالات».
 *
 * Markup mirrors `.ew-view-switcher` / `.ew-view-seg` above so it reads as one
 * native control family; `aria-pressed` states each chip's own on/off, which a
 * `role="group"` of plain buttons otherwise leaves unannounced.
 */
export function CaseFilterSwitcher({
  value,
  counts,
  onChange,
}: {
  value: CaseFilter;
  counts: CaseFilterCounts;
  onChange: (next: CaseFilter) => void;
}) {
  const L = useLabels();
  const chipLabel: Record<CaseFilter, string> = {
    all: L.ew_case_filter_all,
    "risk-targeted": L.ew_case_filter_risk_targeted,
    adhoc: L.ew_case_filter_adhoc,
  };
  return (
    <div className="ew-view-switcher ew-case-filter" role="group" aria-label={L.ew_case_filter_aria}>
      {CASE_FILTERS.filter((id) => isCaseFilterAvailable(id, counts)).map((id) => (
        <button
          key={id}
          type="button"
          className={`ew-view-seg${value === id ? " active" : ""}`}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
        >
          {chipLabel[id]}
          <span className="ew-case-filter-count">{counts[id]}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The queue's two chip groups side by side (C2): the case chips, then the
 * CertScan chips, which filter what the case chip already narrowed. Takes the
 * whole `useCaseFilter` state so the call site in XrayReferrals.tsx stays one
 * line (that component is at its max-lines-per-function budget).
 */
export function CaseFilterBar({ state }: { state: CaseFilterState }) {
  return (
    <>
      <CaseFilterSwitcher value={state.value} counts={state.counts} onChange={state.setValue} />
      {state.value === "adhoc" && state.importOptions.length > 0 && <AdhocImportPicker state={state} />}
      <CertScanFilterChips
        value={state.certScan}
        counts={state.certScanCounts}
        onChange={state.setCertScan}
        groupClassName="ew-view-switcher ew-case-filter"
        chipClassName="ew-view-seg"
        countClassName="ew-case-filter-count"
      />
      <StudyFilterChips value={state.study} counts={state.studyCounts} onChange={state.setStudy} />
    </>
  );
}

/** Narrows «حالات استثنائية» to one exceptional file — an isolated import has no month to pick. */
function AdhocImportPicker({ state }: { state: CaseFilterState }) {
  const L = useLabels();
  const total = state.importOptions.reduce((sum, o) => sum + o.count, 0);
  return (
    <label className="ew-adhoc-import-picker">
      <span>{L.ew_adhoc_import_picker_label}</span>
      <select value={state.importId} onChange={(event) => state.setImportId(event.target.value)}>
        <option value="">{L.ew_adhoc_import_picker_all.replace("{count}", String(total))}</option>
        {state.importOptions.map((o) => (
          <option key={o.importId} value={o.importId}>{`${o.fileName} (${o.count})`}</option>
        ))}
      </select>
    </label>
  );
}

function StudyFilterChips({
  value,
  counts,
  onChange,
}: {
  value: StudyFilter;
  counts: StudyFilterCounts;
  onChange: (next: StudyFilter) => void;
}) {
  const L = useLabels();
  const chipLabel: Record<StudyFilter, string> = {
    all: L.ew_study_filter_all,
    studied: L.ew_study_filter_studied,
    unstudied: L.ew_study_filter_unstudied,
  };
  return (
    <div className="ew-view-switcher ew-case-filter" role="group" aria-label={L.ew_study_filter_aria}>
      {STUDY_FILTERS.map((id) => (
        <button
          key={id}
          type="button"
          className={`ew-view-seg${value === id ? " active" : ""}`}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
        >
          {chipLabel[id]}
          <span className="ew-case-filter-count">{counts[id]}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The queue workspace shell: the stats strip, the two status notices, and the
 * table itself.
 *
 * Extracted from `XrayReferrals`'s render for the `max-lines-per-function`
 * budget (see `columnPreset.ts`'s header for why that budget is respected by
 * extraction rather than raised). It is purely presentational — every value it
 * shows is computed by the caller and passed in — so it is also the cheapest
 * part of that render to lift out: nothing here can change queue behaviour.
 */
export function ReferralWorkspaceShell({
  stats,
  quota,
  username,
  scope,
  scopeEmployeeName,
  showingRetainedDraft,
  caseFilter,
  labels: L,
  table,
}: {
  stats: PersonalStats;
  quota: PersonalQuota;
  username: string;
  scope: "own" | "all" | "employee";
  scopeEmployeeName: string;
  showingRetainedDraft: boolean;
  /** The queue's chip state: both chips narrow the stats strip and the empty notice. */
  caseFilter: CaseFilterState;
  labels: Labels;
  table: React.ReactNode;
}) {
  return (
    <div className="ew-ref-workspace">
      <ReferralStatsStrip
        stats={stats}
        quota={quota}
        username={username}
        scope={scope}
        scopeEmployeeName={scopeEmployeeName}
        caseFilter={caseFilter.value}
        certScan={caseFilter.certScan}
      />
      {showingRetainedDraft && (
        <p className="ew-msg-warn" role="status">{L.ew_draft_retained_notice}</p>
      )}
      {/* A chip that filters everything out leaves DataTable with zero `rows`,
          and its own "no results" row only fires when rows exist and the COLUMN
          filters emptied them — so without this the reader would get a bare
          header and no explanation. */}
      {caseFilter.entries.length === 0 && caseFilter.counts.all > 0 && (
        <p className="ew-case-filter-empty" role="status">
          {caseFilter.certScan === "any" ? L.ew_case_filter_empty : L.ew_case_filter_empty_certscan}
        </p>
      )}
      {table}
    </div>
  );
}
