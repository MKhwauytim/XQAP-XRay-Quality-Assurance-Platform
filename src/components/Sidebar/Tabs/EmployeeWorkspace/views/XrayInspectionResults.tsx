import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarOff, RotateCw, StickyNote } from "lucide-react";
import { readSession } from "../../../../../auth/authSession";
import { usePermissions } from "../../../../../auth/usePermissions";
import { userDisplayName } from "../../../../../auth/userManagement";
import { recordAction } from "../../../../../data/audit/actionLog";
import { PageHeader } from "../../../../../components/PageHeader/PageHeader";
import { logError, logRejection } from "../../../../../data/storage/errorLogger";
import { EmptyState, ErrorState, LoadingState } from "../../../../../components/StateViews/StateViews";
import DataTable, {
  type CellMeta,
  type ColConfig,
  type DataTableCol,
} from "../../../../../components/DataTable";
import {
  formatDate,
  looksLikeDate,
  type DateFormatMode,
} from "../../../../../components/DataTable/utils";
import {
  loadAllEmployeeFiles,
  loadEmployeeAnswers,
  setItemQualityNote,
} from "../../../../../data/answers/answerStorage";
import { backfillMirrorFromDisk } from "../../../../../data/answers/answerLocalMirror";
import { usePendingAnswerCount } from "../../../../../data/answers/usePendingAnswerCount";
import type { ItemAnswer } from "../../../../../data/answers/answerTypes";
import { reopenSubmittedAnswer } from "../../../../../data/answers/reopenAnswer";
import {
  loadDistributionLogForRead,
  loadOrDeriveDistributionCurrentStrictForRead,
  readDistributionLogStamp,
} from "../../../../../data/distribution/distributionStorage";
import type { DistributionEntry, DistributionEvent } from "../../../../../data/distribution/distributionTypes";
import {
  loadReferralLog,
  loadReplacementLog,
} from "../../../../../data/referral/referralStorage";
import type { ReferralRequest, ReplacementRequest } from "../../../../../data/referral/referralTypes";
import { loadAdminBrowsePreset, loadUserBrowsePreset } from "../../../../../data/preferences/browsePresetStorage";
import { resolveReferralColumnPreset } from "./XrayReferrals/columnPreset";
import { useColumnPreset } from "../../../../../data/preferences/useColumnPreset";
import {
  notifyLocalDataChange,
  subscribeToDataChange,
  type DataRefreshFamily,
} from "../../../../../data/workspace/dataRefreshSignal";
import { loadSampleMaster } from "../../../../../data/sampling/sampleStorage";
import { isMirrorTrustedForEvents, loadEmployeeSampleMirror } from "../../../../../data/samples/sampleMirrorStorage";
import {
  displayXrayImageId,
  adhocFileOf,
  loadAdhocAnswerItems,
  loadAdhocEntriesForEmployeeView,
  monthFolderForEntry,
  type AdhocDistributionEntry,
} from "../../../../../data/adhocImport/adhocImportEmployeeView";
import { loadTemplate } from "../../../../../data/templates/templateStorage";
import { loadInspectionTemplateSelection } from "../../../../../data/templates/templateSelectionStorage";
import {
  getAnswerValueByLabel,
  mergeTemplateFields,
  normalizeFieldLabel,
  resolveAnswerTemplates,
  resolveTemplateForAnswer,
} from "../../../../../data/templates/templateAnswerResolution";
import type { TemplateField, TemplateSchema } from "../../../../../data/templates/templateTypes";
import type { DirectoryHandleLike } from "../../../../../data/storage/fileSystemAccess";
import { useLabels, type Labels } from "../../../../../data/labels/useLabels";
import { resolveDateFormat } from "../../../../../data/preferences/hijriDateStore";
import { useHijriDates } from "../../../../../data/preferences/useHijriDates";
import HijriDateToggle from "../../../../HijriDateToggle/HijriDateToggle";
import { adhocScopeExportLabel, filterByAdhocScope, useAdhocScope } from "../../../../../data/month/adhocScope";
import { useGlobalMonth } from "../../../../../data/month/useGlobalMonth";
import { formatStageLabel } from "../../../../../data/population/stageHelpers";
import { certScanStatusFilterProps } from "./certScanColumn";
import { loadAllMonthsResults } from "./allMonthsResults";
import { formatMonthFolderShortLabel } from "../../../../../data/population/monthFolder";
import ResultsTracking from "./ResultsTracking/ResultsTracking";
import { answerStatusLabel } from "./answerStatusDisplay";
import { classifyAnswerState, displayAnswerState, trackingDoneAt, type TrackingRow } from "../../../../../data/tracking/deadlineTracking";
import type { StageAliasMappings } from "../../../../../data/population/populationConfig";
import { useWorkspaceStageMappings } from "../../../../../hooks/useWorkspaceStageMappings";
import { useTabActive } from "../../../../../app/tabActiveContext";
import { caseOriginLabel, exportedXrayImageId } from "../../../../../data/adhocImport/caseOrigin";

const RESULTS_COL_KEY = "xray_inspection_results_cols_v1";
const REFERRALS_PRESET_KEY = "xray-referrals";

// loadData reads distribution entries/log (movement), referral/replacement
// requests (audit tabs), and answer files -- so a periodic tick only needs to
// re-run it when one of those three families actually changed. Same list as
// useApprovalData.ts's DECISION_REFRESH_FAMILIES, which reads the same data.
// Unlike the old blanket subscribeToDataRefresh, this stops the every-45s tick
// from re-parsing the whole month's sample master + distribution + referral/
// replacement logs (+ every employee's answer file for a supervisor) when
// nothing in these families moved.
const RESULTS_REFRESH_FAMILIES: readonly DataRefreshFamily[] = ["requests", "distribution", "answers"];

const SAMPLE_DEFAULT_VISIBLE = [
  "xrayImageId", "caseOrigin", "adhocFile", "movementStatus", "stage", "assignedTo", "movementFrom", "movementTo", "portName",
  "xrayEntryDate", "declarationNumber", "declarationDate", "lastEventAt", "plateOrContainerNumber", "answerStatus", "submittedAt",
];

function buildSampleColumns(L: Labels): DataTableCol<DistributionEntry>[] {
  return [
    { id: "xrayImageId",            label: L.col_xray_image_id,             widthFr: 20, alwaysVisible: true, filterKind: "text", accessor: (e) => displayXrayImageId(e) },
    { id: "caseOrigin",             label: L.case_origin_column,            widthFr: 9,  filterKind: "multiselect", accessor: (e) => caseOriginLabel(e.xrayImageId) },
    { id: "adhocFile",              label: L.col_adhoc_file,                widthFr: 12, filterKind: "multiselect", accessor: (e) => adhocFileOf(e) },
    { id: "movementStatus",         label: "حركة العينة",                   widthFr: 10, filterKind: "multiselect", accessor: () => null },
    { id: "stage",                  label: L.col_stage,                     widthFr: 8,  accessor: (e) => formatStageLabel(e.row.stage) },
    { id: "assignedTo",             label: L.col_xray_quality_expert,       widthFr: 9,  accessor: (e) => userDisplayName(e.assignedTo) },
    { id: "movementFrom",           label: "من",                            widthFr: 9,  accessor: () => null },
    { id: "movementTo",             label: "إلى",                           widthFr: 9,  accessor: () => null },
    { id: "portName",               label: L.col_port_name,                 widthFr: 13, accessor: (e) => e.row.portName },
    { id: "xrayEntryDate",          label: L.col_xray_entry_date,           widthFr: 11, isDate: true, accessor: (e) => e.row.xrayEntryDate },
    { id: "lastEventAt",            label: L.col_distribution_date,         widthFr: 11, isDate: true, accessor: (e) => e.lastEventAt ?? null },
    { id: "plateOrContainerNumber", label: L.col_plate_or_container_number, widthFr: 11, accessor: (e) => e.row.plateOrContainerNumber },
    { id: "answerStatus",           label: L.col_answer_status,             widthFr: 9,  filterKind: "status",
      statusOptions: [
        { value: "all",             label: L.status_all },
        { value: L.status_completed, label: L.status_completed },
        { value: L.status_on_hold,   label: L.status_on_hold },
        { value: L.status_reopened,  label: L.status_reopened },
        { value: L.status_draft,     label: L.status_draft },
        { value: L.status_pending,   label: L.status_pending },
        { value: L.status_replaced,  label: L.status_replaced },
      ],
      accessor: () => null },
    { id: "xrayLevelOneResult",     label: L.col_xray_l1_result,            widthFr: 8,  accessor: (e) => e.row.xrayLevelOneResult || L.result_not_recorded },
    { id: "xrayLevelTwoResult",     label: L.col_xray_l2_result,            widthFr: 8,  accessor: (e) => e.row.xrayLevelTwoResult || L.result_not_recorded },
    { id: "certScanStatus",         label: L.col_certscan_status,           widthFr: 9,  ...certScanStatusFilterProps(L), accessor: (e) => e.row.certScanStatus },
    { id: "declarationNumber",      label: L.col_declaration_number,        widthFr: 11, accessor: (e) => e.row.declarationNumber },
    { id: "declarationDate",        label: L.col_declaration_date,          widthFr: 11, isDate: true, accessor: (e) => e.row.declarationDate },
    { id: "chassisNumber",          label: L.col_chassis_number,            widthFr: 11, accessor: (e) => e.row.chassisNumber },
    { id: "manifestNumber",         label: L.col_manifest_number,           widthFr: 11, accessor: (e) => e.row.manifestNumber ?? null },
    { id: "movementType",           label: L.col_movement_type,             widthFr: 9,  accessor: (e) => e.row.movementType },
    { id: "portCode",               label: L.col_port_code,                 widthFr: 8,  accessor: (e) => e.row.portCode },
    { id: "portType",               label: L.col_port_type,                 widthFr: 8,  accessor: (e) => e.row.portType },
    { id: "targetedByRiskEngine",   label: L.col_targeted_by_risk,          widthFr: 10, accessor: (e) => e.row.targetedByRiskEngine },
    { id: "riskMessage",            label: L.col_risk_message,              widthFr: 15, accessor: (e) => e.row.riskMessage },
    { id: "biEnrichmentStatus",     label: L.col_bi_enrichment_status,      widthFr: 10, accessor: (e) => e.row.biEnrichmentStatus },
    { id: "reportNumber",           label: L.col_report_number,             widthFr: 10, accessor: (e) => e.row.reportNumber },
    { id: "submittedAt",            label: L.col_expert_observation_date,    widthFr: 14, isDate: true, accessor: () => null },
  ];
}

type LoadState = "idle" | "loading" | "ready" | "error";

type ResultRow = {
  entry: DistributionEntry;
  answer: ItemAnswer | null;
  movement: MovementInfo;
  /** Set only in the all-months table: the month folder this row was read from, and where its writes go. */
  monthFolder?: string;
};

function resultRowKey(row: ResultRow): string {
  const key = `${row.entry.xrayImageId}::${row.entry.assignedTo}`;
  return row.monthFolder ? `${row.monthFolder}::${key}` : key;
}

type MovementInfo = {
  status: "normal" | "replaced" | "reassigned";
  from: string | null;
  to: string | null;
  at: string | null;
  by: string | null;
};

type ResultsViewMode = "active" | "replaced" | "reassigned";

type AuditRow = {
  id: string;
  kind: "replacement" | "referral";
  status: "pending" | "approved" | "denied" | "executed";
  xrayImageId: string;
  originalXrayImageId: string | null;
  replacementXrayImageId: string | null;
  fromEmployee: string | null;
  toEmployee: string | null;
  requestedBy: string | null;
  requestedAt: string | null;
  reason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  eventBy: string | null;
  eventAt: string | null;
};

type Props = {
  directoryHandle: DirectoryHandleLike;
  /**
   * False while the parent keeps this view mounted but hidden (another
   * sub-tab is on screen). A hidden view does not reload on data-refresh
   * broadcasts; it remembers it is stale and reloads once when shown.
   * Combined with `useTabActive()` for the enclosing top-level tab.
   */
  active?: boolean;
  /** Which page tab opens first. The landing tab is «المتابعة والمواعيد»; tests and deep links can open the table. */
  initialTab?: "tracking" | "results";
};

export default function XrayInspectionResults({ directoryHandle, active = true, initialTab = "tracking" }: Props) {
  const tabActive = useTabActive();
  const visible = active && tabActive;
  // Read by the (long-lived) refresh subscription, which must not re-subscribe
  // on every visibility flip. `staleWhileHidden` records that a broadcast (or
  // the 30 s pending-count tick) was skipped while hidden.
  const visibleRef = useRef(visible);
  const staleWhileHiddenRef = useRef(false);
  const L = useLabels();
  const hijriDates = useHijriDates();
  const sampleColumns = useMemo(() => buildSampleColumns(L), [L]);
  const session = readSession();
  const username = session?.username ?? "";
  // usePermissions() already subscribes to permission-matrix changes internally,
  // so canSeeAll re-renders on change without a manual subscribe/forceUpdate block.
  const { can, canMutate, role } = usePermissions();
  const canSeeAll = can("view-all-entries");
  // P2-2 quality note: gated on the same capability tier as approval decisions
  // (approve-referrals/approve-replacements — supervisor+manager+admin only) and
  // reuses "ew.reopenAnswer" specifically because that's the existing capability
  // already governing supervisor-side direct writes onto ItemAnswer (answerStorage.ts),
  // rather than inventing a new permission key for the same role tier.
  const canWriteQualityNote = canMutate("ew.reopenAnswer");
  // Same capability, named for its own feature: reopening a submitted answer
  // straight from this results list (chiefly for a "معلق" no-image case whose
  // image later turns up) — see ReopenCaseAction below.
  const canReopenAnswer = canMutate("ew.reopenAnswer");
  const canConfigureReferralColumns = canMutate("configure-referral-columns");

  const [loadState, setLoadState] = useState<LoadState>("loading");
  const { months, selection: globalMonth } = useGlobalMonth();
  const selectedMonth = globalMonth.kind === "existing" ? globalMonth.folderName : "";
  // A string, not the array: `loadData` depends on it and must not be rebuilt when
  // the month list is re-created with the same folders.
  const monthFoldersKey = useMemo(() => months.map((month) => month.folderName).join("|"), [months]);
  const [loadedRows, setRows] = useState<ResultRow[]>([]);
  // The isolated import picked in the top-right selector narrows the table and
  // the tracking counts; the load itself is unchanged (see adhocScope.ts).
  const adhocScope = useAdhocScope();
  const rows = useMemo(
    () => filterByAdhocScope(loadedRows, adhocScope, (row) => row.entry),
    [loadedRows, adhocScope]
  );
  // Raw audit-log inputs (not the derived AuditRow[]) — buildAuditRows is a pure
  // filter over these driven by viewMode via the auditRows memo below, so toggling
  // النتائج/المستبدلة/المحالة never has to re-read distribution/referral/replacement
  // logs or every employee's answer file again (see loadData's dependency array).
  const [auditEvents, setAuditEvents] = useState<DistributionEvent[]>([]);
  const [auditReferralRequests, setAuditReferralRequests] = useState<ReferralRequest[]>([]);
  const [auditReplacementRequests, setAuditReplacementRequests] = useState<ReplacementRequest[]>([]);
  const [viewMode, setViewMode] = useState<ResultsViewMode>("active");
  // «جميع النتائج في النظام»: every month's rows in one table. Oversight only,
  // because a personal-scope viewer reads through the per-month mirror.
  const [allMonthsRequested, setAllMonthsRequested] = useState(false);
  const allMonths = allMonthsRequested && canSeeAll;
  // A picked import is not part of the month, so its export must not be named after it.
  const exportScopeLabel = useMemo(
    () => adhocScopeExportLabel(adhocScope, loadedRows.map((row) => row.entry), allMonths ? L.xray_results_all_months : selectedMonth || "كل الأشهر"),
    [adhocScope, loadedRows, allMonths, L.xray_results_all_months, selectedMonth]
  );
  const [failedMonths, setFailedMonths] = useState<string[]>([]);
  // Employees whose answer segments are listed on the share but could not be
  // opened from this machine: their rows may show "no result" for done work.
  const [unreadableUsers, setUnreadableUsers] = useState<string[]>([]);
  // Page tabs: «المتابعة والمواعيد» is the landing tab for anyone who can see
  // the whole team; the results table is the second tab. A viewer limited to
  // their own rows has no team to track, so they only get the table.
  const [pageTab, setPageTab] = useState<"tracking" | "results">(initialTab);
  const activeTab = canSeeAll ? pageTab : "results";
  // username → ISO time of their first assignment, from the derived quotas.
  const [assignedAtByUser, setAssignedAtByUser] = useState<Record<string, string>>({});
  const [template, setTemplate] = useState<TemplateSchema | null>(null);
  // Every template actually referenced by a loaded answer, keyed by templateId
  // (active template included) -- not just the single active selection. A
  // template swap (Template Builder "delete old, add new") mints fresh field
  // ids, so an old answer must be rendered against ITS OWN template or its
  // fields look empty/missing even though the answer is still on disk intact.
  const [templatesById, setTemplatesById] = useState<Map<string, TemplateSchema>>(new Map());
  const [referralColConfig, setReferralColConfig] = useState<ColConfig | null>(null);
  // P2-2 quality note — expanded-row panel state. Fully independent of the
  // referral/replacement/reopen reviewNotes/DecisionEvent trail; only touches
  // ItemAnswer.qualityNote via setItemQualityNote.
  const [expandedRowKey, setExpandedRowKey] = useState<string | null>(null);
  const [qualityNoteSavingKey, setQualityNoteSavingKey] = useState<string | null>(null);
  const [qualityNoteError, setQualityNoteError] = useState<string | null>(null);
  // Reopen-from-results state, independent of the quality-note panel above —
  // a row can be mid-reopen without touching its quality note or vice versa.
  const [reopenBusyKey, setReopenBusyKey] = useState<string | null>(null);
  const [reopenError, setReopenError] = useState<string | null>(null);
  // How many of THIS employee's own answers are queued in the local
  // IndexedDB backup because their save never reached the shared folder
  // (see answerLocalMirror.ts). Refreshed after every reconciliation —
  // initial load and the 30s tick below — so it reflects the current
  // outcome of the latest retry rather than a stale count.
  // The shared hook owns the count now (local IndexedDB only); oversight has no own queue.
  const unsentCount = usePendingAnswerCount({ username, month: selectedMonth });
  const pendingSyncCount = canSeeAll ? 0 : unsentCount;
  // C1: the workspace stage alias table (shared hook with the referral queue).
  const stageMappings = useWorkspaceStageMappings(directoryHandle);

  useEffect(() => {
    void Promise.all([
      loadAdminBrowsePreset(directoryHandle),
      loadUserBrowsePreset(directoryHandle, username),
    ])
      .then(([adminFile, userFile]) => {
        // Same rule as the queue that writes this preset (resolveReferralColumnPreset).
        const preset = resolveReferralColumnPreset(adminFile.browseData[REFERRALS_PRESET_KEY], userFile.browseData[REFERRALS_PRESET_KEY], canConfigureReferralColumns);
        if (preset) {
          setReferralColConfig({
            order: preset.columnOrder,
            // Only hide columns the preset actually knew about. Columns added in a newer
            // version (e.g. "تاريخ رصد الخبير") aren't in the old columnOrder and must
            // default to visible rather than being auto-hidden.
            hidden: sampleColumns
              .map((column) => column.id)
              .filter((id) => !preset.visibleColumns.includes(id) && preset.columnOrder.includes(id)),
            widths: preset.widths ?? {},
            dateFmt: (preset.dateFmt ?? {}) as Record<string, DateFormatMode>,
          });
          return;
        }
        setReferralColConfig(loadLocalReferralColConfig() ?? buildDefaultReferralColConfig(sampleColumns));
      })
      .catch(logRejection("xrayInspectionResults:loadBrowsePresets"));
  }, [directoryHandle, sampleColumns, username, canConfigureReferralColumns]);

  // No selected on-disk month (empty workspace or a pending new month) → empty, ready state.
  useEffect(() => {
    if (!selectedMonth) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync empty-state reset when no month folder is selected
      setRows([]);
      setAssignedAtByUser({});
      setAuditEvents([]);
      setAuditReferralRequests([]);
      setAuditReplacementRequests([]);
      setTemplate(null);
      setTemplatesById(new Map());
      setExpandedRowKey(null);
      setQualityNoteError(null);
      setReopenError(null);
      setLoadState("ready");
    }
  }, [selectedMonth]);

  // COUNT-ONLY w.r.t. the SHARED WORKSPACE (F14/A1): this view used to both
  // replay pending answers (`reconcileAnswersWithLocalMirror`, which wrote
  // into the workspace file) and refresh the "not saved yet" count from the
  // outcome. Landing a pending answer now runs exclusively through the
  // app-level `PendingAnswerReplayRunner` (mounted once in AuthGate,
  // covering every page/month/ad-hoc folder with a single shared in-flight
  // guard) — this view never writes to the workspace file any more.
  //
  // It still does one NON-WRITING-to-disk thing (IMPORTANT 5, fix round 1):
  // `backfillAnswerMirror` re-mirrors this employee's CURRENT on-disk items
  // for the selected month into the browser's own IndexedDB backup — the
  // half of the old `reconcileAnswersWithLocalMirror` that only ever wrote
  // to IndexedDB, never to the shared folder, kept here as the natural
  // "sibling effect" home (this view already reads the selected month's
  // answers on load/tick) now that the writing half moved to the runner.
  //
  // A8: the count itself is LOCAL ONLY (IndexedDB), owned by
  // `usePendingAnswerCount` above. The backfill reuses the answers `loadData`
  // already holds (no extra share read).

  // Load-token guard (mirrors useApprovalData): a slow load for a previously
  // selected month must not clobber a later selection or the falsy-reset above.
  const loadTokenRef = useRef(0);
  const loadData = useCallback(async (opts?: { silent?: boolean; refreshPending?: boolean; force?: boolean }) => {
    // The all-months table is a snapshot: a background refresh would re-read every
    // month on the share. Only an action on one of its own rows (`force`) reloads it.
    if (allMonths && opts?.silent && !opts.force) return;
    const token = ++loadTokenRef.current;
    if (!selectedMonth) return;
    // `silent` is set only by the background/manual data-refresh signal below, never
    // by a real month/user change. Flipping loadState to "loading" unmounts the results
    // DataTable entirely (see the `loadState === "ready"` render gate below), and resetting
    // expandedRowKey/qualityNoteError force-collapses whatever row a supervisor has open —
    // discarding an in-progress, unsaved QualityNoteEditor draft (its local useState is
    // never autosaved). A silent refresh must re-fetch and swap rows in place while leaving
    // the expanded panel and its draft exactly as they were.
    const silent = opts?.silent ?? false;
    if (!silent) {
      setLoadState("loading");
      setExpandedRowKey(null);
      setQualityNoteError(null);
      setReopenError(null);
    }
    try {
      if (allMonths) {
        const all = await loadAllMonthsView(directoryHandle, monthFoldersKey.split("|").filter(Boolean), username);
        if (token !== loadTokenRef.current) return;
        setTemplate(all.activeTemplate);
        setTemplatesById(all.templatesById);
        setRows(all.rows);
        setAuditEvents(all.events);
        setAuditReferralRequests(all.referralRequests);
        setAuditReplacementRequests(all.replacementRequests);
        setFailedMonths(all.failedMonths);
        setLoadState("ready");
        return;
      }
      const [selection, referralLog, replacementLog, adhocEntries, personalMirror, logStamp] = await Promise.all([
        loadInspectionTemplateSelection(directoryHandle),
        loadReferralLog(directoryHandle, selectedMonth),
        loadReplacementLog(directoryHandle, selectedMonth),
        // THE GAP fix: ad-hoc-imported assignments live in a synthetic
        // `2-samples/adhoc-{importId}/` folder, never the selected month's own
        // sample.master.json — merged in below so an employee's results view
        // includes them. Degrades to [] on any failure.
        loadAdhocEntriesForEmployeeView(directoryHandle, username, canSeeAll, selectedMonth).catch((err) => {
          logError("xrayInspectionResults:loadAdhocEntries", err);
          return [];
        }),
        // Personal scope only: the per-employee mirror replaces the whole-month
        // sample master + distribution derivation when it is current.
        canSeeAll
          ? null
          : loadEmployeeSampleMirror(directoryHandle, selectedMonth, username).catch((err) => {
              // A corrupt/unreadable cache file must fall back to the full path.
              logError("xrayInspectionResults:loadEmployeeSampleMirror", err);
              return null;
            }),
        canSeeAll
          ? null
          : readDistributionLogStamp(directoryHandle, selectedMonth).catch((err) => {
              logError("xrayInspectionResults:readDistributionLogStamp", err);
              return null;
            }),
      ]);

      // Revision AND event set, same test as XrayReferrals. `assignedAtByUser`
      // (the only quota consumer) feeds the oversight-only tracking tab, so the
      // mirror path needs no quota and leaves that state untouched.
      const log = await loadDistributionLogForRead(directoryHandle, selectedMonth);
      const mirrorTrusted = !canSeeAll && !!personalMirror && !!logStamp &&
        !hasMovementTouching(log.events, username) &&
        (await isMirrorTrustedForEvents(directoryHandle, selectedMonth, personalMirror, logStamp.revision));
      let distribution: Awaited<ReturnType<typeof loadOrDeriveDistributionCurrentStrictForRead>> | null = null;
      let distributionEntries: DistributionEntry[];
      if (mirrorTrusted) {
        distributionEntries = personalMirror!.entries;
      } else {
        const sampleMaster = await loadSampleMaster(directoryHandle, selectedMonth);
        // STRICT on purpose — see the sibling note in XrayReferrals. A failed
        // read folded into `?? []` below rendered a month in which almost nobody
        // had answered anything: a supervisor read that off this page as real
        // work missing, not as a share that had stopped answering.
        distribution = await loadOrDeriveDistributionCurrentStrictForRead(
          directoryHandle,
          selectedMonth,
          sampleMaster?.rows ?? [],
          { persistAfterReadFold: true }
        );
        distributionEntries = distribution?.entries ?? [];
      }
      const activeTemplate = selection?.templateId
        ? await loadTemplate(directoryHandle, selection.templateId)
        : null;

      const movementById = buildMovementMap(log.events);
      const entries = [...distributionEntries, ...adhocEntries]
        .map((entry) => ({
          entry,
          movement: buildMovementInfo(entry, movementById.get(entry.xrayImageId)),
        }))
        .filter(({ entry, movement }) => {
          if (!canSeeAll && !isVisibleToUser(entry, movement, username)) return false;
          return entry.status !== "replaced";
        });

      const answerFiles = canSeeAll
        ? await loadAllEmployeeFiles(directoryHandle, selectedMonth)
        : [await loadEmployeeAnswers(directoryHandle, selectedMonth, username)];
      // "Not saved yet" count and IndexedDB backfill for the signed-in employee's
      // OWN answers (never `canSeeAll`: a supervisor has no own pending queue).
      // COUNT-ONLY w.r.t. the share: the replay runs app-wide
      // (PendingAnswerReplayRunner). The backfill re-mirrors the answers just
      // read (no extra share read) on a real load and on the show catch-up; a
      // silent reload while visible only re-counts the local queue.
      if (!canSeeAll && answerFiles[0]) {
        if (!silent || opts?.refreshPending) {
          void backfillMirrorFromDisk(selectedMonth, username, answerFiles[0].items);
        }
      }
      // Ad-hoc rows' answers live in their own `2-samples/adhoc-{importId}/`
      // store (that is where XrayReferrals writes them), so reading the selected
      // month alone showed every ad-hoc row here as unanswered — no result, no
      // submitted-at, and a disabled quality-note editor for work that was done.
      const adhocAnswerItems = await loadAdhocAnswerItems(directoryHandle, adhocEntries);

      const answerByKey = new Map<string, ItemAnswer>();
      for (const file of answerFiles) {
        for (const item of file.items) {
          answerByKey.set(`${item.xrayImageId}::${item.answeredBy}`, item);
        }
      }
      for (const item of adhocAnswerItems) {
        answerByKey.set(`${item.xrayImageId}::${item.answeredBy}`, item);
      }

      // Resolve every template an actually-loaded answer references -- not
      // just the active one -- so an answer submitted under a since-deleted
      // or since-replaced template still renders under its own fields (see
      // templateAnswerResolution.ts).
      const resolvedTemplates = await resolveAnswerTemplates(
        directoryHandle,
        activeTemplate,
        [...answerByKey.values()]
      );

      if (token !== loadTokenRef.current) return; // superseded by a newer month selection
      setUnreadableUsers(answerFiles.filter((file) => file.unreadableSegments?.length).map((file) => file.username));
      setTemplate(activeTemplate);
      setTemplatesById(resolvedTemplates);
      setRows(entries.map(({ entry, movement }) => ({
        entry,
        movement,
        answer: answerByKey.get(`${entry.xrayImageId}::${entry.assignedTo}`) ?? null,
      })));
      if (distribution) {
        setAssignedAtByUser(Object.fromEntries(
          Object.entries(distribution.quotas ?? {}).map(([user, quota]) => [user, quota.assignedAt]),
        ));
      }
      setAuditEvents(log.events);
      setAuditReferralRequests(referralLog.requests);
      setAuditReplacementRequests(replacementLog.requests);
      setFailedMonths([]);
      setLoadState("ready");
    } catch (err) {
      if (token !== loadTokenRef.current) return;
      // A silent background refresh must not force-close an open quality-note editor
      // (or the row it belongs to) on a transient read hiccup — log it for observability
      // and leave the current expanded row/draft exactly as it was; the next successful
      // refresh (or manual navigation) will recover the data.
      if (silent) {
        logError("xrayInspectionResults:loadData:silentRefresh", err);
        return;
      }
      setLoadState("error");
    }
  }, [allMonths, canSeeAll, directoryHandle, monthFoldersKey, selectedMonth, username]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  // Landing of unsynced answers runs app-wide (PendingAnswerReplayRunner,
  // mounted in AuthGate); the "not saved yet" count on this view is kept
  // current by `usePendingAnswerCount` (mount, data-refresh, 10 s poll).

  // At most ONE silent reload in flight; broadcasts arriving meanwhile coalesce
  // into a single follow-up. Under a saturated share every timer-driven reload
  // used to queue behind the previous one and pile up without bound.
  const silentInFlightRef = useRef(false);
  const silentAgainRef = useRef(false);
  const runSilentRef = useRef<(refreshPending: boolean) => void>(() => undefined);
  const silentAgainPendingRef = useRef(false);
  const runSilentReload = useCallback((refreshPending: boolean) => {
    if (silentInFlightRef.current) {
      silentAgainRef.current = true;
      // The follow-up carries a pending-count refresh if ANY coalesced request wanted one.
      if (refreshPending) silentAgainPendingRef.current = true;
      return;
    }
    silentInFlightRef.current = true;
    void loadData({ silent: true, refreshPending }).finally(() => {
      silentInFlightRef.current = false;
      if (silentAgainRef.current) {
        silentAgainRef.current = false;
        const again = silentAgainPendingRef.current;
        silentAgainPendingRef.current = false;
        // Hidden meanwhile: no share reads for a view nobody sees; mark stale for the show catch-up.
        if (!visibleRef.current) {
          staleWhileHiddenRef.current = true;
          return;
        }
        runSilentRef.current(again);
      }
    });
  }, [loadData]);
  useEffect(() => {
    runSilentRef.current = runSilentReload;
  }, [runSilentReload]);

  // Re-fetch on the app-wide refresh signal (manual toolbar button + periodic
  // sync tick) so results/movements recorded elsewhere show up here too. Family-scoped
  // (RESULTS_REFRESH_FAMILIES) rather than the blanket subscribeToDataRefresh: a
  // periodic tick that didn't touch distribution/requests/answers now costs nothing
  // here instead of re-reading the whole month. A manual refresh still always fires
  // (subscribeToDataChange's unconditional "manual" semantics). Passed silently so it
  // never force-collapses a supervisor's currently open quality-note editor (see the
  // `silent` handling inside loadData above).
  //
  // While the view is mounted-but-hidden (another sub-tab, or another top-level
  // tab, is on screen) the broadcast only marks it stale: the employee's own
  // answer save echoes through here and used to cost a full month re-read
  // (~142 ops / ~1.2 MB) for a view nobody could see. The catch-up below runs
  // the one deferred silent reload when it is shown again.
  useEffect(
    () => subscribeToDataChange(RESULTS_REFRESH_FAMILIES, () => {
      if (!visibleRef.current) {
        staleWhileHiddenRef.current = true;
        return;
      }
      runSilentReload(false);
    }),
    [runSilentReload]
  );

  // Keep the ref in step with visibility and run the single catch-up on show.
  // Declared AFTER the subscription so a broadcast and a visibility flip that
  // land in the same commit cannot lose the stale mark.
  useEffect(() => {
    visibleRef.current = visible;
    if (!visible || !staleWhileHiddenRef.current) return;
    staleWhileHiddenRef.current = false;
    runSilentReload(true);
  }, [visible, runSilentReload]);

  // Pure filter over the raw audit-log state loadData already fetched — buildAuditRows
  // itself takes `mode` and returns [] outright for "active", so re-deriving this on
  // viewMode toggles is cheap and never touches the workspace folder again.
  const auditRows = useMemo<AuditRow[]>(
    () =>
      buildAuditRows({
        events: auditEvents,
        referralRequests: auditReferralRequests,
        replacementRequests: auditReplacementRequests,
        canSeeAll,
        username,
        mode: viewMode,
      }),
    [auditEvents, auditReferralRequests, auditReplacementRequests, canSeeAll, username, viewMode]
  );

  // The tracking tab counts every case the results table shows for the month —
  // the month's own sample AND the ad-hoc imports linked to it (owner request
  // 2026-11-01: daily follow-up must cover all studied cases, not only the
  // index sample). `loadAdhocEntriesForEmployeeView` already scopes those to
  // the selected month.
  const trackingRows = useMemo<TrackingRow[]>(() => {
    const out: TrackingRow[] = [];
    for (const row of rows) {
      const rowTemplate = resolveTemplateForAnswer(row.answer, templatesById, template);
      const state = classifyAnswerState(row.entry.status, row.answer, rowTemplate);
      if (state === "replaced") continue;
      out.push({
        assignedTo: row.entry.assignedTo,
        state,
        doneAt: trackingDoneAt(state, row.answer, row.entry.lastEventAt),
      });
    }
    return out;
  }, [rows, template, templatesById]);

  // The follow-up period starts at the month's first distribution: each
  // employee's earliest `assigned` event, or their quota stamp when earlier.
  const trackingAssignedAt = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = { ...assignedAtByUser };
    const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN);
    for (const event of auditEvents) {
      if (event.eventType !== "assigned" || !event.assignedTo) continue;
      const at = ms(event.eventAt);
      const cur = ms(out[event.assignedTo]);
      if (!Number.isNaN(at) && (Number.isNaN(cur) || at < cur)) out[event.assignedTo] = event.eventAt;
    }
    return out;
  }, [assignedAtByUser, auditEvents]);

  const answerFields = useMemo(
    () => mergeTemplateFields(templatesById),
    [templatesById]
  );

  const columns = useMemo<DataTableCol<ResultRow>[]>(() => {
    const visibleSampleColumns = orderSampleColumns(sampleColumns, referralColConfig).map<DataTableCol<ResultRow>>((column) => {
      // `column.sortAccessor` (if DataTable's `DataTableCol` type ever grows one
      // set for real) is typed against `DistributionEntry`, not `ResultRow` --
      // buildSampleColumns never actually sets it (every column here is
      // sourced from that same list, always `undefined` at runtime), so drop
      // it explicitly rather than spreading a value TypeScript can't verify is
      // safe for this row type. Sort falls back to `accessor` below, same as
      // every other column that doesn't define its own sortAccessor.
      const { sortAccessor, ...rest } = column;
      void sortAccessor;
      return {
        ...rest,
        accessor: (row) => getSampleColumnValue(row, column, templatesById, template, L, stageMappings),
      };
    });

    const answerColumns = answerFields.map<DataTableCol<ResultRow>>((field) => ({
      id: `answer:${normalizeFieldLabel(field.label)}`,
      label: field.label,
      widthFr: Math.max(10, Math.min(18, Math.ceil(field.label.length / 2))),
      filterKind: field.type === "date" ? "date" : "multiselect",
      isDate: field.type === "date",
      accessor: (row) =>
        formatAnswerValue(field, getAnswerValueByLabel(row.answer, field.label, templatesById, template)),
    }));

    // P2-2: independent supervisor coaching-note column — never derived from or
    // written to the referral/replacement/reopen reviewNotes/DecisionEvent trail.
    const qualityNoteColumn: DataTableCol<ResultRow> = {
      id: "qualityNote",
      label: L.col_quality_note,
      widthFr: 14,
      filterKind: "text",
      accessor: (row) => row.answer?.qualityNote ?? null,
    };

    // Only the all-months table needs it: in a single month every row would say the same.
    const monthColumn: DataTableCol<ResultRow> = {
      id: "resultMonth",
      label: L.xray_results_col_month,
      widthFr: 9,
      filterKind: "multiselect",
      accessor: (row) => (row.monthFolder ? formatMonthFolderShortLabel(row.monthFolder) : null),
    };

    return [...(allMonths ? [monthColumn] : []), ...visibleSampleColumns, ...answerColumns, qualityNoteColumn];
  }, [L, allMonths, answerFields, referralColConfig, sampleColumns, stageMappings, template, templatesById]);

  /**
   * What the table shows before anyone touches its picker: exactly the columns
   * it showed when the sample set was pre-filtered — the referrals layout's
   * visible ones, plus every answer column and the quality note. The newly
   * reachable columns are the sample ones that layout hides, and they stay
   * hidden until someone asks for them.
   */
  const defaultVisibleColumns = useMemo(
    () => [
      ...(allMonths ? ["resultMonth"] : []),
      ...defaultVisibleSampleColumnIds(sampleColumns, referralColConfig),
      ...answerFields.map((field) => `answer:${normalizeFieldLabel(field.label)}`),
      "qualityNote",
    ],
    [allMonths, answerFields, referralColConfig, sampleColumns]
  );

  const auditColumns = useMemo<DataTableCol<AuditRow>[]>(() => buildAuditColumns(), []);

  // Each of the two tables owns its own stored layout. They show different row
  // shapes entirely — studies versus movement history — so one shared preset
  // would have each of them hiding columns the other has never heard of.
  const resultsPreset = useColumnPreset({
    directoryHandle,
    username,
    presetKey: "xray-results",
    columnIds: columns.map((column) => column.id),
    canShareDefault: canSeeAll,
    logScope: "xrayInspectionResults",
  });
  const auditPreset = useColumnPreset({
    directoryHandle,
    username,
    presetKey: "xray-results-audit",
    columnIds: auditColumns.map((column) => column.id),
    canShareDefault: canSeeAll,
    logScope: "xrayInspectionResults.audit",
  });

  // P2-2: persists ItemAnswer.qualityNote via setItemQualityNote (answerStorage.ts).
  // Gated on canWriteQualityNote — the same capability tier used for approval
  // decisions (see the comment on canWriteQualityNote above).
  async function handleSaveQualityNote(row: ResultRow, note: string): Promise<void> {
    const key = resultRowKey(row);
    if (!canWriteQualityNote) {
      setQualityNoteError(L.ew_quality_note_denied);
      return;
    }
    if (!selectedMonth || !row.answer) return;
    setQualityNoteSavingKey(key);
    setQualityNoteError(null);
    try {
      // Route by the ROW, not by the globally-selected month. An ad-hoc row's
      // answer file lives in `2-samples/adhoc-{importId}/` — which is where the
      // reads above (`loadAdhocAnswerItems`) find it — so passing `selectedMonth`
      // wrote the note into the selected month's answer store instead. There it
      // matched no item, `setItemQualityNote` took its idempotent no-op branch,
      // and the save reported success while the note existed only in local
      // state: it vanished on the next reload. Same class as the two earlier
      // "month-folder walkers forget the ad-hoc store" defects — hence the
      // shared `monthFolderForEntry` helper rather than another local branch.
      const result = await setItemQualityNote(
        directoryHandle,
        monthFolderForEntry(row.entry, row.monthFolder ?? selectedMonth),
        row.entry.assignedTo,
        row.entry.xrayImageId,
        note
      );
      if (!result.ok) {
        setQualityNoteError(result.error);
        return;
      }
      const trimmed = note.trim();
      // Logged after the write, and only when it actually changed something:
      // clearing a note is still an oversight action, so `cleared` is recorded
      // rather than the note text being dropped from the trail.
      recordAction(directoryHandle, username, session?.role ?? "unknown", "answer-quality-note-set", {
        monthFolderName: monthFolderForEntry(row.entry, row.monthFolder ?? selectedMonth),
        target: row.entry.xrayImageId,
        details: { employee: row.entry.assignedTo, cleared: trimmed.length === 0 },
      });
      setRows((prev) =>
        prev.map((r) =>
          r.monthFolder === row.monthFolder && r.entry.xrayImageId === row.entry.xrayImageId && r.entry.assignedTo === row.entry.assignedTo && r.answer
            ? { ...r, answer: { ...r.answer, qualityNote: trimmed.length > 0 ? trimmed : undefined } }
            : r
        )
      );
    } catch (err) {
      setQualityNoteError(err instanceof Error ? err.message : "خطأ غير معروف.");
    } finally {
      setQualityNoteSavingKey(null);
    }
  }

  /**
   * Reopen-from-results: sends a submitted answer back to draft so the
   * assignee can answer it again — the "we said لا يوجد صورة, the image
   * turned up later" case. Wraps `reopenSubmittedAnswer`, the same
   * orchestrator the employee queue's own reopen action uses (Tier-1 Item D),
   * which already handles the distribution-entry side (returning a
   * supervisor-completed row to "pending") and its own audit trail — nothing
   * further to log here.
   */
  async function handleReopenCase(row: ResultRow, reason: string): Promise<void> {
    const key = resultRowKey(row);
    if (!canReopenAnswer) {
      setReopenError(L.ew_reopen_case_denied);
      return;
    }
    if (!row.answer) return;
    setReopenBusyKey(key);
    setReopenError(null);
    try {
      const result = await reopenSubmittedAnswer({
        directoryHandle,
        monthFolderName: monthFolderForEntry(row.entry, row.monthFolder ?? selectedMonth),
        employeeUsername: row.entry.assignedTo,
        xrayImageId: row.entry.xrayImageId,
        reopenedBy: username,
        reopenedByRole: session?.role ?? "unknown",
        reason,
      });
      if (!result.ok) {
        setReopenError(result.error);
        return;
      }
      setExpandedRowKey(null);
      await loadData({ silent: true, force: true });
      // Tell the other mounted views — this can flip an answer to draft,
      // return a completed distribution entry to pending, and (reopenAnswer.ts's
      // own auto-resolve sweep) silently settle a request the employee filed
      // for this exact case, none of which «اعتماد الطلبات» or «صور الأشعة
      // المحالة» would otherwise see before their next periodic refresh.
      notifyLocalDataChange(["answers", "requests", "distribution"]);
    } catch (err) {
      setReopenError(err instanceof Error ? err.message : "خطأ غير معروف.");
    } finally {
      setReopenBusyKey(null);
    }
  }

  function renderCell(column: DataTableCol<ResultRow>, row: ResultRow, meta: CellMeta) {
    if (column.id === "qualityNote") {
      const note = row.answer?.qualityNote ?? null;
      if (note) {
        return (
          <span className="ew-quality-note-badge">
            <StickyNote size={13} aria-hidden />
            <span className="ew-quality-note-badge-text">{note}</span>
          </span>
        );
      }
      if (canWriteQualityNote && row.answer) {
        return (
          <span className="ew-quality-note-badge ew-quality-note-badge--empty">
            <StickyNote size={13} aria-hidden />
            {L.ew_quality_note_add}
          </span>
        );
      }
      return <span className="dt-muted">{L.value_empty}</span>;
    }
    const value = column.accessor(row);
    if (!value) return <span className="dt-muted">{L.value_empty}</span>;
    // The expert observation timestamp is shown with date AND time by default.
    if (column.id === "submittedAt") {
      return <span className="dt-cell">{formatDate(value, meta.dateFmt === "date" ? "datetime" : meta.dateFmt)}</span>;
    }
    if (meta.isDate || looksLikeDate(value)) {
      return <span className="dt-cell">{formatDate(value, resolveDateFormat(column.id, meta.dateFmt, hijriDates))}</span>;
    }
    if (column.id === "xrayImageId") {
      return (
        <span className="dt-mono ew-xray-id-cell">
          {value}
          {isAdhocEntry(row.entry) && (
            <span className="ew-adhoc-badge" title={`${L.badge_adhoc_import_title}: ${row.entry.adhocFileName}`}>
              {L.badge_adhoc_import}
            </span>
          )}
        </span>
      );
    }
    return <span className="dt-cell">{value}</span>;
  }

  const resultsToolbar = (
    <>
      <HijriDateToggle />
      {canSeeAll && (
        <div className="ew-view-switcher" role="group" aria-label={L.xray_results_all_months}>
          <button
            type="button"
            className={`ew-view-seg${allMonths ? " active" : ""}`}
            aria-pressed={allMonths}
            title={L.xray_results_all_months_title}
            onClick={() => setAllMonthsRequested((on) => !on)}
          >
            {L.xray_results_all_months}
          </button>
        </div>
      )}
      {renderViewSwitcher(viewMode, setViewMode)}
    </>
  );

  return (
    <section className="page-shell ew-page" dir="rtl">
      <PageHeader
        eyebrow={L.page_xray_results_eyebrow}
        title={L.page_xray_results_title}
        subtitle={L.page_xray_results_subtitle}
      />

      {pendingSyncCount > 0 && (
        <p className="ew-msg-warn" role="status">
          {L.ew_answers_pending_sync.replace("{count}", String(pendingSyncCount))}
        </p>
      )}

      {canSeeAll && (
        <div className="trk-tabs" role="tablist" aria-label={L.tracking_tabs_aria}>
          <button
            type="button"
            role="tab"
            className="trk-tab"
            aria-selected={activeTab === "tracking"}
            onClick={() => {
              // The tracking tab is per month (deadlines, daily counts).
              setAllMonthsRequested(false);
              setPageTab("tracking");
            }}
          >
            {L.tracking_tab_title}
          </button>
          <button
            type="button"
            role="tab"
            className="trk-tab"
            aria-selected={activeTab === "results"}
            onClick={() => setPageTab("results")}
          >
            {L.tracking_tab_results}
          </button>
        </div>
      )}

      {loadState === "loading" && <LoadingState label={L.xray_results_loading} />}
      {loadState === "error" && <ErrorState description={L.xray_results_error} />}
      {loadState === "ready" && months.length === 0 && (
        <EmptyState
          icon={<CalendarOff />}
          title={L.xray_results_no_months}
          description="ابدأ بمعالجة شهر وسحب عينته من تبويب معالجة المجتمع."
        />
      )}
      {activeTab === "tracking" && loadState === "ready" && months.length > 0 && selectedMonth && (
        <ResultsTracking
          key={selectedMonth}
          monthFolder={selectedMonth}
          rows={trackingRows}
          assignedAtByUser={trackingAssignedAt}
          directoryHandle={directoryHandle}
          canEditDeadline={role === "admin"}
          username={username}
        />
      )}

      {activeTab === "results" && loadState === "ready" && allMonths && failedMonths.length > 0 && (
        <p className="ew-msg-warn" role="status">
          {L.xray_results_all_months_failed.replace("{months}", failedMonths.map(formatMonthFolderShortLabel).join("، "))}
        </p>
      )}
      {loadState === "ready" && !allMonths && unreadableUsers.length > 0 && (
        <p className="ew-msg-warn" role="status">
          {L.ew_answers_partial_load.replace("{users}", unreadableUsers.join("، "))}
        </p>
      )}
      {activeTab === "results" && loadState === "ready" && months.length > 0 && viewMode === "active" && rows.length === 0 && (
        <EmptyState title={L.xray_results_no_rows} />
      )}
      {activeTab === "results" && loadState === "ready" && months.length > 0 && viewMode !== "active" && auditRows.length === 0 && (
        <EmptyState title="لا توجد سجلات تاريخية لهذا النوع في الشهر المحدد" />
      )}

      {activeTab === "results" && loadState === "ready" && months.length > 0 && viewMode === "active" && (
        <DataTable<ResultRow>
          columns={columns}
          rows={rows}
          getRowKey={resultRowKey}
          renderCell={renderCell}
          storageKey={RESULTS_COL_KEY}
          defaultVisible={defaultVisibleColumns}
          isAdmin={canSeeAll}
          canConfigureColumns
          initialColConfig={resultsPreset.initialColConfig}
          onColConfigChange={resultsPreset.onColConfigChange}
          exportFileName={`نتائج فحص الأشعة - ${exportScopeLabel}.xlsx`}
          // The only user action that makes these rows a different set: picking
          // another month. A background re-read of the same month must leave the
          // reader where they were.
          resetToken={`${allMonths ? "__all-months__" : selectedMonth}::${adhocScope ?? ""}`}
          toolbarEndExtra={resultsToolbar}
          expandedKey={expandedRowKey}
          onRowClick={(row) => {
            const key = resultRowKey(row);
            setExpandedRowKey((cur) => (cur === key ? null : key));
            setQualityNoteError(null);
            setReopenError(null);
          }}
          renderExpanded={(row) => (
            <>
              <ReopenCaseAction
                key={`reopen-${resultRowKey(row)}`}
                row={row}
                canReopen={canReopenAnswer}
                busy={reopenBusyKey === resultRowKey(row)}
                error={expandedRowKey === resultRowKey(row) ? reopenError : null}
                labels={L}
                onReopen={handleReopenCase}
              />
              <QualityNoteEditor
                key={resultRowKey(row)}
                row={row}
                canEdit={canWriteQualityNote}
                saving={qualityNoteSavingKey === resultRowKey(row)}
                error={expandedRowKey === resultRowKey(row) ? qualityNoteError : null}
                labels={L}
                onSave={handleSaveQualityNote}
              />
            </>
          )}
        />
      )}
      {activeTab === "results" && loadState === "ready" && months.length > 0 && viewMode !== "active" && (
        <DataTable<AuditRow>
          columns={auditColumns}
          rows={auditRows}
          getRowKey={(row) => row.id}
          renderCell={renderAuditCell}
          storageKey={`${RESULTS_COL_KEY}_audit_${viewMode}`}
          defaultVisible={auditColumns.map((column) => column.id)}
          isAdmin={canSeeAll}
          canConfigureColumns
          initialColConfig={auditPreset.initialColConfig}
          onColConfigChange={auditPreset.onColConfigChange}
          exportFileName={`${viewMode === "replaced" ? "سجل المستبدلة" : "سجل المحالة والمنقولة"} - ${exportScopeLabel}.xlsx`}
          // Same as the active table, plus the history kind: the switcher folds
          // a different slice of `auditEvents` into an unrelated row set.
          resetToken={`${allMonths ? "__all-months__" : selectedMonth}::${viewMode}`}
          toolbarEndExtra={resultsToolbar}
        />
      )}
    </section>
  );
}

/**
 * The all-months table's read, joined into rows. Each month keeps its own
 * movement map and answer map, so a row is matched only against its own month.
 * Exceptional-case stores are read once, unscoped; their rows carry no month.
 * Lives outside the component to keep `loadData` inside its complexity budget.
 */
async function loadAllMonthsView(directoryHandle: DirectoryHandleLike, monthFolders: string[], username: string) {
  const [selection, all, adhocEntries] = await Promise.all([
    loadInspectionTemplateSelection(directoryHandle),
    loadAllMonthsResults(directoryHandle, monthFolders),
    loadAdhocEntriesForEmployeeView(directoryHandle, username, true).catch((err) => {
      logError("xrayInspectionResults:loadAdhocEntries", err);
      return [];
    }),
  ]);
  const activeTemplate = selection?.templateId ? await loadTemplate(directoryHandle, selection.templateId) : null;
  const adhocAnswerItems = await loadAdhocAnswerItems(directoryHandle, adhocEntries);
  const answerKey = (item: ItemAnswer) => `${item.xrayImageId}::${item.answeredBy}`;
  const rows: ResultRow[] = [];
  const answers: ItemAnswer[] = [];
  for (const bundle of all.bundles) {
    const movementById = buildMovementMap(bundle.events);
    const answerByKey = new Map<string, ItemAnswer>();
    for (const item of bundle.answerItems) {
      answerByKey.set(answerKey(item), item);
      answers.push(item);
    }
    for (const entry of bundle.entries) {
      if (entry.status === "replaced") continue;
      rows.push({
        entry,
        movement: buildMovementInfo(entry, movementById.get(entry.xrayImageId)),
        answer: answerByKey.get(`${entry.xrayImageId}::${entry.assignedTo}`) ?? null,
        monthFolder: bundle.monthFolder,
      });
    }
  }
  const adhocAnswerByKey = new Map<string, ItemAnswer>();
  for (const item of adhocAnswerItems) {
    adhocAnswerByKey.set(answerKey(item), item);
    answers.push(item);
  }
  for (const entry of adhocEntries) {
    if (entry.status === "replaced") continue;
    rows.push({
      entry,
      movement: buildMovementInfo(entry, undefined),
      answer: adhocAnswerByKey.get(`${entry.xrayImageId}::${entry.assignedTo}`) ?? null,
    });
  }
  return {
    rows,
    activeTemplate,
    templatesById: await resolveAnswerTemplates(directoryHandle, activeTemplate, answers),
    events: all.bundles.flatMap((bundle) => bundle.events),
    referralRequests: all.bundles.flatMap((bundle) => bundle.referralRequests),
    replacementRequests: all.bundles.flatMap((bundle) => bundle.replacementRequests),
    failedMonths: all.failedMonths,
  };
}

function renderViewSwitcher(
  viewMode: ResultsViewMode,
  setViewMode: (mode: ResultsViewMode) => void
) {
  return (
    <div className="ew-view-switcher" role="group" aria-label="نطاق النتائج">
      <button
        type="button"
        className={`ew-view-seg${viewMode === "active" ? " active" : ""}`}
        onClick={() => setViewMode("active")}
      >
        النتائج
      </button>
      <button
        type="button"
        className={`ew-view-seg${viewMode === "replaced" ? " active" : ""}`}
        onClick={() => setViewMode("replaced")}
      >
        المستبدلة
      </button>
      <button
        type="button"
        className={`ew-view-seg${viewMode === "reassigned" ? " active" : ""}`}
        onClick={() => setViewMode("reassigned")}
      >
        المحالة/المنقولة
      </button>
    </div>
  );
}

/**
 * Reopen-from-results expanded-row action: a second entry point onto the same
 * `reopenSubmittedAnswer` orchestrator the employee queue's reopen button
 * uses. Renders nothing for a row with no submitted answer to reopen — there
 * is nothing to reopen yet.
 */
function ReopenCaseAction({
  row,
  canReopen,
  busy,
  error,
  labels: L,
  onReopen,
}: {
  row: ResultRow;
  canReopen: boolean;
  busy: boolean;
  error: string | null;
  labels: Labels;
  onReopen: (row: ResultRow, reason: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");

  if (!canReopen || !row.answer || row.answer.status !== "submitted") return null;

  return (
    <div className="ew-reopen-case-panel" onClick={(e) => e.stopPropagation()}>
      <div className="ew-reopen-case-title">
        <RotateCw size={15} aria-hidden />
        <span>{L.ew_reopen_case_btn}</span>
      </div>
      {!confirming ? (
        <>
          <p className="ew-quality-note-hint">{L.ew_reopen_case_hint}</p>
          <button
            type="button"
            className="ew-btn-secondary ew-btn-sm"
            onClick={() => setConfirming(true)}
          >
            {L.ew_reopen_case_btn}
          </button>
        </>
      ) : (
        <>
          <textarea
            className="ew-input ew-textarea ew-quality-note-textarea"
            rows={2}
            value={reason}
            placeholder={L.ew_reopen_case_reason_placeholder}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="ew-quality-note-actions">
            <button
              type="button"
              className="ew-btn-primary ew-btn-sm"
              disabled={busy || !reason.trim()}
              onClick={() => onReopen(row, reason.trim())}
            >
              {busy ? L.ew_reopen_case_busy : L.ew_reopen_case_confirm_btn}
            </button>
            <button
              type="button"
              className="ew-btn-secondary ew-btn-sm"
              disabled={busy}
              onClick={() => { setConfirming(false); setReason(""); }}
            >
              {L.ew_reopen_case_cancel_btn}
            </button>
            {error && (
              <span className="ew-quality-note-error" role="alert">
                {error}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * P2-2 expanded-row panel: writable supervisor coaching note on ItemAnswer.qualityNote.
 * Fully independent of the referral/replacement/reopen reviewNotes/DecisionEvent trail
 * (no import from src/data/approvals or src/data/referral here) — deliberately kept
 * visually distinct (amber accent, sticky-note icon) from the plain-text read-only
 * "ملاحظة الاعتماد" reviewNotes column shown in the audit tables of this same file.
 */
function QualityNoteEditor({
  row,
  canEdit,
  saving,
  error,
  labels: L,
  onSave,
}: {
  row: ResultRow;
  canEdit: boolean;
  saving: boolean;
  error: string | null;
  labels: Labels;
  onSave: (row: ResultRow, note: string) => void;
}) {
  const [value, setValue] = useState(row.answer?.qualityNote ?? "");

  return (
    <div className="ew-quality-note-panel" onClick={(e) => e.stopPropagation()}>
      <div className="ew-quality-note-title">
        <StickyNote size={15} aria-hidden />
        <span>{L.ew_quality_note_panel_title}</span>
      </div>
      {!row.answer ? (
        <p className="ew-quality-note-hint">{L.ew_quality_note_no_answer}</p>
      ) : !canEdit ? (
        <p className="ew-quality-note-readonly">
          {row.answer.qualityNote || L.ew_quality_note_empty_readonly}
        </p>
      ) : (
        <>
          <p className="ew-quality-note-hint">{L.ew_quality_note_hint}</p>
          <textarea
            className="ew-input ew-textarea ew-quality-note-textarea"
            rows={2}
            value={value}
            placeholder={L.ew_quality_note_placeholder}
            disabled={saving}
            onChange={(e) => setValue(e.target.value)}
          />
          <div className="ew-quality-note-actions">
            <button
              type="button"
              className="ew-btn-primary ew-btn-sm"
              disabled={saving}
              onClick={() => onSave(row, value)}
            >
              {saving ? L.ew_quality_note_saving : L.ew_quality_note_save}
            </button>
            {error && (
              <span className="ew-quality-note-error" role="alert">
                {error}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function buildAuditColumns(): DataTableCol<AuditRow>[] {
  return [
    { id: "kind", label: "النوع", widthFr: 9, accessor: (row) => row.kind === "replacement" ? "استبدال" : "إحالة/نقل" },
    { id: "status", label: "الحالة", widthFr: 8, accessor: (row) => getAuditStatusLabel(row.status) },
    { id: "xrayImageId", label: "معرف الأشعة", widthFr: 17, alwaysVisible: true, filterKind: "text", accessor: (row) => exportedXrayImageId(row.xrayImageId) },
    { id: "originalXrayImageId", label: "العينة الأصلية", widthFr: 17, filterKind: "text", accessor: (row) => row.originalXrayImageId && exportedXrayImageId(row.originalXrayImageId) },
    { id: "replacementXrayImageId", label: "العينة البديلة", widthFr: 17, filterKind: "text", accessor: (row) => row.replacementXrayImageId && exportedXrayImageId(row.replacementXrayImageId) },
    { id: "fromEmployee", label: "من", widthFr: 10, accessor: (row) => row.fromEmployee },
    { id: "toEmployee", label: "إلى", widthFr: 10, accessor: (row) => row.toEmployee },
    { id: "reason", label: "السبب", widthFr: 22, filterKind: "text", accessor: (row) => row.reason },
    { id: "requestedBy", label: "طلب بواسطة", widthFr: 10, accessor: (row) => row.requestedBy },
    { id: "requestedAt", label: "تاريخ الطلب", widthFr: 13, isDate: true, accessor: (row) => row.requestedAt },
    { id: "reviewedBy", label: "اعتمد بواسطة", widthFr: 10, accessor: (row) => row.reviewedBy },
    { id: "reviewedAt", label: "تاريخ الاعتماد", widthFr: 13, isDate: true, accessor: (row) => row.reviewedAt },
    { id: "reviewNotes", label: "ملاحظة الاعتماد", widthFr: 18, filterKind: "text", accessor: (row) => row.reviewNotes },
    { id: "eventBy", label: "نفذ بواسطة", widthFr: 10, accessor: (row) => row.eventBy },
    { id: "eventAt", label: "تاريخ التنفيذ", widthFr: 13, isDate: true, accessor: (row) => row.eventAt },
  ];
}

function renderAuditCell(column: DataTableCol<AuditRow>, row: AuditRow, meta: CellMeta) {
  const value = column.accessor(row);
  if (!value) return <span className="dt-muted">—</span>;
  if (column.id === "xrayImageId" || column.id === "originalXrayImageId" || column.id === "replacementXrayImageId") {
    return <span className="dt-mono">{value}</span>;
  }
  if (meta.isDate || looksLikeDate(value)) {
    return <span className="dt-cell">{formatDate(value, meta.dateFmt === "date" ? "datetime" : meta.dateFmt)}</span>;
  }
  return <span className="dt-cell">{value}</span>;
}

function buildAuditRows(params: {
  events: DistributionEvent[];
  referralRequests: ReferralRequest[];
  replacementRequests: ReplacementRequest[];
  canSeeAll: boolean;
  username: string;
  mode: ResultsViewMode;
}): AuditRow[] {
  const { events, referralRequests, replacementRequests, canSeeAll, username, mode } = params;
  if (mode === "active") return [];

  if (mode === "reassigned") {
    return referralRequests
      .flatMap((request) =>
        request.xrayImageIds.map<AuditRow>((xrayImageId) => ({
          id: `${request.requestId}:${xrayImageId}`,
          kind: "referral",
          status: request.status,
          xrayImageId,
          originalXrayImageId: null,
          replacementXrayImageId: null,
          fromEmployee: request.fromEmployee,
          toEmployee: request.toEmployee,
          requestedBy: request.requestedBy,
          requestedAt: request.requestedAt,
          reason: request.reason,
          reviewedBy: request.reviewedBy ?? null,
          reviewedAt: request.reviewedAt ?? null,
          reviewNotes: request.reviewNotes ?? null,
          eventBy: request.status === "approved" ? request.reviewedBy ?? null : null,
          eventAt: request.status === "approved" ? request.reviewedAt ?? null : null,
        }))
      )
      .filter((row) => canSeeAll || row.fromEmployee === username || row.toEmployee === username || row.requestedBy === username)
      .sort(sortAuditRows);
  }

  const requestOriginalIds = new Set(replacementRequests.map((request) => request.originalXrayImageId));
  const requestRows = replacementRequests.map<AuditRow>((request) => ({
    id: request.requestId,
    kind: "replacement",
    status: request.status,
    xrayImageId: request.originalXrayImageId,
    originalXrayImageId: request.originalXrayImageId,
    replacementXrayImageId: request.replacementXrayImageId,
    fromEmployee: request.employeeUsername,
    toEmployee: request.employeeUsername,
    requestedBy: request.requestedBy,
    requestedAt: request.requestedAt,
    reason: request.reason,
    reviewedBy: request.reviewedBy ?? null,
    reviewedAt: request.reviewedAt ?? null,
    reviewNotes: request.reviewNotes ?? null,
    eventBy: request.status === "approved" ? request.reviewedBy ?? null : null,
    eventAt: request.status === "approved" ? request.reviewedAt ?? null : null,
  }));

  const directEventRows = events
    .filter((event) => event.eventType === "replaced" && !requestOriginalIds.has(event.xrayImageId))
    .map<AuditRow>((event) => ({
      id: event.eventId,
      kind: "replacement",
      status: "executed",
      xrayImageId: event.xrayImageId,
      originalXrayImageId: event.xrayImageId,
      replacementXrayImageId: event.replacedById ?? null,
      fromEmployee: event.assignedTo,
      toEmployee: event.assignedTo,
      requestedBy: event.eventBy,
      requestedAt: event.eventAt,
      reason: event.notes ?? null,
      reviewedBy: null,
      reviewedAt: null,
      reviewNotes: null,
      eventBy: event.eventBy,
      eventAt: event.eventAt,
    }));

  return [...requestRows, ...directEventRows]
    .filter((row) => canSeeAll || row.fromEmployee === username || row.toEmployee === username || row.requestedBy === username)
    .sort(sortAuditRows);
}

function sortAuditRows(a: AuditRow, b: AuditRow): number {
  const aTime = a.eventAt ?? a.reviewedAt ?? a.requestedAt ?? "";
  const bTime = b.eventAt ?? b.reviewedAt ?? b.requestedAt ?? "";
  return bTime.localeCompare(aTime);
}

function getAuditStatusLabel(status: AuditRow["status"]): string {
  if (status === "pending") return "معلق";
  if (status === "approved") return "مقبول";
  if (status === "denied") return "مرفوض";
  return "منفذ مباشرة";
}

function buildDefaultReferralColConfig(sampleColumns: DataTableCol<DistributionEntry>[]): ColConfig {
  const visible = new Set(SAMPLE_DEFAULT_VISIBLE);
  return {
    order: sampleColumns.map((column) => column.id),
    hidden: sampleColumns.filter((column) => !visible.has(column.id)).map((column) => column.id),
    dateFmt: {},
    widths: {},
  };
}

function loadLocalReferralColConfig(): ColConfig | null {
  return null;
}

/**
 * The sample columns in the referrals layout's ORDER — all of them, hidden ones
 * included.
 *
 * This used to also drop the hidden ones, which is why the table below had no
 * column picker: a picker over a set that had already been filtered somewhere
 * else can hide more columns but cannot reveal one, and a control that only
 * works in one direction is worse than none. Visibility is now `defaultVisible`
 * plus this table's own picker (see `orderedSampleColumnIds` /
 * `defaultVisibleSampleColumnIds`), so the default look is unchanged and every
 * column is reachable.
 */
function orderSampleColumns(
  sampleColumns: DataTableCol<DistributionEntry>[],
  config: ColConfig | null
): DataTableCol<DistributionEntry>[] {
  const cfg = config ?? buildDefaultReferralColConfig(sampleColumns);
  // Reconcile the saved order with the current columns so a newly added sample column
  // (e.g. submittedAt) is appended instead of dropped.
  const known = new Set(sampleColumns.map((c) => c.id));
  const kept = cfg.order.filter((id) => known.has(id));
  const keptSet = new Set(kept);
  const appended = sampleColumns.filter((c) => !keptSet.has(c.id)).map((c) => c.id);
  return [...kept, ...appended]
    .map((id) => sampleColumns.find((column) => column.id === id))
    .filter((column): column is DataTableCol<DistributionEntry> => Boolean(column));
}

/** Which of those start visible — the referrals layout's own answer. */
function defaultVisibleSampleColumnIds(
  sampleColumns: DataTableCol<DistributionEntry>[],
  config: ColConfig | null
): string[] {
  const cfg = config ?? buildDefaultReferralColConfig(sampleColumns);
  return orderSampleColumns(sampleColumns, config)
    .filter((column) => !cfg.hidden.includes(column.id))
    .map((column) => column.id);
}

function getSampleColumnValue(
  row: ResultRow,
  column: DataTableCol<DistributionEntry>,
  templatesById: ReadonlyMap<string, TemplateSchema>,
  fallbackTemplate: TemplateSchema | null,
  labels: Labels,
  stageMappings?: StageAliasMappings
): string | null {
  if (column.id === "stage") return formatStageLabel(row.entry.row.stage, stageMappings);
  if (column.id === "movementStatus") return getMovementStatusLabel(row.movement.status);
  if (column.id === "movementFrom") return row.movement.from === null ? null : userDisplayName(row.movement.from);
  if (column.id === "movementTo") return row.movement.to === null ? null : userDisplayName(row.movement.to);
  if (column.id === "answerStatus") {
    const rowTemplate = resolveTemplateForAnswer(row.answer, templatesById, fallbackTemplate);
    return getAnswerStatusLabel(row.answer, row.entry.status, rowTemplate, labels);
  }
  if (column.id === "submittedAt") return row.answer?.submittedAt ?? null;
  return column.accessor(row.entry);
}

/**
 * A submitted "لا يوجد صورة" answer is real work done — the template makes it
 * a valid, complete submission — but it is not a finished inspection: there
 * is nothing to inspect until an image turns up. It shows as
 * `status_on_hold` ("معلق") rather than `status_completed`, distinct from
 * both a true completion and an untouched assignment.
 */
function getAnswerStatusLabel(
  answer: ItemAnswer | null,
  entryStatus: string,
  template: TemplateSchema | null,
  labels: Labels
): string {
  return answerStatusLabel(displayAnswerState(entryStatus, answer, template), labels);
}

function formatAnswerValue(field: TemplateField, value: string | number | boolean | null): string | null {
  if (value === null || value === "") return null;
  if (typeof value === "boolean") return value ? "نعم" : "لا";
  if (field.type === "date") return String(value);
  return String(value);
}

/** Results shows rows the user was moved away from/to (see isVisibleToUser), but the
 *  mirror holds only entries currently assigned to them -- unlike XrayReferrals, which
 *  lists current assignments only. Mirrors buildMovementMap/buildMovementInfo's from/to. */
function hasMovementTouching(events: DistributionEvent[], username: string): boolean {
  return events.some(
    (event) =>
      event.eventType === "reassigned" &&
      (event.assignedTo === username || event.reassignedTo === username)
  );
}

function buildMovementMap(events: DistributionEvent[]): Map<string, DistributionEvent> {
  const movementById = new Map<string, DistributionEvent>();
  for (const event of events) {
    if (event.eventType !== "reassigned") continue;
    movementById.set(event.xrayImageId, event);
  }
  return movementById;
}

function buildMovementInfo(
  entry: DistributionEntry,
  reassignedEvent: DistributionEvent | undefined
): MovementInfo {
  if (entry.status === "replaced") {
    return {
      status: "replaced",
      from: entry.assignedTo,
      to: entry.replacedById,
      at: entry.lastEventAt,
      by: null,
    };
  }
  if (reassignedEvent) {
    return {
      status: "reassigned",
      from: reassignedEvent.assignedTo,
      to: reassignedEvent.reassignedTo ?? entry.assignedTo,
      at: reassignedEvent.eventAt,
      by: reassignedEvent.eventBy,
    };
  }
  return {
    status: "normal",
    from: null,
    to: null,
    at: null,
    by: null,
  };
}

/** True for a row assigned through an ad-hoc import rather than the real
 *  monthly sampling pipeline — see `adhocImportEmployeeView.ts`. */
function isAdhocEntry(entry: DistributionEntry): entry is AdhocDistributionEntry {
  return typeof (entry as AdhocDistributionEntry).adhocImportId === "string";
}

function isVisibleToUser(
  entry: DistributionEntry,
  movement: MovementInfo,
  username: string
): boolean {
  return (
    entry.assignedTo === username ||
    movement.from === username ||
    movement.to === username
  );
}

function getMovementStatusLabel(status: MovementInfo["status"]): string {
  if (status === "replaced") return "مستبدلة";
  if (status === "reassigned") return "محالة/منقولة";
  return "عادية";
}
