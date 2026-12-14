import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarOff, X } from "lucide-react";
import { readSession } from "../../../../../auth/authSession";
import { usePermissions } from "../../../../../auth/usePermissions";
import { PageHeader } from "../../../../../components/PageHeader/PageHeader";
import { ConfirmDialog } from "../../../../../components/ConfirmDialog/ConfirmDialog";
import { EmptyState, ErrorState, LoadingState } from "../../../../../components/StateViews/StateViews";
import { logError, logRejection } from "../../../../../data/storage/errorLogger";
import { resolveErrorCode } from "../../../../../data/storage/errorCodes";
import { thrownErrorText, userFacingErrorText } from "../../../../../data/storage/writeErrorText";
import {
  loadEmployeeAnswers,
  upsertItemAnswer,
  upsertItemAnswerOnBehalf,
} from "../../../../../data/answers/answerStorage";
import { timeAnswerStep } from "../../../../../data/answers/answerTimings";
import { getAnswerSubmitMode, requestAnswerFlush, submitAnswerLocalFirst } from "../../../../../data/answers/answerOutbox";
import { clearAnswerDraftAndLegacy } from "../../../../../data/answers/answerDraftStore";
import { forgetLastOpenSample, pickAutoSelectId, readLastOpenSample, rememberLastOpenSample } from "../../../../../data/answers/lastOpenSampleStore";
import { answerFolderForEntry, legacyPanelDraftKey, panelDraftKey } from "./XrayReferrals/answerRouting";
import { reopenSubmittedAnswer } from "../../../../../data/answers/reopenAnswer";
import { MonthClosedError } from "../../../../../data/population/monthLock";
import { getLabels } from "../../../../../data/labels/labelsStore";
import { useVisibleUnsavedWorkMonthGuard } from "../../../../../hooks/useVisibleUnsavedWorkMonthGuard";
import { useUnsavedWork } from "../../../../../hooks/useUnsavedWork";
import type { AnswerSaveOutcome, FieldAnswer, ItemAnswer } from "../../../../../data/answers/answerTypes";
import { isAnswerQueuedPending, loadPendingAnswerRecords } from "../../../../../data/answers/answerLocalMirror";
import { ADHOC_MONTH_FOLDER_PREFIX, adhocMonthFolder } from "../../../../../data/adhocImport/adhocImportModel";
import { useHeldPriority } from "../../../../../data/priorityLock/PriorityLockContext";
import { overlayPendingAnswers } from "../../../../../data/answers/overlayPendingAnswers";
import {
  loadOrDeriveDistributionCurrentStrictForRead,
  readDistributionLogStamp,
} from "../../../../../data/distribution/distributionStorage";
import {
  notifyLocalDataChange,
  subscribeToDataChange,
  ALL_DATA_REFRESH_FAMILIES,
  answersMayConcern,
  type DataRefreshFamily,
} from "../../../../../data/workspace/dataRefreshSignal";
import {
  registerBootSources,
  markBootSourceLoading,
  markBootSourceLoaded,
  markBootSourceError,
} from "../../../../../data/workspace/bootProgress";
import type { DistributionEntry } from "../../../../../data/distribution/distributionTypes";
import { submitReassignmentRequests } from "../../../../../data/referral/submitReassignment";
import { assignUndistributedCases } from "../../../../../data/referral/assignUndistributed";
import { isReassignEligible } from "../../../../../data/referral/planReassignment";
import { submittedCaseIds } from "./XrayReferrals/answeredCases";
import { isNoImageSubmission } from "../../../../../data/answers/noImageAnswer";
import { appendWorkspaceAction, recordAction } from "../../../../../data/audit/actionLog";
import type { ReplacementIndexRow } from "../../../../../data/population/replacementIndexTypes";
import type { StageAliasMappings } from "../../../../../data/population/populationConfig";
import { useWorkspaceStageMappings } from "../../../../../hooks/useWorkspaceStageMappings";
import { adhocScopeExportLabel, filterByAdhocScope, useAdhocScope } from "../../../../../data/month/adhocScope";
import { useGlobalMonth } from "../../../../../data/month/useGlobalMonth";
import {
  loadSampleMaster,
} from "../../../../../data/sampling/sampleStorage";
import { isMirrorTrustedForEvents, loadEmployeeSampleMirror } from "../../../../../data/samples/sampleMirrorStorage";
import type { SampleMasterData } from "../../../../../data/sampling/sampleTypes";
import {
  displayXrayImageId,
  isAdhocEntry,
} from "../../../../../data/adhocImport/adhocImportEmployeeView";
import { monthFolderForEntry } from "../../../../../data/adhocImport/adhocImportEmployeeView";
import { beginAdhocReads } from "./adhocReads";
import {
  loadTemplate,
  loadTemplateIndex,
} from "../../../../../data/templates/templateStorage";
import {
  loadInspectionTemplateSelection,
  saveInspectionTemplateSelection,
} from "../../../../../data/templates/templateSelectionStorage";
import type { TemplateSchema } from "../../../../../data/templates/templateTypes";
import {
  resolveAnswerTemplates,
  resolveTemplateForAnswer,
} from "../../../../../data/templates/templateAnswerResolution";
import type { DirectoryHandleLike } from "../../../../../data/storage/fileSystemAccess";
import DataTable, {
  type CellMeta,
  type ColConfig,
  type DataTableCol,
} from "../../../../../components/DataTable";
import { formatDate } from "../../../../../components/DataTable/utils";
import { resolveDateFormat } from "../../../../../data/preferences/hijriDateStore";
import { useHijriDates } from "../../../../../data/preferences/useHijriDates";
import {
  loadAdminBrowsePreset,
  loadUserBrowsePreset,
} from "../../../../../data/preferences/browsePresetStorage";
import {
  getPendingReferralIds,
  getPendingReplacementIds,
  hasPendingTransferOnCase,
  loadReferralLog,
  loadReplacementLog,
} from "../../../../../data/referral/referralStorage";
import { submitReopenRequest } from "../../../../../data/referral/requestReopen";
import { ReopenFilteredButton } from "./XrayReferrals/ReopenFilteredButton";
import { approveOwnReferrals } from "./XrayReferrals/approveOwnRequest";
import { useLabels } from "../../../../../data/labels/useLabels";
import type { Labels } from "../../../../../data/labels/labelsStore";
import { formatStageLabel } from "../../../../../data/population/stageHelpers";
import type { PreparedPopulationRow } from "../../../../../data/population/populationTypes";
import {
  CaseFilterBar,
  QUEUE_SCOPE_ALL,
  buildQueueScopeOptions,
  QueueToolbar,
  ReassignSelectionBar,
  ReassignModal,
  SampleDetailPanel,
  StatusBadge,
  ReferralWorkspaceShell,
  PanelAuthoringNotice,
  resolvePanelAuthoring,
  ReplacementDialog,
  SELECT_COL_ID,
  DEFAULT_VISIBLE,
  buildXrayColumns,
  buildReferralTableColumns,
  buildDefaultColConfig,
  loadLocalColConfig,
  getVisibleReferralColumns,
  isCompletedOnShare,
  REFERRALS_PRESET_KEY,
  XrQueueToolbarExtras,
} from "./XrayReferrals/subComponents";
import {
  buildReferralColumnPreset,
  persistReferralColumnPreset,
  persistReferralSplitRatio,
  resolveReferralColumnPreset,
} from "./XrayReferrals/columnPreset";
import { computePersonalStats } from "./XrayReferrals/personalStats";
import { useCaseFilter } from "./XrayReferrals/caseFilter";
import { MoveCasesButton } from "./XrayReferrals/MoveCasesButton";
import { isUndistributedEntry, undistributedEntries } from "./XrayReferrals/undistributedEntries";
import { buildAnswerStatusFilter } from "./XrayReferrals/answerStatusFilter";
import { createQueueSelection } from "./XrayReferrals/queueSelection";
import { useLocalSubmissionGuard } from "./XrayReferrals/localSubmissions";
import { useReplacementFlow } from "./XrayReferrals/useReplacementFlow";
import QueueSplitResizer from "./XrayReferrals/QueueSplitResizer";
import PendingAnswersBanner from "./XrayReferrals/PendingAnswersBanner";
import PendingCorrections from "./XrayReferrals/PendingCorrections";
import { DEFAULT_QUEUE_SPLIT } from "../../../../../data/preferences/queueSplitStore";
import "./XrayReferrals/XrayReferrals.css";

// ── Column definitions ────────────────────────────────────────────────────────

const COL_KEY = "xray_ref_cols_v4";

// ── Main component ────────────────────────────────────────────────────────────

type Props ={ directoryHandle: DirectoryHandleLike };
type LoadState = "idle" | "loading" | "ready" | "error";
export type StatusMsg = { type: "ok" | "error"; text: string } | null;
// Exported (not just used locally) so the moved ReferralStatsStrip/ReplacementDialog
// sub-components in ./XrayReferrals/subComponents.tsx can `import type` them back —
// this component's state shape itself is unchanged.
export type PersonalStats = {
  assigned: number;
  submitted: number;
  /** Submitted "لا يوجد صورة" — real, valid work, but not a finished
   *  inspection (see isOnHoldEntry). Excluded from `submitted`. */
  onHold: number;
  notStarted: number;
  /** Submitted in this browser but not yet on the shared folder — not counted in `submitted`. */
  unsent: number;
  replaced: number;
  active: number;
  completionPct: number;
  /** «المنجز اليوم»: rows finished today (local day), by the tracking tab's
   *  «مكتملة في هذا اليوم» rule — hold excluded. */
  completedToday: number;
};
/** `daysRemaining` is the assignment window in WORKING days (Sun–Thu) since
 *  DERIVE_VERSION 5 (C3) — `EmployeeQuota.daysRemainingAtAssignment`. */
export type PersonalQuota = { dailyQuota: number; daysRemaining: number; sampleCount: number } | null;
export type ReplacementDialogState = {
  entry: DistributionEntry;
  recommended: ReplacementIndexRow[];
  all: ReplacementIndexRow[];
  /**
   * Idempotency key for the non-recommended (approval-required) branch of
   * `handleReplace`, stable across retries of the same confirm click — same
   * shape and reason as `ReassignModalState.sourceRequestId` above. Generated
   * once when the dialog opens (`openReplacementDialog`) and reused on every
   * retry so a partial-failure retry never creates a second copy of a request
   * already durably written for this exact candidate pairing; a genuinely new
   * dialog open (after this one closes) gets a fresh id, so a later request
   * for the same original/replacement pair is never mistaken for a replay.
   */
  requestId: string;
} | null;
// Exported so subComponents.tsx's ReassignModal can `import type` it back.
export type ReassignModalState = {
  /** IDs to reassign. The three entry points differ ONLY in how this list is
   * built — one sample from the inspection panel, a manual multi-select, or
   * every row currently matching the filter/search (all pages, not just the
   * visible one) — and then share one dialog, one submit path and one
   * approval. `source` is presentation/audit metadata, never behaviour. */
  xrayImageIds: string[];
  source: "single" | "selected" | "filtered";
  /** Idempotency key, stable across retries of the same confirm click so a
   * partial-failure retry never creates a second copy of a request already
   * durably written for this batch (see submitReassignmentRequests). */
  sourceRequestId: string;
} | null;

// Task 6: rows with an outstanding referral/replacement request, or that were
// actually replaced, are no longer hidden from the queue — they're shown with
// a distinct color instead. Pure helper (no closure state beyond its params),
// so it lives at module scope alongside the other pure helpers in this file.
function rowStatusClass(
  entry: DistributionEntry,
  pendingReferralIds: Set<string>,
  pendingReplacementIds: Set<string>
): string | undefined {
  if (entry.status === "replaced") return "dt-tr--resolved";
  if (pendingReferralIds.has(entry.xrayImageId) || pendingReplacementIds.has(entry.xrayImageId)) {
    return "dt-tr--pending";
  }
  return undefined;
}

/**
 * Whether the immediate-replace flow may open for `entry`: the request's own
 * owner, still pending (not yet replaced/completed/etc.), and — the UI
 * safety net — no replacement request already outstanding for it.
 * `appendReplacementRequest`'s non-recommended branch writes to the referral
 * store, not a distribution event, so `entry.status` alone stays "pending"
 * the whole time a request sits in the approval queue; checking
 * `pendingReplacementIds` here is what actually catches that. Shared by
 * `openReplacementDialog`'s own guard and the panel's `onReplace` render
 * condition so the two can never drift apart.
 */
function canOpenReplacementDialog(
  entry: DistributionEntry,
  username: string,
  canRequestReplacement: boolean,
  pendingReplacementIds: Set<string>
): boolean {
  return (
    canRequestReplacement
    && entry.assignedTo === username
    && entry.status === "pending"
    && !pendingReplacementIds.has(entry.xrayImageId)
  );
}

type BootSourceDescriptor = { key: string; labelEn: string; labelAr: string };

/**
 * Named on-disk sources `loadData`'s single fetch pass below actually reads
 * for this user -- feeds the post-login boot-progress checklist
 * (`src/data/workspace/bootProgress.ts`) so a viewer can see which real files
 * this landing sub-tab's own load touched. Pure reporting: it never changes
 * what `loadData` fetches. `referrals_requests` covers BOTH `loadReferralLog`
 * and `loadReplacementLog` -- they read the exact same underlying per-employee
 * `*.answers.json` (referralRequests/replacementRequests live on
 * `EmployeeAnswerFile`, see answerStorage.ts) and per-supervisor
 * `*.decisions.json` files, just folded differently, so representing them as
 * two separate "loading" entries would misrepresent them as distinct reads.
 * Its `labelEn` names both current on-disk folders relative to the month's
 * sample root -- `2-samples/{month}/2-employees/` (getSampleEmployeeDir, via
 * answerStorage.ts's loadAllEmployeeFiles) and `2-samples/{month}/3-approvals/`
 * (getSampleApprovalsDir, via approvalStorage.ts's loadAllSupervisorDecisions),
 * per workspacePaths.ts's SAMPLE_SUBFOLDERS. Both have unnumbered legacy
 * fallbacks the loaders still read; the label names the current layout.
 * `referrals_sample_mirror` is only included for personal-scope users
 * (`!canSeeAll`) -- oversight users never call `loadEmployeeSampleMirror`
 * (see loadData below), matching that same branch exactly.
 *
 * KNOWN IMPRECISION since the Design B step-3 inversion: this list is
 * registered BEFORE loadData knows which path it will take, and a personal
 * scope user whose mirror is current now reads neither `sample.master.json`
 * nor `distribution.current.json`. Those two keys are still reported as
 * loaded on that path. Deliberate: the checklist's contract is "the data
 * behind this source is available", which the mirror satisfies for both, and
 * the alternative -- registering sources only once the path is known --
 * would mean registering them AFTER the first await, which is exactly the
 * effect-ordering shape this area has regressed on before (v59.190-197).
 */
function referralsBootSources(username: string, canSeeAll: boolean): BootSourceDescriptor[] {
  return [
    { key: "referrals_sample_master", labelEn: "sample.master.json", labelAr: "العينة الرئيسية" },
    {
      key: "referrals_requests",
      labelEn: "2-employees/*.answers.json + 3-approvals/*.decisions.json",
      labelAr: "طلبات الإحالة والاستبدال",
    },
    { key: "referrals_distribution", labelEn: "distribution.current.json", labelAr: "توزيع العينات" },
    ...(canSeeAll
      ? []
      : [{ key: "referrals_sample_mirror", labelEn: `${username}.samples.json`, labelAr: "نسخة عيناتي" }]),
    { key: "referrals_answers", labelEn: `${username}.answers.json`, labelAr: "إجاباتي" },
    { key: "referrals_adhoc", labelEn: "adhoc-imports.index.json", labelAr: "الاستيرادات اليدوية" },
  ];
}

/**
 * The queue table's cell renderer, as a factory over the pieces of component
 * state it reads. Module-level on purpose: it is pure with respect to those
 * inputs, and keeping it out of the component body keeps `XrayReferrals` inside
 * the repo's `max-lines-per-function` regression budget.
 */
function createRenderCell(deps: {
  selectedIds: Set<string>;
  toggleSelect: (id: string, checked: boolean) => void;
  answersMap: Map<string, ItemAnswer>;
  stageMappings: StageAliasMappings | undefined;
  template: TemplateSchema | null;
  /** Optional: every template actually referenced by a loaded answer — see
   *  templateAnswerResolution.ts. Resolved per row below, so an answer
   *  submitted under a since-swapped template still classifies correctly
   *  instead of reading against the wrong (active) template's field ids. */
  templatesById?: ReadonlyMap<string, TemplateSchema>;
  labels: Labels;
  /** `${xrayImageId}::${assignee}` keys submitted on this device but not yet on the share. */
  unsyncedKeys?: ReadonlySet<string>;
  /** The «هجري / ميلادي» switch — see hijriDateStore.ts. */
  hijriDates: boolean;
}) {
  const { selectedIds, toggleSelect, answersMap, stageMappings, template, templatesById, labels: L, unsyncedKeys, hijriDates } = deps;
  return function renderCell(
    col: DataTableCol<DistributionEntry>,
    entry: DistributionEntry,
    { isDate, dateFmt }: CellMeta
  ) {
    if (col.id === SELECT_COL_ID) {
      // Design handoff §3: the select column DISABLES a row that cannot be
      // reassigned rather than omitting its checkbox. Eligibility is the same
      // predicate the selection bar counts with and the submit path enforces
      // (planReassignment.ts), so a tickable box always means "this click will
      // actually request this sample". Previously only "replaced" was excluded
      // and a completed row rendered a live checkbox the planner then silently
      // dropped — the drift this shares an implementation to prevent.
      const eligible = isReassignEligible(entry);
      return (
        <input
          type="checkbox"
          className="ew-row-check"
          checked={eligible && selectedIds.has(entry.xrayImageId)}
          disabled={!eligible}
          onChange={(e) => toggleSelect(entry.xrayImageId, e.target.checked)}
          onClick={(e) => e.stopPropagation()}
          aria-label={
            eligible
              ? `تحديد ${displayXrayImageId(entry)}`
              : L.ew_row_select_blocked_aria.replace("{id}", displayXrayImageId(entry))
          }
        />
      );
    }
    if (col.id === "xrayImageId") {
      return (
        <span className="dt-mono ew-xray-id-cell">
          {displayXrayImageId(entry)}
          {isAdhocEntry(entry) && (
            <span className="ew-adhoc-badge" title={`${L.badge_adhoc_import_title}: ${entry.adhocFileName}`}>
              {L.badge_adhoc_import}
            </span>
          )}
        </span>
      );
    }
    if (col.id === "answerStatus") {
      const key = `${entry.xrayImageId}::${entry.assignedTo}`;
      const answer = answersMap.get(key);
      const rowTemplate = templatesById ? resolveTemplateForAnswer(answer, templatesById, template) : template;
      return <StatusBadge answer={answer} entryStatus={entry.status} template={rowTemplate} labels={L} unsynced={unsyncedKeys?.has(key)} />;
    }
    const raw = col.id === "stage"
      ? formatStageLabel(entry.row.stage, stageMappings)
      : col.accessor(entry);
    if (!raw) return <span className="dt-muted">{L.value_empty}</span>;
    // The expert observation timestamp is shown with date AND time by default.
    if (col.id === "submittedAt") {
      return <span className="dt-cell">{formatDate(raw, dateFmt === "date" ? "datetime" : dateFmt)}</span>;
    }
    if (isDate) return <span className="dt-cell">{formatDate(raw, resolveDateFormat(col.id, dateFmt, hijriDates))}</span>;
    return <span className="dt-cell">{raw}</span>;
  }
}

/**
 * Arabic text for an error THROWN by a workspace write.
 *
 * Raw thrown-error text is internal English (Chromium DOMException wording,
 * safeWrite validation strings) and has no place in an Arabic UI, and a closed
 * month is a rule rather than a fault, so it gets its own sentence. Shared by
 * every mutating handler below, which previously each carried their own copy of
 * this three-line ternary plus the same paragraph explaining it.
 */
function thrownWriteErrorText(error: unknown): string {
  return error instanceof MonthClosedError
    ? getLabels().msg_month_closed_write_blocked
    : thrownErrorText(error);
}

/**
 * The write behind a submit. A self-answer in `outbox` mode lands on this
 * device first and the share write happens in the background
 * (`requestAnswerFlush`); if browser storage is unavailable it falls back to
 * the synchronous share write, never a false "saved". Sync mode and answering
 * on someone else's behalf keep the direct write.
 */
async function submitAnswer(
  directoryHandle: DirectoryHandleLike, folder: string, forUser: string, username: string, item: ItemAnswer,
): Promise<{ result: { ok: true } | { ok: false; error: string }; savedLocallyOnly: boolean }> {
  if (forUser !== username) {
    return { result: await upsertItemAnswerOnBehalf(directoryHandle, folder, forUser, item, username), savedLocallyOnly: false };
  }
  if (getAnswerSubmitMode() === "outbox") {
    const outcome = await submitAnswerLocalFirst(folder, forUser, item);
    if (outcome.stored) {
      requestAnswerFlush(directoryHandle, username);
      return { result: { ok: true }, savedLocallyOnly: true };
    }
  }
  return { result: await upsertItemAnswer(directoryHandle, folder, forUser, item), savedLocallyOnly: false };
}

/**
 * The inspection panel's "submit answers" write.
 *
 * Two write paths, chosen by WHOSE assignment this is. A self-answer goes
 * through `upsertItemAnswer` exactly as before. Answering for someone else goes
 * through `upsertItemAnswerOnBehalf`, which files the item in the ASSIGNEE's
 * answer file, pins `answeredBy` to them, and records the real author in
 * `answeredOnBehalfBy` plus an append-only history entry. There is deliberately
 * no third path: the on-behalf write is the same CAS/lock/verify cycle as any
 * other, and inventing a parallel one is how attribution and answers drift
 * apart.
 *
 * Module-level for the same budget reason as `createReopenHandlers` below.
 *
 * @internal Exported only so the local-first branch can be tested directly.
 */
// eslint-disable-next-line react-refresh/only-export-components -- test seam, not a component export
export function createSaveAnswerHandler(deps: {
  directoryHandle: DirectoryHandleLike;
  username: string;
  role: string;
  activeTpl: TemplateSchema | null;
  selMonth: string;
  canSubmitAnswers: boolean;
  canAnswerOnBehalf: boolean;
  setAnswers: React.Dispatch<React.SetStateAction<ItemAnswer[]>>;
  setStatusMsg: (msg: StatusMsg) => void;
  /** Raised across this handler's OWN broadcast so the view's subscription
   *  (see XrayReferrals' subscribeToDataRefresh effect) skips it: `setAnswers`
   *  below has already reconciled this view exactly, and a second full read
   *  per submission is pure cost. Correct only while `notifyLocalDataChange`
   *  delivers synchronously — `window.dispatchEvent` does. Passed as a ref
   *  (not read here during render — only inside the async `handleSave` this
   *  factory returns, i.e. from the eventual submit-button click) the same
   *  way `createReopenHandlers` below is already exempted at its call site. */
  ownBroadcastRef: React.RefObject<boolean>;
  /** Cleared on a successful submit: the row's answers are on disk, so the
   *  month-switch guard and the vanished-row draft retention must stop
   *  treating them as work at risk. */
  setDirtyEntryId: (id: string | null) => void;
  /** A1: remember this successful submit so a stale in-flight reload cannot downgrade it. */
  recordLocalSubmission: (item: ItemAnswer, savedLocallyOnly: boolean) => void;
  /** Marks (`true`) or clears (`false`) a row as submitted on this device but
   *  not yet on the share, so its badge reads «قيد الحفظ» instead of «مكتملة». */
  markUnsynced?: (key: string, unsynced: boolean) => void;
  /** True when THIS user has a transfer/replacement request on the case still
   *  awaiting a decision. Approving it moves or retires the case, and an answer
   *  submitted meanwhile stays filed under this user — invisible to everyone
   *  else, and unseen by the approval's own answered check while it is still
   *  in this browser's outbox (field report 2026-12-01). */
  hasOwnPendingRequest?: (xrayImageId: string) => boolean;
  /** The same question asked of the share right before saving, for the case's
   *  assignee and in the case's own folder — see `hasPendingTransferOnCase`. */
  hasPendingRequestOnDisk?: (xrayImageId: string, assignee: string) => Promise<boolean>;
}) {
  const {
    directoryHandle, username, role, activeTpl, selMonth,
    canSubmitAnswers, canAnswerOnBehalf, setAnswers, setStatusMsg,
    ownBroadcastRef, setDirtyEntryId, recordLocalSubmission, markUnsynced, hasOwnPendingRequest,
    hasPendingRequestOnDisk,
  } = deps;
  return async function handleSave(
    entry: DistributionEntry, ans: FieldAnswer[]
  ): Promise<AnswerSaveOutcome> {
    const xrayImageId = entry.xrayImageId;
    const forUser = entry.assignedTo;
    if (!canSubmitAnswers) {
      const text = "لا تملك صلاحية تقديم الإجابات، أو أن مساحة العمل للقراءة فقط.";
      setStatusMsg({ type: "error", text });
      return { ok: false, message: text };
    }
    // Handler-boundary check for the on-behalf case, mirroring every other
    // mutating handler here: the panel is already gated at render
    // (resolvePanelAuthoring), but a stale panel must not be able to write.
    if (forUser !== username && !canAnswerOnBehalf) {
      const text = getLabels().msg_answer_on_behalf_denied;
      setStatusMsg({ type: "error", text });
      return { ok: false, message: text };
    }
    // Same stranding as a pending request: a retired case is seen by nobody, so its answer would be too.
    if (entry.status === "replaced") {
      const text = getLabels().ew_answer_blocked_replaced;
      setStatusMsg({ type: "error", text });
      return { ok: false, message: text };
    }
    if ((forUser === username && hasOwnPendingRequest?.(xrayImageId))
      || (await hasPendingRequestOnDisk?.(xrayImageId, forUser))) {
      const text = getLabels().ew_answer_blocked_pending_request;
      setStatusMsg({ type: "error", text });
      return { ok: false, message: text };
    }
    // No on-disk month selected → the upsert target folder would be "" (writes
    // to the workspace root). Bail before touching disk.
    if (!activeTpl || !selMonth) return { ok: false, message: getLabels().ip_msg_save_failed_generic };
    const now  = new Date().toISOString();
    const item: ItemAnswer = {
      xrayImageId, templateId: activeTpl.templateId, templateVersion: activeTpl.version,
      answers: ans, lastSavedAt: now,
      // The ASSIGNEE, always — even when a supervisor authored this. `answeredBy`
      // is the `${xrayImageId}::${assignedTo}` join key, not attribution; the
      // real author is recorded by upsertItemAnswerOnBehalf (see answerTypes.ts).
      submittedAt: now, answeredBy: forUser,
      status: "submitted",
    };
    try {
      const folder = answerFolderForEntry(entry, selMonth);
      const { result, savedLocallyOnly } = await submitAnswer(directoryHandle, folder, forUser, username, item);
      if (result.ok) {
        // AFTER the write, inside its ok branch. An on-behalf submission is a
        // distinct action type rather than a flag on the ordinary one so it can
        // be filtered for on its own, and it names BOTH parties: the actor is
        // the real author, `target` the sample, and `details.assignee` the
        // person whose assignment it was. Neither is derivable from the other
        // once `answeredBy` has been pinned to the assignee (answerTypes.ts).
        //
        // `assignee` is omitted on the SELF path rather than repeated: there it
        // equals `actor` by construction, and this is the highest-volume entry
        // in the log (~6,500/month) — every redundant field is paid for on
        // every append, in a file that is read and rewritten whole.
        const onBehalf = forUser !== username;
        recordAction(directoryHandle, username, role,
          onBehalf ? "answer-submitted-on-behalf" : "answer-submitted",
          {
            monthFolderName: folder,
            target: xrayImageId,
            details: onBehalf
              ? { assignee: forUser, templateId: activeTpl.templateId }
              : { templateId: activeTpl.templateId },
          });
        recordLocalSubmission(item, savedLocallyOnly);
        markUnsynced?.(`${xrayImageId}::${forUser}`, savedLocallyOnly);
        setAnswers((prev) => [
          ...prev.filter((a) => !(a.xrayImageId === xrayImageId && a.answeredBy === forUser)),
          item,
        ]);
        // Saved ⇒ no longer a draft. Ordering matters only for readability
        // here (both are React state updates batched into one commit), but it
        // belongs beside the state it invalidates, not at the end of the block.
        setDirtyEntryId(null);
        // On disk ⇒ the local draft has done its job. Cleared HERE and nowhere
        // else: `onSave` resolving does not mean the write succeeded (the
        // failure branch below resolves too), so the panel cannot do this for
        // itself without throwing away the very work it exists to protect.
        clearAnswerDraftAndLegacy(panelDraftKey(entry, selMonth), legacyPanelDraftKey(entry, selMonth));
        setStatusMsg({ type: "ok", text: savedLocallyOnly ? getLabels().ew_answer_saved_locally : "تم التقديم." });
        // Tell the OTHER mounted views. Without this a submitted answer stayed
        // invisible to the approval desk, «نتائج فحص الأشعة» and Reports — all
        // kept mounted beside this one by the tab-mount LRU — until the 45 s
        // sync tick or the manual refresh button came round. `"answers"` and
        // nothing else: this write appends no distribution event and files no
        // request, so widening the change set would only make unrelated views
        // re-read. Once per completed user action, inside the ok branch, so a
        // refused write never announces one.
        ownBroadcastRef.current = true;
        try {
          notifyLocalDataChange(["answers"]);
        } finally {
          ownBroadcastRef.current = false;
        }
        return { ok: true };
      }
      const text = userFacingErrorText(result.error, "xrayReferrals:result");
      setStatusMsg({ type: "error", text });
      // Display only: a failed append is queued by answerStorage (pending
      // local mirror) and retried in the background. Say so only when this
      // exact save is really in that queue.
      const queued = await isAnswerQueuedPending(folder, forUser, item);
      return { ok: false, message: text, queuedForRetry: queued, queuedSavedAt: queued ? item.lastSavedAt : undefined,
        // Code for the inline line: carried on the error when there is one, else the
        // one `formatUserError` already embedded in the Arabic text.
        errorCode: resolveErrorCode(result.error) ?? result.error.match(/XQ-[A-Z]+-\d+/)?.[0] };
    } catch (error) {
      const text = thrownWriteErrorText(error);
      setStatusMsg({ type: "error", text });
      return { ok: false, message: text };
    }
  };
}

/**
 * The two answer-reopen handlers: a supervisor reopening someone's submitted
 * answer outright, and an employee asking for their own to be reopened (applied
 * instantly or routed for approval, per `canReopenInstant`).
 *
 * Module-level for the same reason as `createOpenReassignModal` below — the
 * component body is against the repo's `max-lines-per-function` budget, and
 * these two close over nothing that cannot be passed in. Both write through
 * `folderForRow`, never the selected month: an ad-hoc row's answer lives in its
 * own store, and a request filed against the wrong folder fails approval with
 * "no saved answer" while polluting an unrelated month's queue.
 */
function createReopenHandlers(deps: {
  directoryHandle: DirectoryHandleLike;
  folderForRow: (xrayImageId: string) => string;
  username: string;
  role: string;
  selMonth: string;
  canReopenAnswer: boolean;
  canSubmitAnswers: boolean;
  canReopenInstant: boolean;
  setStatusMsg: (msg: StatusMsg) => void;
  selectEntry: (xrayImageId: string | null) => void;
  reload: (opts?: { silent?: boolean }) => Promise<void>;
  /** Raised across this handler's OWN broadcast so this view's
   *  `subscribeToDataRefresh` subscription (see the effect near the bottom of
   *  the component) skips it — `reload()` above already reconciled this view
   *  exactly, and a second full read per action is pure cost. Same idiom
   *  `createSaveAnswerHandler`'s `ownBroadcastRef` already uses. */
  ownBroadcastRef: React.RefObject<boolean>;
}) {
  const {
    directoryHandle, folderForRow, username, role, selMonth,
    canReopenAnswer, canSubmitAnswers, canReopenInstant,
    setStatusMsg, selectEntry, reload, ownBroadcastRef,
  } = deps;

  function broadcastOwn(families: DataRefreshFamily[]): void {
    ownBroadcastRef.current = true;
    try {
      notifyLocalDataChange(families);
    } finally {
      ownBroadcastRef.current = false;
    }
  }

  async function handleReopenAnswer(entry: DistributionEntry, reason: string): Promise<void> {
    if (!canReopenAnswer) {
      setStatusMsg({ type: "error", text: "لا تملك صلاحية إعادة فتح الإجابات، أو أن مساحة العمل للقراءة فقط." });
      return;
    }
    if (!selMonth) return;
    try {
      const result = await reopenSubmittedAnswer({
        directoryHandle,
        monthFolderName: folderForRow(entry.xrayImageId),
        employeeUsername: entry.assignedTo,
        xrayImageId: entry.xrayImageId,
        reopenedBy: username,
        reopenedByRole: role,
        reason,
      });
      if (result.ok) {
        setStatusMsg({ type: "ok", text: getLabels().msg_reopen_done });
        await reload();
        // Tell the OTHER mounted views. A direct reopen can flip an ANSWER
        // back to draft, return a COMPLETED distribution entry to pending,
        // and — reopenAnswer.ts's own auto-resolve sweep — silently settle a
        // REQUEST the employee filed for this exact case. Without this, «اعتماد
        // الطلبات» (kept mounted behind this view by the tab-mount LRU) goes on
        // showing that request as still pending until the next 45s tick or a
        // manual refresh, even though it was just resolved.
        broadcastOwn(["answers", "requests", "distribution"]);
      } else {
        setStatusMsg({ type: "error", text: userFacingErrorText(result.error, "xrayReferrals:result") });
      }
    } catch (error) {
      setStatusMsg({ type: "error", text: thrownWriteErrorText(error) });
    }
  }

  // Batch B: employee self-service reopen. Branches on canReopenInstant — either
  // applies immediately or files a pending request routed to a supervisor.
  async function handleRequestReopen(entry: DistributionEntry, reason: string): Promise<void> {
    if (!canSubmitAnswers) {
      setStatusMsg({ type: "error", text: "لا تملك صلاحية طلب إعادة فتح الإجابة، أو أن مساحة العمل للقراءة فقط." });
      return;
    }
    if (!selMonth) return;
    try {
      const result = await submitReopenRequest({
        directoryHandle,
        monthFolderName: folderForRow(entry.xrayImageId),
        employeeUsername: entry.assignedTo,
        xrayImageId: entry.xrayImageId,
        assignedTo: entry.assignedTo,
        requestedBy: username,
        requestedByRole: role,
        reason,
        instant: canReopenInstant,
      });
      if (result.ok) {
        // The instant branch is already logged as `answer-reopened` by
        // reopenAnswer.ts — recording a second entry for it would double-count
        // the same event. Only the routed-for-approval branch is new history.
        if (result.mode !== "instant") {
          recordAction(directoryHandle, username, role, "reopen-requested", {
            monthFolderName: folderForRow(entry.xrayImageId),
            target: entry.xrayImageId,
            details: { employee: entry.assignedTo, reason },
          });
        }
        selectEntry(null);
        setStatusMsg({
          type: "ok",
          text: result.mode === "instant" ? getLabels().msg_reopen_done : getLabels().msg_reopen_request_sent,
        });
        await reload();
        // A new pending request (or an instant reopen) is exactly what «اعتماد
        // الطلبات» needs to know about right away — see handleReopenAnswer's
        // matching broadcast above for why this can't wait for the next tick.
        broadcastOwn(result.mode === "instant" ? ["answers", "requests", "distribution"] : ["requests"]);
      } else {
        setStatusMsg({ type: "error", text: userFacingErrorText(result.error, "xrayReferrals:result") });
      }
    } catch (error) {
      setStatusMsg({ type: "error", text: thrownWriteErrorText(error) });
    }
  }

  /** After the bulk «طلب إعادة فتح»: same reconcile-then-tell-the-others step as the single request. */
  async function handleBulkReopenDone(instant: boolean): Promise<void> {
    await reload();
    broadcastOwn(instant ? ["answers", "requests", "distribution"] : ["requests"]);
  }

  return { handleReopenAnswer, handleRequestReopen, handleBulkReopenDone };
}

/**
 * Opens the إحالة (reassign) modal for a set of ids. A factory over the three
 * setters it drives — module-level so the component body stays inside the
 * repo's `max-lines-per-function` regression budget.
 */
function createOpenReassignModal(deps: {
  setStatusMsg: (msg: StatusMsg) => void;
  setReassignError: (error: string | null) => void;
  setReassignModal: (state: ReassignModalState) => void;
}) {
  const { setStatusMsg, setReassignError, setReassignModal } = deps;
  return function openReassignModal(
    xrayImageIds: string[],
    source: "single" | "selected" | "filtered"
  ): void {
    if (xrayImageIds.length === 0) {
      // A click must never be a silent no-op — the buttons are already
      // `disabled` when their respective count is 0, but this guard stays as
      // defense-in-depth against a state race (e.g. the underlying
      // selection/filtered set emptying out between render and click), so it
      // must explain itself instead of doing nothing.
      setStatusMsg({
        type: "error",
        text: source === "filtered"
          ? "لا توجد عينات مطابقة للتصفية/البحث الحالي لإحالتها."
          : "لا توجد عينات محددة لإحالتها.",
      });
      return;
    }
    setReassignError(null);
    setReassignModal({
      xrayImageIds,
      source,
      // Only ever reached from a click (the two bar buttons and the inspection
      // panel's "إسناد لموظف آخر"), never during render — but the compiler
      // cannot see that now that a render-time prop callback forwards to it.
      // The value must be random-and-unique, not a counter: it is the
      // idempotency key a retry replays against, so a value that repeats after
      // a page reload would make a genuinely new batch look like a replay and
      // silently drop it.
      sourceRequestId: `bulk-reassign-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    });
  }
}

/**
 * The previous/next neighbours of the open sample within the CURRENTLY FILTERED
 * rows. An open row that the filter has taken out of that set (index -1) is
 * treated as "just before the start", so next lands on the first filtered row
 * and previous on the last — a reader who filters to a set not containing their
 * open sample keeps working chevrons instead of two dead buttons.
 */
function sampleNavNeighbours(
  panelEntry: DistributionEntry | null | undefined,
  filtered: DistributionEntry[]
): { prev: DistributionEntry | undefined; next: DistributionEntry | undefined } {
  if (!panelEntry) return { prev: undefined, next: undefined };
  const index = filtered.findIndex((entry) => entry.xrayImageId === panelEntry.xrayImageId);
  return index === -1
    ? { prev: filtered[filtered.length - 1], next: filtered[0] }
    : { prev: filtered[index - 1], next: filtered[index + 1] };
}

/**
 * Unsaved-draft confirmation for the panel's previous/next chevrons. A
 * background refresh is involuntary and is absorbed silently by the retention
 * block in `XrayReferrals`; a chevron click is deliberate, so it asks rather
 * than either discarding the draft or refusing to move.
 */
function SampleNavDraftDialog({ pendingNavId, labels: L, onConfirm, onCancel }: {
  pendingNavId: string | null;
  labels: Labels;
  onConfirm: (xrayImageId: string) => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open={pendingNavId !== null}
      title={L.ew_sample_nav_draft_title}
      message={L.ew_sample_nav_draft_confirm}
      confirmLabel={L.ew_sample_nav_draft_ok}
      cancelLabel={L.ew_sample_nav_draft_cancel}
      danger
      onConfirm={() => { if (pendingNavId !== null) onConfirm(pendingNavId); }}
      onCancel={onCancel}
    />
  );
}

export default function XrayReferrals({ directoryHandle }: Props) {
  const session  = readSession();
  const username = session?.username ?? "";
  const role     = session?.role ?? "employee";
  const { can, canMutate } = usePermissions();
  /** Oversight view is permission-driven; ordinary users only see their own samples. */
  const canSeeAll = can("view-all-entries");
  const canSetTemplate = canMutate("manage-inspection-template");
  const canConfigureColumns = canMutate("configure-referral-columns");
  // On for every role by default. `can`, not `canMutate`: a personal, localStorage-only drag needs no writable workspace.
  const canResizeLayout = can("resize-referral-layout");
  const canRequestReplacement = canMutate("request-replacement");
  const canSubmitReferrals = canMutate("submit-referrals");
  const canApproveReferrals = canMutate("approve-referrals");
  const canApproveReplacements = canMutate("approve-replacements");
  // Oversight-only: select rows and request reassignment in one action, via the same approval flow as إحالة/استبدال (submitReassignmentRequests).
  const canBulkReassignReferrals = canMutate("bulk-reassign-referrals");
  /**
   * May this user file a reassignment (إسناد لموظف آخر) at all — from the
   * inspection panel, a manual selection, or the whole active filter? Which
   * permission answers that depends only on whose samples are in front of them:
   * an oversight user is acting on other people's work (`bulk-reassign-referrals`),
   * a personal-scope user on their own (`submit-referrals`). Beyond that the three
   * entry points are one flow, so one flag gates the selection UI for all of them —
   * previously the checkbox column could render for a personal-scope user who held
   * no referral permission, giving them a selection with no action to take on it.
   */
  const canReassignSamples = canSeeAll ? canBulkReassignReferrals : canSubmitReferrals;
  const canSubmitAnswers = canMutate("submit-answers");
  /**
   * May this user author an answer for a sample assigned to SOMEONE ELSE?
   * Grantable per role and off by default everywhere (see userManagement.ts);
   * it never widens what may be done to an ALREADY-ANSWERED row — see
   * `resolvePanelAuthoring`, which still refuses that case.
   */
  const canAnswerOnBehalf = canMutate("answer-on-behalf");
  const canReopenAnswer = canMutate("ew.reopenAnswer");
  /**
   * معلقة export/correction-reimport/bulk-reopen bar. Reuses the two existing
   * oversight capabilities that already gate "act on many other people's
   * samples at once" rather than introducing a new permission key: bulk
   * reassignment (the closest existing analogue to a bulk data-fix import) and
   * reopen (needed for the bulk-reopen step). `canSeeAll` keeps it out of a
   * personal-scope employee's own queue, where it would never apply anyway.
   */
  const canManagePendingCorrections = canSeeAll && canBulkReassignReferrals && canReopenAnswer;
  // Batch B: when enabled for this role, the employee's self-service reopen request
  // is applied instantly; when disabled it is routed to a supervisor for approval.
  const canReopenInstant = can("employee-reopen-instant");
  const L = useLabels();
  const hijriDates = useHijriDates();
  const baseColumns = useMemo(() => buildXrayColumns(L), [L]);

  const [loadState, setLoadState]   = useState<LoadState>("idle");
  const { selection: globalMonth, registerMonthChangeGuard } = useGlobalMonth();
  // «أولوية قصوى»: the held file's own store stands in for the month. Every row
  // in a held queue is ad-hoc, so its writes still route by entry
  // (monthFolderForEntry) to whichever store the case lives in.
  const heldPriority = useHeldPriority();
  // Pending months have no folder on disk yet — treat them as "no data" (empty states).
  const selMonth = heldPriority
    ? adhocMonthFolder(heldPriority.importId)
    : globalMonth.kind === "existing" ? globalMonth.folderName : "";
  const [entries, setEntries]       = useState<DistributionEntry[]>([]);
  const [allEntries, setAllEntries] = useState<DistributionEntry[]>([]);
  const [pendingReferralIds, setPendingReferralIds] = useState<Set<string>>(new Set());
  const [pendingReplacementIds, setPendingReplacementIds] = useState<Set<string>>(new Set());
  const [tplIndex, setTplIndex]     = useState<Array<{ templateId: string; templateName: string; version: number }>>([]);
  const [selTplId, setSelTplId]     = useState("");
  const [activeTpl, setActiveTpl]   = useState<TemplateSchema | null>(null);
  const [answers, setAnswers]       = useState<ItemAnswer[]>([]);
  // Rows submitted on this device whose answer is not on the share yet («قيد الحفظ»).
  const [unsyncedKeys, setUnsyncedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const markUnsynced = useCallback((key: string, unsynced: boolean) => setUnsyncedKeys((prev) => {
    if (prev.has(key) === unsynced) return prev;
    const next = new Set(prev);
    if (unsynced) next.add(key); else next.delete(key);
    return next;
  }), []);
  // Every template actually referenced by a loaded answer, keyed by templateId
  // (active template included) -- not just the single active selection. A
  // template swap (Template Builder "delete old, add new") mints fresh field
  // ids, so an old answer must be read against ITS OWN template or it looks
  // empty/miscategorized even though the answer is still on disk intact. See
  // templateAnswerResolution.ts and XrayInspectionResults.tsx, which already
  // solved this for the results table.
  const [templatesById, setTemplatesById] = useState<Map<string, TemplateSchema>>(new Map());
  const [selEntryId, setSelEntryId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg]   = useState<StatusMsg>(null);
  const stageMappings = useWorkspaceStageMappings(directoryHandle);
  const [sampleMaster, setSampleMaster] = useState<SampleMasterData | null>(null);
  // Permissioned oversight users pick WHOSE queue they are looking at — a named
  // employee, or everyone (QUEUE_SCOPE_ALL). The page still opens on the
  // reader's own samples, exactly as the old "المحالة لي" default did.
  const [scopeEmployee, setScopeEmployee] = useState<string>(username);
  const [colPreset, setColPreset]     = useState<ColConfig | undefined>(undefined);
  const [sharedSplitRatio, setSharedSplitRatio] = useState<number | undefined>(undefined);
  const [myQuota, setMyQuota]         = useState<PersonalQuota>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [filteredTableEntries, setFilteredTableEntries] = useState<DistributionEntry[]>([]);
  const [reassignModal, setReassignModal] = useState<ReassignModalState>(null);
  const [reassignBusy, setReassignBusy] = useState(false);
  const [reassignError, setReassignError] = useState<string | null>(null);

  // Function declaration (hoisted) — safe to reference from the mount effect
  // below even though it appears earlier in source, with no TDZ/identity
  // concerns for the React Compiler.
  async function applyTemplate(id: string, shouldSave: boolean): Promise<void> {
    setSelTplId(id);
    if (!id) { setActiveTpl(null); return; }
    setActiveTpl(await loadTemplate(directoryHandle, id));
    if (!shouldSave) return;
    const result = await saveInspectionTemplateSelection(directoryHandle, {
      templateId: id,
      updatedAt: new Date().toISOString(),
      updatedBy: username,
    });
    // `shouldSave` is false on the mount-time restore, which writes nothing and
    // is therefore not an action; only a deliberate, persisted change is logged.
    if (result.ok) recordAction(directoryHandle, username, role, "inspection-template-selected", { target: id });
    setStatusMsg(
      result.ok
        ? { type: "ok", text: "تم تعيين نموذج الفحص." }
        : { type: "error", text: userFacingErrorText(result.error, "xrayReferrals:template-selection") }
    );
  }

  useEffect(() => {
    void loadTemplateIndex(directoryHandle)
      .then((idx) => setTplIndex(idx.templates))
      .catch(logRejection("xrayReferrals:loadTemplateIndex"));
    void loadInspectionTemplateSelection(directoryHandle)
      .then((selection) => {
        if (selection?.templateId) void applyTemplate(selection.templateId, false);
      })
      .catch(logRejection("xrayReferrals:loadInspectionTemplateSelection"));
    void Promise.all([
      loadAdminBrowsePreset(directoryHandle),
      loadUserBrowsePreset(directoryHandle, username),
    ])
      .then(([adminFile, userFile]) => {
      const p = resolveReferralColumnPreset(adminFile.browseData[REFERRALS_PRESET_KEY], userFile.browseData[REFERRALS_PRESET_KEY], canConfigureColumns);
      if (p) {
        setColPreset({
          order:   p.columnOrder,
          // Only hide columns the preset knew about; columns added later default visible.
          hidden:  baseColumns.map((c) => c.id).filter((id) => !p.visibleColumns.includes(id) && p.columnOrder.includes(id)),
          widths:  p.widths ?? {},
          dateFmt: (p.dateFmt ?? {}) as ColConfig["dateFmt"],
        });
      }
      // The split's personal layer is localStorage (queueSplitStore), not this file — only the ADMIN file feeds the shared default; QueueSplitResizer resolves personal-over-shared itself.
      setSharedSplitRatio(adminFile.browseData[REFERRALS_PRESET_KEY]?.layout?.ratio ?? DEFAULT_QUEUE_SPLIT);
      })
      .catch(logRejection("xrayReferrals:loadBrowsePresets"));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- applyTemplate is intentionally excluded; it is recreated on every render and including it would trigger an infinite loop
  }, [baseColumns, directoryHandle, username, canConfigureColumns]);

  // O(1) answer lookup keyed by `${xrayImageId}::${answeredBy}`.
  const answersMap = useMemo(() => {
    const m = new Map<string, ItemAnswer>();
    for (const a of answers) {
      m.set(`${a.xrayImageId}::${a.answeredBy}`, a);
    }
    return m;
  }, [answers]);

  // Resolve every template an actually-loaded answer references (recovering a
  // deleted one from its tombstone) so the panel, status badges and the
  // معلقة/pending helpers below can read each answer against ITS OWN template
  // instead of always the single active selection. Async (loadTemplateIncludingDeleted
  // is a disk read), so this runs as an effect rather than inline with answersMap above.
  useEffect(() => {
    let cancelled = false;
    void resolveAnswerTemplates(directoryHandle, activeTpl, answers)
      .then((map) => { if (!cancelled) setTemplatesById(map); })
      .catch(logRejection("xrayReferrals:resolveAnswerTemplates"));
    return () => { cancelled = true; };
  }, [directoryHandle, activeTpl, answers]);

  // O(1) entry lookup by xrayImageId — built once per `entries` change instead
  // of an `entries.find()` per selected id (was O(n×m): every id in a
  // referral/bulk-reassign selection re-scanned the full entries array).
  const entriesById = useMemo(() => new Map(entries.map((e) => [e.xrayImageId, e])), [entries]);

  /**
   * The workspace folder that owns a given row's writes.
   *
   * This view renders the union of the selected month's entries and every
   * ad-hoc import's entries, and those live in different stores. Every write
   * (answer, referral/replacement/reopen request, and the fresh pre-write read
   * that guards against double-assignment) must target the store the row
   * actually came from — routing on the ROW, never on the globally-selected
   * month. Writing an ad-hoc row into the real month would contaminate a real
   * audit trail with an unrelated population; the reverse would silently lose
   * the write.
   *
   * Falls back to the selected month for an unknown id, which is the correct
   * conservative default: a real row is the only thing that can be missing from
   * `entriesById` while still being actionable.
   */
  const folderForRow = useCallback((xrayImageId: string): string => {
    const entry = entriesById.get(xrayImageId);
    return entry && selMonth ? monthFolderForEntry(entry, selMonth) : (selMonth ?? "");
  }, [entriesById, selMonth]);

  /* eslint-disable react-hooks/preserve-manual-memoization -- React Compiler can't prove
     stageMappings/canSeeAll/answersMap/username are stable across renders (they come from
     useState/session/derived useMemo values that are safe in practice); these hooks keep
     their manual dependency arrays and behave correctly, just without compiler auto-memoization. */
  const columns = useMemo<DataTableCol<DistributionEntry>[]>(
    () => buildReferralTableColumns(baseColumns, stageMappings, canReassignSamples, answersMap),
    [baseColumns, stageMappings, canReassignSamples, answersMap]
  );

  const effectiveColConfig = useMemo(() => colPreset ?? loadLocalColConfig() ?? buildDefaultColConfig(columns), [columns, colPreset]);
  // QueueSplitResizer's commit callback: a privileged drag also pushes to the shared preset, carrying the same column fields onColConfigChange below writes (one preset object per dataset).
  const handleSplitCommit = useCallback((ratio: number) => {
    if (!canConfigureColumns) return;
    persistReferralSplitRatio({ directoryHandle, config: effectiveColConfig, baseColumns, ratio });
  }, [canConfigureColumns, effectiveColConfig, baseColumns, directoryHandle]);
  const visiblePreviewColumns = useMemo(() => getVisibleReferralColumns(columns, effectiveColConfig, canSeeAll), [columns, effectiveColConfig, canSeeAll]);

  // Permissioned oversight view: the picked employee's rows, or everyone's.
  // This predicate is the ONLY thing the picker changes — chip counts,
  // `displayEntries`, the table and the stats strip all flow from here.
  // An isolated import picked in the top-right selector narrows it further.
  const adhocScope = useAdhocScope();
  const scopedEntries = useMemo(
    () => filterByAdhocScope(canSeeAll && scopeEmployee !== QUEUE_SCOPE_ALL
      ? entries.filter((e) => e.assignedTo === scopeEmployee)
      : entries, adhocScope, (e) => e),
    [entries, canSeeAll, scopeEmployee, adhocScope]
  );
  // Roster ∪ actual assignees, with per-employee counts. Rebuilt when `entries`
  // changes, which is also when the counts can move; see buildQueueScopeOptions.
  const scopeOptions = useMemo(
    () => (canSeeAll ? buildQueueScopeOptions(entries, username) : []),
    [canSeeAll, entries, username]
  );
  const pickedScopeName = scopeOptions.find((o) => o.username === scopeEmployee)?.displayName ?? scopeEmployee;
  // The three case chips COMPOSE on top of that scope rather than replacing it:
  // they narrow `scopedEntries`, and their counts are taken over the same set,
  // so the numbers always add up to the queue the reader is looking at. All of
  // it lives in ./XrayReferrals/caseFilter.ts (predicate, counts, state hook).
  // «تم فحصها / لم تُفحص»: completed, or the assignee submitted an answer.
  const isStudied = useMemo(() => {
    const submitted = new Set<string>();
    for (const answer of answers) {
      if (answer.status === "submitted") submitted.add(`${answer.xrayImageId}::${answer.answeredBy}`);
    }
    return (entry: DistributionEntry) =>
      entry.status === "completed" || submitted.has(`${entry.xrayImageId}::${entry.assignedTo}`);
  }, [answers]);
  const caseFilter = useCaseFilter(scopedEntries, isStudied);
  const displayEntries = caseFilter.entries;

  const selEntry = useMemo(
    () => selEntryId ? (displayEntries.find((e) => e.xrayImageId === selEntryId) ?? null) : null,
    [selEntryId, displayEntries]
  );

  // ── Unsaved-draft protection (P0) ──────────────────────────────────────────
  // InspectionPanel seeds its answers at mount and SampleDetailPanel keys it on
  // xrayImageId, so ANY re-pointing — or one-commit unmount — of the panel
  // destroys whatever the employee has typed but not saved. The auto-select
  // effect below used to do exactly that on an ordinary background event: a
  // supervisor reassigns the open row, the 45s sync tick re-reads the queue, the
  // row is gone from it, `selEntry` becomes null and the selection jumped to
  // displayEntries[0] — a DIFFERENT x-ray — with no warning and no message.
  // That contradicts this file's own silent-refresh contract ("a refresh must
  // never clobber unsaved local draft state").
  //
  // Two pieces, neither of them touching the load path:
  //   • dirtyEntryId      — which entry the panel has been typed into, reported
  //                         by InspectionPanel from an event handler (never an
  //                         effect), so it is known in the same commit.
  //   • lastPanelEntry    — the last entry object actually handed to the panel.
  //                         Once the row leaves `displayEntries` it exists
  //                         nowhere else, and the panel still needs it to render.
  //
  // The retention itself is DERIVED DURING RENDER, deliberately never committed
  // from an effect: an effect lands one render too late, and in that single
  // intervening commit `panelEntry` would be null, the panel would unmount, and
  // its local answer state — the very thing being protected — would already be
  // gone before the retention arrived. (Measured, not assumed: an effect-based
  // first attempt failed the regression test below with an empty input.)
  // Everything else, including every no-draft case, behaves exactly as before.
  const [dirtyEntryId, setDirtyEntryId] = useState<string | null>(null);
  // "The entry as last rendered into the panel." A ref would be the obvious
  // home for it, but every value derived from a ref read during render is a
  // lint error (react-hooks/refs) and the taint spreads through `panelEntry`
  // into the whole JSX block. This is React's documented "adjusting state
  // during render" pattern instead: the update is discarded-and-re-rendered
  // immediately, before anything commits, so — unlike an effect — it opens no
  // window in which the panel is unmounted.
  const [lastPanelEntry, setLastPanelEntry] = useState<DistributionEntry | null>(null);

  // ── Month-switch confirmation for the same draft (T-16) ────────────────────
  // The retention above only covers a BACKGROUND refresh. A deliberate global
  // month switch takes the other branch -- loadData's non-silent path clears
  // selEntryId AND dirtyEntryId (see below) -- so the typed answers went away
  // with no warning at all. See useVisibleUnsavedWorkMonthGuard for why the
  // prompt is gated on this view being on screen, not merely mounted.
  const pageSectionRef = useVisibleUnsavedWorkMonthGuard({
    registerMonthChangeGuard,
    hasUnsavedWork: dirtyEntryId !== null,
    resolveMessage: () => getLabels().gm_month_switch_draft_confirm,
  });

  // The guard above covers navigation the APP controls; this one covers a
  // closed/reloaded browser tab and LRU eviction. See useUnsavedWork for why.
  useUnsavedWork("employee-workspace", dirtyEntryId !== null);

  if (selEntry !== null && selEntry !== lastPanelEntry) {
    // Guarded by the identity check above, so it runs once per entry change and
    // cannot loop.
    setLastPanelEntry(selEntry);
  }

  /** The vanished-but-dirty entry the panel must keep showing, or null. */
  const retainedEntry: DistributionEntry | null =
    selEntry === null &&
    selEntryId !== null &&
    dirtyEntryId === selEntryId &&
    lastPanelEntry?.xrayImageId === selEntryId
      ? lastPanelEntry
      : null;

  /** The entry the inspection panel renders: the live one, or the retained one. */
  const panelEntry = selEntry ?? retainedEntry;
  /** True while the panel is showing a row that has left the queue. */
  const showingRetainedDraft = selEntry === null && retainedEntry !== null;

  const restoredForRef = useRef<string | null>(null); // (user, month) key already auto-restored once
  // Auto-select first entry whenever the list changes and nothing is currently selected
  useEffect(() => {
    if (displayEntries.length === 0) return;
    const valid = selEntryId != null && displayEntries.some((e) => e.xrayImageId === selEntryId);
    if (valid) return;
    // Draft protection: the selected row is gone from the refreshed list AND the
    // panel holds unsaved input for it. Leave the selection alone — the render
    // above keeps the panel (and the draft) up, with a banner explaining why.
    // The employee stays in control: any explicit navigation still moves on.
    if (selEntryId != null && dirtyEntryId === selEntryId) return;
    const restoreKey = `${username}|${selMonth}`;
    const remembered = restoredForRef.current === restoreKey ? null : readLastOpenSample(username, selMonth);
    restoredForRef.current = restoreKey;
    setSelEntryId(pickAutoSelectId(displayEntries, remembered));
  }, [displayEntries, selEntryId, dirtyEntryId, username, selMonth]);
  useEffect(() => { // gated on the restore key above -- avoids writing the old month's id under the new key
    if (restoredForRef.current !== `${username}|${selMonth}`) return;
    if (selEntryId) rememberLastOpenSample(username, selMonth, selEntryId);
  }, [username, selMonth, selEntryId]);

  /** Explicit user navigation — the one case where dropping a draft is intended. */
  const selectEntry = useCallback((xrayImageId: string | null): void => {
    setSelEntryId(xrayImageId);
    setDirtyEntryId(null);
  }, []);

  // ── Previous / next sample navigation (design handoff §3) ──────────────────
  // The panel's two chevrons move within the CURRENTLY FILTERED rows —
  // `filteredTableEntries` is DataTable's own post-search, post-column-filter
  // set across ALL pages (see its onFilteredRowsChange contract), which is
  // exactly what the handoff asks for and is already wired up for the selection
  // bar's "everything matching the filter" counts.
  //
  // The draft guard is the load-bearing part. SampleDetailPanel keys
  // InspectionPanel on `xrayImageId`, so accepting a switch REMOUNTS the panel
  // and destroys whatever the employee typed but never saved — the same
  // mechanism the background-refresh retention above exists to defend against.
  // A refresh is involuntary and is therefore absorbed silently; this is a
  // deliberate click, so it is confirmed rather than blocked. Nothing here
  // changes `onDraftDirty`'s own one-way contract, and `selectEntry` still
  // clears the protection exactly once the user has chosen to move on.
  const [pendingNavId, setPendingNavId] = useState<string | null>(null);
  const { prev: prevNavEntry, next: nextNavEntry } = sampleNavNeighbours(panelEntry, filteredTableEntries);

  const navigateToSample = useCallback((xrayImageId: string): void => {
    // Guarded on `dirtyEntryId` alone: it is only ever set to the id the panel
    // is currently mounted on, and is cleared by every explicit navigation.
    if (dirtyEntryId !== null && dirtyEntryId !== xrayImageId) {
      setPendingNavId(xrayImageId);
      return;
    }
    selectEntry(xrayImageId);
  }, [dirtyEntryId, selectEntry]);

  const selAnswer = useMemo(
    () => panelEntry ? (answersMap.get(`${panelEntry.xrayImageId}::${panelEntry.assignedTo}`) ?? null) : null,
    [panelEntry, answersMap]
  );

  // Who may type into the panel for the row it is showing, and what to tell the
  // reader when they may not. Pure and module-level (subComponents.tsx) so the
  // "someone else's row is editable only while unanswered" rule sits in one
  // testable place rather than inside a JSX prop expression.
  const panelAuthoring = useMemo(
    () => resolvePanelAuthoring({
      entry: panelEntry ?? null,
      username,
      answersMap,
      canSubmitAnswers,
      canAnswerOnBehalf,
    }),
    [panelEntry, username, answersMap, canSubmitAnswers, canAnswerOnBehalf]
  );

  const personalStats = useMemo<PersonalStats>(() => computePersonalStats({ source: displayEntries, answersMap, template: activeTpl, templatesById, unsyncedKeys }),
    [displayEntries, answersMap, activeTpl, templatesById, unsyncedKeys]);

  // Bug (load-token): guards a slow load for a previously-selected month from
  // clobbering a later selection — including the truthy→"" empty transition.
  const loadTokenRef = useRef(0);
  const localSubmissions = useLocalSubmissionGuard();
  // Boot-progress reporting: only the very first data-fetching pass of this
  // component's lifetime reports to the post-login checklist (bootProgress.ts)
  // -- every later call (a real month switch, which also re-runs the mount
  // effect below since loadData's identity changes with selMonth; the
  // post-action reloads inside handleReopenAnswer/handleRequestReopen, which
  // pass no options and are therefore non-silent too; and every
  // `{ silent: true }` background/action refresh) must never re-flicker a
  // checklist the user is already long past.
  const bootReportedRef = useRef(false);

  // No selected on-disk month (empty workspace or a pending new month) → clear the
  // loaded queue and land in the ready/empty state (sibling to the load-token guard).
  useEffect(() => {
    if (!selMonth) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync empty-state reset when no month folder is selected
      setEntries([]);
      setAllEntries([]);
      setAnswers([]);
      setSampleMaster(null);
      setMyQuota(null);
      setSelEntryId(null);
      // The month itself changed away — there is no row left to retain a draft
      // against, so the protection state resets with the selection.
      setDirtyEntryId(null);
      setSelectedIds(new Set());
      setLoadState("ready");
    }
  }, [selMonth]);

  const loadData = useCallback(async (opts?: { silent?: boolean }) => {
    // Invalidate any in-flight load first — even the no-month early return must
    // stale older loads, or a truthy→"" selMonth transition would let an in-flight
    // load commit stale rows over the empty-ready state.
    const token = ++loadTokenRef.current;
    const loadGeneration = localSubmissions.beginLoad();
    if (!selMonth) return;
    // `silent` is set only by the background/manual data-refresh signal below, never
    // by a real month/user change. Flipping loadState to "loading" unmounts the whole
    // detail-panel block (see the `loadState === "ready" || "idle"` render gate further
    // down), and clearing selEntryId/selectedIds drops whatever selection was active —
    // together they force-close an employee's open inspection form and, with it, any
    // in-progress answer draft InspectionPanel is holding in local state but hasn't
    // saved yet. A silent refresh must re-fetch and swap the underlying rows in place
    // while leaving the current selection and panel mounted.
    const silent = opts?.silent ?? false;
    const isInitialLoad = !bootReportedRef.current;
    if (isInitialLoad) bootReportedRef.current = true;
    const bootSources = isInitialLoad ? referralsBootSources(username, canSeeAll) : [];
    if (isInitialLoad) {
      registerBootSources(bootSources);
      bootSources.forEach((source) => markBootSourceLoading(source.key));
    }
    // DEFECT 8: boot reporting must reach a TERMINAL state on every exit path of
    // this pass -- including the superseded ones. `bootReportedRef` is consumed by
    // the first pass, so a newer pass that supersedes this one registers and
    // reports nothing; leaving these keys in "loading" strands the whole checklist
    // until BootSplashOverlay's 8 s timeout. Reproducible whenever a permission
    // broadcast lands mid-first-load, i.e. right after login.
    //
    // Idempotent and first-writer-wins: once a pass has resolved its own keys
    // (loaded on the mirror fast path, say) a later throw in the SAME pass must
    // not rewrite them to "error". The keys are per-pass by construction --
    // only the initial pass owns any.
    let bootFinalized = false;
    const finalizeBootSources = (error?: string): void => {
      if (!isInitialLoad || bootFinalized) return;
      bootFinalized = true;
      for (const source of bootSources) {
        if (error === undefined) markBootSourceLoaded(source.key);
        else markBootSourceError(source.key, error);
      }
    };
    if (!silent) {
      setLoadState("loading");
      setSelEntryId(null);
      // Non-silent means a real month/user change (or a post-action reload that
      // already closed the panel): the selection is being dropped on purpose, so
      // the draft-protection state goes with it. Silent refreshes never get here
      // — that is the whole point of the branch.
      setDirtyEntryId(null);
      setSelectedIds(new Set());
    }
    // True once the mirror has been painted (Design B, step 3). A failure of
    // the background re-derive AFTER that point must not replace a rendered,
    // correct-as-of-its-revision queue with the error state — same reasoning as
    // the `silent` branch in the catch below.
    let painted = false;
    try {
      // ── Phase 1: the small, per-user reads ────────────────────────────────
      // For a personal-scope user these are, together with the mirror and the
      // distribution log's revision stamp, the WHOLE load when the mirror is
      // current (Design B, step 3). `sample.master.json` (every drawn row for
      // the month) and the workspace-wide derivation are deliberately not in
      // here. population.final.json is not loaded here either; it is loaded
      // lazily only when the replacement dialog opens.
      // A personal-scope user's pending ids come only from their OWN requests
      // (fromEmployee / employeeUsername === username), so one queue file is enough.
      const scopeOpts = { scopeToUser: canSeeAll ? undefined : username };
      const { entries: adhocEntriesPromise, answers: adhocAnswersPromise } =
        beginAdhocReads(directoryHandle, username, canSeeAll, selMonth, heldPriority);
      const [
        referralLog,
        replacementLog,
        adhocEntries,
        adhocAnswerItems,
        personalMirror,
        logStamp,
        ownAnswerFile,
        pendingItems,
      ] =
        await timeAnswerStep("load.phase2", () => Promise.all([
          loadReferralLog(directoryHandle, selMonth, scopeOpts),
          loadReplacementLog(directoryHandle, selMonth, scopeOpts),
          adhocEntriesPromise,
          adhocAnswersPromise,
          // Oversight (canSeeAll) is UNCHANGED and never reads a mirror:
          // reading N mirrors would be N round trips for data the single
          // derived `distribution.current.json` already holds.
          canSeeAll ? null : loadEmployeeSampleMirror(directoryHandle, selMonth, username),
          canSeeAll
            ? null
            : readDistributionLogStamp(directoryHandle, selMonth).catch((err) => {
                // Unknown revision ⇒ we cannot prove the mirror is current ⇒
                // take the slow path. Never the other way round.
                logError("xrayReferrals:readDistributionLogStamp", err);
                return null;
              }),
          canSeeAll ? null : loadEmployeeAnswers(directoryHandle, selMonth, username),
          // This user's submitted-but-unsent answers (local IndexedDB). Must
          // never fail the load: absence just means "nothing to overlay". Read
          // for oversight users too: their OWN rows submit through the same
          // outbox, and skipping the overlay made a queued answer vanish from
          // the queue on the next reload until the background flush landed it.
          // Ad-hoc rows answer into their own `adhoc-*` store, not `selMonth`, so
          // their queued answers must be overlaid too — reading `selMonth` alone
          // turned every unsent ad-hoc answer white on the next sync reload.
          loadPendingAnswerRecords(username)
            .then((records) => records
              .filter((r) => r.month === selMonth || r.month.startsWith(ADHOC_MONTH_FOLDER_PREFIX))
              .map((r) => r.item))
            .catch((): ItemAnswer[] => []),
        ]));

      // Both helpers already scope to `username` (fromEmployee / employeeUsername),
      // so the previous `canSeeAll ? new Set() : …` short-circuit bought nothing
      // and cost an oversight user the pending colour on their OWN rows -- the
      // one place in the app where a supervisor's outstanding referral or
      // replacement request rendered as an ordinary row.
      const pendingReferralIds = getPendingReferralIds(referralLog, username);
      const pendingReplacementIds = getPendingReplacementIds(replacementLog, username);

      /** Commits one pass's results. Called twice when a stale mirror is
       *  painted first and the real derivation lands after it. Never touches
       *  selection or panel state — see the `silent` note in this function's
       *  docblock; the same reasoning applies to the intermediate paint. */
      const commit = (
        all: DistributionEntry[],
        quota: PersonalQuota,
        sample: SampleMasterData | null,
        answerItems: ItemAnswer[]
      ): void => {
        // No longer excludes pending/replaced rows — they're shown with a
        // distinct color instead (see rowStatusClass below, wired into
        // getRowClassName in the render). Only the assignedTo/canSeeAll scoping
        // remains a real filter.
        // Oversight also sees the month's undistributed sample rows («غير موزعة»).
        const shown = canSeeAll ? [...all, ...undistributedEntries(sample, all)] : all;
        setAllEntries(all);
        setEntries(canSeeAll ? shown : all.filter((e) => e.assignedTo === username));
        setPendingReferralIds(pendingReferralIds);
        setPendingReplacementIds(pendingReplacementIds);
        setSampleMaster(sample);
        setMyQuota(quota);
        const overlaid = overlayPendingAnswers(answerItems, pendingItems);
        // A pending item that won the overlay is still only on this device.
        const winners = new Set(overlaid);
        const settled = localSubmissions.settle(overlaid, loadGeneration);
        setUnsyncedKeys(new Set([
          ...pendingItems.filter((p) => winners.has(p)).map((p) => `${p.xrayImageId}::${p.answeredBy}`),
          ...settled.localOnlyKeys,
        ]));
        setAnswers(settled.answers);
        setLoadState("ready");
      };

      // A held queue IS the import's entries: its store is not a month, so the
      // mirror and sample-master phases below must not read it as one.
      if (heldPriority) {
        finalizeBootSources();
        if (token !== loadTokenRef.current) return;
        commit(adhocEntries, null, null, adhocAnswerItems);
        return;
      }

      // ── Phase 2 (personal scope only): can the mirror answer on its own? ──
      // The mirror is a projection of the distribution log stamped with the
      // revision it was derived from. Equal revision ⇒ it IS the derivation,
      // for this employee, and nothing further needs reading. `>=` rather than
      // `===` because a mirror can only ever be ahead of a stamp we read a
      // moment earlier, never legitimately behind-but-correct.
      // Revision AND event set (the projection stamp can lag the durable events).
      const mirrorCurrent = !canSeeAll && !!personalMirror && !!logStamp &&
        (await isMirrorTrustedForEvents(directoryHandle, selMonth, personalMirror, logStamp.revision));
      // `quota` is OPTIONAL on the mirror by contract (see EmployeeMirrorQuota):
      // a mirror written before that field existed has none, and the reader
      // must fall back to the derived file rather than render "0 per day".
      const mirrorSelfSufficient = mirrorCurrent && personalMirror!.quota !== undefined;

      if (!canSeeAll && personalMirror) {
        const mirrorAll = [...personalMirror.entries, ...adhocEntries];
        const mirrorQuota: PersonalQuota = personalMirror.quota
          ? {
              dailyQuota: personalMirror.quota.dailyQuota,
              daysRemaining: personalMirror.quota.daysRemainingAtAssignment,
              sampleCount: personalMirror.quota.sampleCount,
            }
          : null;
        // Boot reporting is resolved BEFORE the staleness check (DEFECT 8): this
        // pass has finished every read it registered keys for, so the checklist
        // is accurate either way -- only `commit()` below is gated on the token.
        if (mirrorSelfSufficient) finalizeBootSources();
        if (token !== loadTokenRef.current) {
          finalizeBootSources();
          return;
        }
        painted = true;
        if (mirrorSelfSufficient) {
          // The whole read. Nothing else is loaded.
          // `sampleMaster` is deliberately left null: it was not read, and a
          // stale one from a previously selected month would be worse than
          // none. `openReplacementDialog` loads it (and the workspace-wide
          // entry set it needs for its exclusion sets) on demand instead.
          commit(mirrorAll, mirrorQuota, null, [...ownAnswerFile!.items, ...adhocAnswerItems]);
          return;
        }
        // Stale (or quota-less) mirror: paint it NOW so the employee sees their
        // queue immediately, then keep going and re-derive underneath.
        commit(mirrorAll, mirrorQuota, null, [...ownAnswerFile!.items, ...adhocAnswerItems]);
      }

      // ── Phase 3: the full read (oversight always; personal scope only when
      // the mirror could not answer) ───────────────────────────────────────
      const { sample, dist } = await timeAnswerStep("load.phase3", async () => {
        const sampleMaster = await loadSampleMaster(directoryHandle, selMonth);
        const sampleRows = (sampleMaster?.rows ?? []) as PreparedPopulationRow[];
        // STRICT: the `?? []` below would otherwise turn a failed read into an empty queue — see DistributionUnreadableError.
        const derived = await loadOrDeriveDistributionCurrentStrictForRead(directoryHandle, selMonth, sampleRows, {
          persistAfterReadFold: true,
        });
        return { sample: sampleMaster, dist: derived };
      });
      const all = [...(dist?.entries ?? personalMirror?.entries ?? []), ...adhocEntries];

      // Extract frozen daily quota for the current employee.
      const quota: PersonalQuota = dist?.quotas?.[username]
        ? {
            dailyQuota: dist.quotas[username].dailyQuota,
            daysRemaining: dist.quotas[username].daysRemainingAtAssignment,
            sampleCount: dist.quotas[username].sampleCount,
          }
        : null;

      // Real-month answers, plus the ad-hoc stores' own (see adhocAnswersPromise):
      // every row's answers are read from the store that row's writes go to.
      // Oversight reads every assignee: one employee's unreadable answer chain
      // must not blank the whole queue (it did — XQ-ANS-005). The failure is
      // isolated per employee, logged, and surfaced below by name.
      const unreadableAssignees: string[] = [];
      const answerItems = await timeAnswerStep("load.answers", async () => canSeeAll
        ? [
            ...(
              await Promise.all(
                [...new Set(all.map((e) => e.assignedTo))].map((u) =>
                  loadEmployeeAnswers(directoryHandle, selMonth, u).then(
                    (file) => {
                      // Listed on the share but not openable here: their rows would
                      // read as "not inspected" when the answers may well exist.
                      if (file.unreadableSegments?.length) unreadableAssignees.push(u);
                      return file;
                    },
                    (err: unknown) => {
                      logError("xrayReferrals:loadEmployeeAnswers", err, { action: u });
                      unreadableAssignees.push(u);
                      return null;
                    }
                  )
                )
              )
            ).flatMap((f) => f?.items ?? []),
            ...adhocAnswerItems,
          ]
        : [...ownAnswerFile!.items, ...adhocAnswerItems]);

      // Boot reporting FIRST, then the staleness check (DEFECT 8). The previous
      // order -- bail on a stale token before touching bootProgress -- assumed a
      // newer load would re-register and re-report these keys. It never does:
      // `bootReportedRef` was already consumed by THIS pass, so the newer one
      // runs with isInitialLoad === false and the six keys stayed "loading"
      // forever. Only `commit()` may be gated on the token.
      finalizeBootSources();
      if (token !== loadTokenRef.current) return; // superseded by a newer month selection

      commit(all, quota, sample, answerItems);
      if (unreadableAssignees.length > 0) {
        setStatusMsg({
          type: "error",
          text: getLabels().ew_answers_partial_load.replace("{users}", unreadableAssignees.join("، ")),
        });
      }
    } catch (err) {
      // Boot reporting FIRST, mirroring the success path above (DEFECT 8) and
      // regardless of the token: the newer pass never re-registers these keys,
      // so a superseded rejection that skipped this left them "loading". A
      // source in "error" is terminal and deliberately does not block
      // `allLoaded` (see bootProgress.ts), so this can only unblock boot.
      // `finalizeBootSources` is first-writer-wins, so a throw AFTER the mirror
      // fast path already marked these loaded does not downgrade them.
      finalizeBootSources(err instanceof Error ? err.message : String(err));
      if (token !== loadTokenRef.current) return;
      // A silent background refresh must not force-close an open inspection form on
      // a transient read hiccup — log it for observability and leave the current
      // selection/panel exactly as it was; the next successful refresh (or manual
      // navigation) will recover the data.
      if (silent || painted) {
        logError("xrayReferrals:loadData:silentRefresh", err);
        return;
      }
      setLoadState("error");
    }
  }, [directoryHandle, selMonth, username, canSeeAll, localSubmissions, heldPriority]);
  /* eslint-enable react-hooks/preserve-manual-memoization */

  // eslint-disable-next-line react-hooks/set-state-in-effect -- async data load; setState fires inside loadData's async callback, not synchronously in the effect body
  useEffect(() => { void loadData(); }, [loadData]);

  // Re-fetch on the app-wide refresh signal (manual toolbar button + 5-minute
  // auto-refresh) so a referral/reassignment made by someone else -- or on
  // another machine -- shows up without navigating away and back. Passed silently
  // so it never force-closes an employee's currently open inspection form (see the
  // `silent` handling inside loadData above). `ownAnswerBroadcastRef` skips this
  // view's OWN submit announcement — handleSave's setAnswers already reconciled
  // it (same idiom as useApprovalData.ts's ownDecisionBroadcastRef).
  const ownAnswerBroadcastRef = useRef(false);
  // A9: an employee's queue depends on distribution, requests, the month manifest
  // and THEIR OWN answers. A colleague saving their own answer (the common case at
  // N >= 3, every tick) is none of those, so it no longer reloads the queue; a
  // supervisor's on-behalf answer, reopen or quality note on this employee's row
  // names them as an owner (`answersMayConcern`) and still does. Oversight users
  // render everyone's answers and keep reloading on every change.
  //
  // Ad-hoc rows: their stores are probed by `workspaceSync` (they report `distribution` /
  // `answers` with unknown owners), so they need no special case here.
  useEffect(() => subscribeToDataChange(ALL_DATA_REFRESH_FAMILIES, (detail) => {
    if (ownAnswerBroadcastRef.current) return;
    if (canSeeAll || detail.source !== "periodic") {
      void loadData({ silent: true });
      return;
    }
    const touchesQueue =
      detail.changed.has("distribution") ||
      detail.changed.has("requests") ||
      detail.changed.has("manifest") ||
      answersMayConcern(detail, username);
    if (touchesQueue) void loadData({ silent: true });
  }), [loadData, canSeeAll, username]);

  async function handleTplSelect(id: string): Promise<void> {
    await applyTemplate(id, canSetTemplate);
  }

  // Module-level (createSaveAnswerHandler, above) so this component body stays
  // inside the repo's `max-lines-per-function` budget. `ownBroadcastRef` is
  // read only inside the async `handleSave` this returns (an event-handler
  // call chain), never during render — the same exemption `createReopenHandlers`
  // below already carries for its own refs.
  // eslint-disable-next-line react-hooks/refs -- see above
  const handleSave = createSaveAnswerHandler({
    directoryHandle, username, role, activeTpl, selMonth,
    canSubmitAnswers, canAnswerOnBehalf, setAnswers, setStatusMsg,
    ownBroadcastRef: ownAnswerBroadcastRef, setDirtyEntryId, recordLocalSubmission: localSubmissions.record, markUnsynced,
    hasOwnPendingRequest: (id) => pendingReferralIds.has(id) || pendingReplacementIds.has(id),
    // An unreachable share must not block saving into the outbox; the
    // in-memory check above still applies then.
    hasPendingRequestOnDisk: (id, assignee) =>
      hasPendingTransferOnCase(directoryHandle, folderForRow(id), assignee, id).catch((error: unknown) => {
        logError("xrayReferrals:hasPendingTransferOnCase", error);
        return false;
      }),
  });

  // Both reopen handlers live at module scope (createReopenHandlers, above) to
  // keep this component body inside the repo's `max-lines-per-function` budget.
  // Behaviour is unchanged — they are the same two functions, closing over the
  // same values, now passed explicitly.
  // `loadData` bumps loadTokenRef.current, but only inside the async handlers this factory
  // returns (an event-handler call chain), never during render — the same exemption the two
  // prop callbacks further down used to carry one each.
  // eslint-disable-next-line react-hooks/refs -- see above
  const { handleReopenAnswer, handleRequestReopen, handleBulkReopenDone } = createReopenHandlers({
    directoryHandle,
    folderForRow,
    username,
    role,
    selMonth,
    canReopenAnswer,
    canSubmitAnswers,
    canReopenInstant,
    setStatusMsg,
    selectEntry,
    reload: loadData,
    ownBroadcastRef: ownAnswerBroadcastRef,
  });
  // «لا يوجد صورة» answers are معلّقة, not finished: they may be transferred or replaced.
  const isOnHoldAnswer = (answer: ItemAnswer): boolean =>
    isNoImageSubmission(answer, resolveTemplateForAnswer(answer, templatesById, activeTpl));
  const {
    replacementDialog, setReplacementDialog, replacementError, setReplacementError, replacementBusy,
    openReplacementDialog, handleReplace,
  } = useReplacementFlow({
    directoryHandle, username, role, selMonth, canRequestReplacement, canApproveReplacements, sampleMaster, allEntries,
    pendingReplacementIds, stageMappings, setSampleMaster, setAllEntries, setStatusMsg,
    folderForRow, loadData, selectEntry,
    isAnswered: (entry) => submittedCaseIds([entry.xrayImageId], () => entry.assignedTo, answersMap, isOnHoldAnswer).length > 0,
  });

  // ── Selection helpers ──────────────────────────────────────────────────────
  const { toggleSelect, selectAll, clearSelection } = createQueueSelection(setSelectedIds);

  // ── Reassignment handler (shared by all three sample-choosing methods) ─────

  const openReassignModal = createOpenReassignModal({ setStatusMsg, setReassignError, setReassignModal });

  async function handleReassignConfirm(toEmployee: string, reason: string): Promise<void> {
    // Handler-boundary check — mirrors every other mutating handler in this
    // file (render-boundary gating alone is not enough: the modal that calls
    // this could in principle be reopened from stale state). Either capability
    // opens this dialog (the panel/personal entry points require
    // `submit-referrals`, the oversight bar `bulk-reassign-referrals`), and
    // both land here.
    if (!canSubmitReferrals && !canBulkReassignReferrals) {
      setReassignError("لا تملك صلاحية إحالة العينات، أو أن مساحة العمل للقراءة فقط.");
      return;
    }
    if (!reassignModal || !selMonth) return;
    const answeredIds = submittedCaseIds(reassignModal.xrayImageIds, (id) => entriesById.get(id)?.assignedTo, answersMap, isOnHoldAnswer);
    if (answeredIds.length > 0) {
      setReassignError(getLabels().ew_request_blocked_answered.replace("{ids}", answeredIds.join("، ")));
      return;
    }
    setReassignBusy(true);
    setReassignError(null);
    try {
      // ALWAYS a request, never a direct write — identical to إحالة (referral)
      // and استبدال (replacement). The submitter's own permissions decide
      // whether they can then approve it in ew/referral-approval; they never
      // decide whether a reviewable record exists. That record (who asked, when,
      // which samples, who decided, when) is the point of the flow, which is why
      // it is kept even when the same person submits and approves seconds later.
      //
      // A selection can legitimately span the real month and an ad-hoc import
      // (both render in this table) and each lives in its own store, so submit
      // per store rather than refusing the mixed case: a request is per-folder
      // by construction. The old per-row referral path rejected such a
      // selection outright, which is a worse answer than splitting it.
      // «غير موزعة» rows have no owner to ask: an admin assigns them directly
      // (a first assignment, as the distribution screen does), audited below.
      // Anyone else cannot route them at all, so they are skipped, not sent.
      const undistributedIds = new Set(entries.filter(isUndistributedEntry).map((e) => e.xrayImageId));
      const toAssign = role === "admin" ? reassignModal.xrayImageIds.filter((id) => undistributedIds.has(id)) : [];
      let assignedTotal = 0;
      if (toAssign.length > 0) {
        const assigned = await assignUndistributedCases(directoryHandle, selMonth, toAssign, toEmployee, username);
        if (!assigned.ok) {
          setReassignError(assigned.error);
          return;
        }
        assignedTotal = assigned.assigned;
        void appendWorkspaceAction(directoryHandle, {
          actor: username,
          actorRole: role,
          action: "distribution-bulk-assigned",
          monthFolderName: selMonth,
          target: toEmployee,
          details: { samples: assignedTotal, source: "queue-bulk-assign-undistributed" },
        });
      }
      const byFolder = new Map<string, string[]>();
      for (const id of reassignModal.xrayImageIds) {
        if (undistributedIds.has(id)) continue;
        const folder = folderForRow(id);
        const bucket = byFolder.get(folder);
        if (bucket) bucket.push(id);
        else byFolder.set(folder, [id]);
      }

      const createdRequests: { folder: string; requestId: string; fromEmployee: string; xrayImageIds: string[] }[] = [];
      let skippedTotal = 0;
      for (const folder of [...byFolder.keys()].sort()) {
        const requested = await submitReassignmentRequests({
          directoryHandle,
          monthFolderName: folder,
          xrayImageIds: byFolder.get(folder) ?? [],
          reassignedTo: toEmployee,
          requestedBy: username,
          reason,
          // Namespaced per folder so ids stay unique across stores while
          // remaining stable across retries of this same confirm click.
          sourceRequestId: `${reassignModal.sourceRequestId}::${folder}`,
        });
        if (!requested.ok) {
          // The modal keeps its sourceRequestId, and already-written requests
          // de-duplicate by id, so re-clicking "confirm" is always safe.
          setReassignError(requested.error ?? "حدث خطأ غير متوقع أثناء إرسال طلب إعادة التعيين.");
          return;
        }
        createdRequests.push(...requested.createdRequests.map((group) => ({ ...group, folder })));
        skippedTotal += requested.skipped.length;
      }

      const requestedTotal = createdRequests.reduce((sum, g) => sum + g.xrayImageIds.length, 0);
      if (requestedTotal === 0 && assignedTotal > 0) {
        setReassignModal(null);
        clearSelection();
        setStatusMsg({ type: "ok", text: getLabels().ew_assign_undistributed_done.replace("{n}", String(assignedTotal)).replace("{name}", toEmployee) });
        await loadData({ silent: true });
        return;
      }
      if (requestedTotal === 0) {
        setReassignError("لا توجد عينات مؤهلة للإحالة ضمن هذا التحديد.");
        return;
      }
      void appendWorkspaceAction(directoryHandle, {
        actor: username,
        actorRole: role,
        action: "referral-requested",
        monthFolderName: selMonth,
        target: toEmployee,
        details: {
          samples: requestedTotal,
          requests: createdRequests.length,
          skipped: skippedTotal,
          source: reassignModal.source,
        },
      });
      // A user who may approve transfers skips the approval desk (owner,
      // 2026-12-08): the request record is written above, then approved here.
      const direct = canApproveReferrals
        ? await approveOwnReferrals({ directoryHandle, requests: createdRequests, toEmployee, username, role })
        : null;
      setReassignModal(null);
      clearSelection();
      if (direct) {
        setStatusMsg(direct.firstError === null
          ? { type: "ok", text: getLabels().ew_referral_direct_done.replace("{n}", String(direct.approvedSamples)).replace("{name}", toEmployee)
              + (skippedTotal > 0 ? ` تم تخطي ${skippedTotal} عينة.` : "") }
          : { type: "error", text: getLabels().ew_referral_direct_partial.replace("{n}", String(direct.approvedSamples)).replace("{error}", direct.firstError) });
        await loadData({ silent: true });
        notifyLocalDataChange(["requests", "distribution"]);
        return;
      }
      const requestCountText = createdRequests.length > 1
        ? ` (${createdRequests.length} طلبات — طلب لكل موظف مصدر)`
        : "";
      const assignedPrefix = assignedTotal > 0
        ? getLabels().ew_assign_undistributed_done.replace("{n}", String(assignedTotal)).replace("{name}", toEmployee) + " "
        : "";
      setStatusMsg({
        type: "ok",
        text: assignedPrefix + (skippedTotal > 0
          ? `تم إرسال طلب إحالة ${requestedTotal} عينة إلى ${toEmployee}${requestCountText} — بانتظار موافقة المشرف. تم تخطي ${skippedTotal} عينة.`
          : `تم إرسال طلب إحالة ${requestedTotal} عينة إلى ${toEmployee}${requestCountText} — بانتظار موافقة المشرف.`),
      });
      // Silent — follows an already-successful write, not a month/user change;
      // must refresh the queue in place rather than flashing the loading state.
      await loadData({ silent: true });
    } catch (error) {
      // Was a hand-rolled `error instanceof Error ? error.message : "..."` —
      // the exact raw-English-on-an-Arabic-screen pattern `thrownWriteErrorText`
      // exists to prevent (see its doc comment above), and unlike every sibling
      // handler in this file it never called `logError`/`logCodedError` either.
      setReassignError(thrownWriteErrorText(error));
    } finally {
      setReassignBusy(false);
    }
  }

  // ── Cell renderer ──────────────────────────────────────────────────────────

  const renderCell = createRenderCell({ selectedIds, toggleSelect, answersMap, stageMappings, template: activeTpl, templatesById, labels: L, unsyncedKeys, hijriDates });

  // ── Custom filter override for answerStatus ────────────────────────────────
  // LOG-03: memoized — an unstable identity here makes DataTable's filteredRows
  // memo recompute every render and re-emit onFilteredRowsChange.
  const rowMatchesFilter = useMemo(
    () => buildAnswerStatusFilter(answersMap, activeTpl, templatesById),
    [answersMap, activeTpl, templatesById]
  );

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <section className="page-shell ew-page ew-xr-page-shell" dir="rtl" ref={pageSectionRef}>
      <PageHeader
        eyebrow={L.page_xray_referrals_eyebrow}
        title={L.page_xray_referrals_title}
        subtitle={canSeeAll ? L.page_xray_referrals_subtitle_all : L.page_xray_referrals_subtitle_own}
      >
        <QueueToolbar
          labels={L}
          templates={tplIndex}
          selectedTemplateId={selTplId}
          activeTemplate={activeTpl}
          canSetTemplate={canSetTemplate}
          onTemplateChange={(id) => { void handleTplSelect(id); }}
          onReloadTemplate={() => { if (selTplId) void applyTemplate(selTplId, false); }}
        />
      </PageHeader>

      <PendingAnswersBanner directoryHandle={directoryHandle} username={username} />

      {/* Scoped to the DataTable's currently filtered rows (not `allEntries`), so
          export/bulk-reopen act only on what the applied filters show. */}
      <PendingCorrections
        directoryHandle={directoryHandle}
        monthFolderName={selMonth}
        entries={filteredTableEntries}
        answersMap={answersMap}
        template={activeTpl}
        templatesById={templatesById}
        username={username}
        role={role}
        labels={L}
        canManage={canManagePendingCorrections}
        onChanged={() => loadData({ silent: true })}
        folderForEntry={(entry) => folderForRow(entry.xrayImageId)}
      />

      {statusMsg && (
        <div className={`${statusMsg.type === "ok" ? "ew-msg-ok" : "ew-msg-error"} ew-msg-dismissible`} role="status">
          <span>{statusMsg.text}</span>
          <button type="button" className="ew-msg-dismiss-btn" aria-label="إغلاق" onClick={() => setStatusMsg(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Design handoff §"الحالات": the shared StateViews components rather than
          two bare paragraphs — and, for the error case, a way back. `loadData()`
          with no options is the non-silent path, which is what a retry should
          be: it re-flashes the loading state and re-reads from scratch.

          The two strings are deliberately UNCHANGED. Sibling regression tests
          assert these exact texts are ABSENT during a silent background refresh
          (a placeholder there would mean the open inspection form had just been
          unmounted, taking any unsaved draft with it); rewording them would
          leave those assertions passing while testing nothing at all. */}
      {loadState === "loading" && <LoadingState label="جاري التحميل..." />}
      {loadState === "error" && (
        <ErrorState
          title="تعذر تحميل البيانات."
          actions={
            <button type="button" className="ew-btn-secondary" onClick={() => { void loadData(); }}>
              {L.ew_load_retry_btn}
            </button>
          }
        />
      )}

      {/* Zero assignments: the shared EmptyState the sibling Employee Workspace
          views already use (XrayInspectionResults, ReferralApproval), instead of
          a table with a header row and nothing under it. Only in "ready" —
          "idle" is the pre-first-load tick and must not flash an empty state. */}
      {/* `!showingRetainedDraft`: when the employee's last row was reassigned
          away mid-edit, the empty state must not replace the panel that is
          still holding their unsaved answers. */}
      {loadState === "ready" && entries.length === 0 && !showingRetainedDraft && (
        <EmptyState
          icon={<CalendarOff />}
          title={
            canSeeAll
              ? "لا توجد عينات موزّعة في هذا الشهر"
              : "لا توجد عينات مسندة إليك في هذا الشهر"
          }
          description="ستظهر العينات هنا فور توزيعها من تبويب معالجة المجتمع."
        />
      )}

      {(loadState === "idle" ||
        (loadState === "ready" && (entries.length > 0 || showingRetainedDraft))) && (() => {
        // True whenever the `columns` memo actually prepended the select-checkbox
        // column (personal-scope users always; oversight users only when permitted
        // to bulk-reassign — see the `columns` memo above).
        const hasSelectColumn = columns[0]?.id === SELECT_COL_ID;
        // Everything the bar reports and acts on is filtered through the SAME
        // eligibility predicate the submit path uses (referral/planReassignment.ts),
        // so a button that says N requests exactly N. A completed or replaced row
        // can never be reassigned — counting it, or feeding it to the dialog only
        // for the planner to drop it again, is what made these buttons look broken.
        const selectableVisibleIds = filteredTableEntries
          .filter(isReassignEligible)
          .map((e) => e.xrayImageId);
        // Selected ids are kept across filter changes and silent refreshes on
        // purpose (cross-page selection), so they are re-checked against the
        // CURRENT entries here: a row that has since been completed, replaced or
        // dropped from the month must not be counted or submitted.
        const eligibleSelectedIds = [...selectedIds].filter((id) => {
          const entry = entriesById.get(id);
          return entry !== undefined && isReassignEligible(entry);
        });
        // Bug fix: SELECT_COL_ID is `alwaysVisible: true`, but DataTable's own
        // default-column-config builder (used whenever no saved preset exists yet —
        // i.e. every first-time user) only marks a column visible if its id is in
        // `defaultVisible`; `alwaysVisible` only affects column ORDER, not whether
        // it's filtered out of `visibleCols`. DEFAULT_VISIBLE never listed the select
        // column, so on a fresh workspace the checkbox column was silently hidden for
        // BOTH the personal referral-selection flow and this new oversight bulk-reassign
        // flow until a user happened to open "الأعمدة" and turn it on manually — a real
        // contributor to the reported "not able to do that" gap.
        const defaultVisibleCols = hasSelectColumn ? [SELECT_COL_ID, ...DEFAULT_VISIBLE] : DEFAULT_VISIBLE;
        // Design handoff §3 grid. The queue container IS the two-column grid
        // now: DataTable renders a Fragment, so its toolbar / table / pagination
        // are direct children here and the toolbar can span `1 / -1` above both
        // columns while the table and the panel start on the same line. That is
        // only expressible if they are siblings — a wrapper around the table
        // would put the search bar back inside one column.
        //
        // `--with-bar` is passed explicitly rather than inferred in CSS because
        // the row tracks are placed by line number (see XrayReferrals.css): the
        // selection bar is conditional, and auto-placement would re-flow the
        // panel underneath the pagination the moment it appeared.
        const showSelectionBar = (canReassignSamples || canSubmitAnswers || canReopenAnswer) && entries.length > 0;
        // Bulk reopen: the selected rows, else every filtered row. An employee
        // asks for their own submitted cases; a supervisor/admin holding
        // `ew.reopenAnswer` reopens anyone's at once (owner, 2026-12-08).
        const reopenSource = selectedIds.size > 0
          ? filteredTableEntries.filter((e) => selectedIds.has(e.xrayImageId))
          : filteredTableEntries;
        const reopenCases = canSubmitAnswers || canReopenAnswer
          ? reopenSource
              .filter((e) => (canReopenAnswer || e.assignedTo === username) && e.status !== "replaced" && isStudied(e))
              .map((e) => ({ monthFolderName: folderForRow(e.xrayImageId), xrayImageId: e.xrayImageId, assignedTo: e.assignedTo }))
          : [];
        const tableEl = (
          <div className={`ew-ref-queue ew-xr-grid${showSelectionBar ? " ew-xr-grid--with-bar" : ""}`}>
            {showSelectionBar && (
              <ReassignSelectionBar
                selectedCount={selectedIds.size}
                eligibleSelectedCount={eligibleSelectedIds.length}
                filteredCount={filteredTableEntries.length}
                eligibleFilteredCount={selectableVisibleIds.length}
                onReassignSelected={() => openReassignModal(eligibleSelectedIds, "selected")}
                onReassignFiltered={() => openReassignModal(selectableVisibleIds, "filtered")}
                onSelectAllFiltered={() => selectAll(selectableVisibleIds)}
                onClear={clearSelection}
                canReassign={canReassignSamples}
                extraActions={(canSubmitAnswers || canReopenAnswer) && (
                  <ReopenFilteredButton
                    directoryHandle={directoryHandle}
                    cases={reopenCases}
                    username={username}
                    role={role}
                    instant={canReopenInstant || canReopenAnswer}
                    onDone={(instant) => { void handleBulkReopenDone(instant); }}
                  />
                )}
              />
            )}
            <DataTable<DistributionEntry>
              columns={columns}
              rows={displayEntries}
              getRowKey={(e) => e.xrayImageId}
              renderCell={renderCell}
              storageKey={COL_KEY}
              defaultVisible={defaultVisibleCols}
              density="compact"
              stickyColumnIds={hasSelectColumn ? [SELECT_COL_ID, "xrayImageId", "answerStatus"] : ["xrayImageId", "answerStatus"]}
              isAdmin={canSeeAll}
              canConfigureColumns={canConfigureColumns}
              initialColConfig={colPreset}
              onColConfigChange={(cfg) => {
                setColPreset(cfg);
                persistReferralColumnPreset({
                  directoryHandle,
                  username,
                  canConfigureColumns,
                  preset: buildReferralColumnPreset(cfg, baseColumns),
                });
              }}
              rowMatchesFilter={rowMatchesFilter}
              onFilteredRowsChange={setFilteredTableEntries}
              // The only user actions that make this a different queue: the
              // global month, (oversight) the picked employee, and the case
              // chip. A background re-read is none of them. Both the picker and
              // the case chip belong here because they change the visible row
              // set outright — page 4 of a now one-page result is a dead end.
              // Neither can bounce a reviewer off an open row: resetToken moves
              // PAGING only, never the selection (`expandedKey`/`selEntryId`
              // are untouched).
              resetToken={`${selMonth}::${adhocScope}::${scopeEmployee}::${caseFilter.value}::${caseFilter.importId}::${caseFilter.certScan}`}
              exportFileName={`صور الأشعة المحالة - ${adhocScopeExportLabel(adhocScope, entries, selMonth || "كل الأشهر")}.xlsx`}
              expandedKey={selEntryId}
              onRowClick={(e) => selectEntry(e.xrayImageId)}
              getRowClassName={(entry) => isCompletedOnShare(entry, answersMap, unsyncedKeys) ? "dt-tr--completed" : rowStatusClass(entry, pendingReferralIds, pendingReplacementIds)}
              // Every role that can open this page sees the case chips (an
              // ordinary employee is their primary user); the scope picker
              // stays oversight-only, as before.
              toolbarStart={<CaseFilterBar state={caseFilter} />}
              toolbarEndExtra={
                <>
                  <XrQueueToolbarExtras
                    canSeeAll={canSeeAll}
                    scopeEmployee={scopeEmployee}
                    scopeOptions={scopeOptions}
                    totalCount={entries.length}
                    onChangeScope={setScopeEmployee}
                  />
                  <MoveCasesButton
                    directoryHandle={directoryHandle}
                    month={selMonth}
                    caseFilter={caseFilter.value}
                    entries={filteredTableEntries}
                    isStudied={isStudied}
                    username={username}
                    role={role}
                    onDone={() => { void loadData(); }}
                  />
                </>
              }
            />
            {/* Second grid column: the sticky panel and the empty-state placeholder both live in this one placed track. */}
            <div className="ew-xr-panel-col">
              <QueueSplitResizer enabled={canResizeLayout} sharedRatio={sharedSplitRatio} onCommit={handleSplitCommit} />
              {panelEntry ? (
                <>
                <PanelAuthoringNotice
                  authoring={panelAuthoring}
                  assignee={
                    scopeOptions.find((o) => o.username === panelEntry.assignedTo)?.displayName
                      ?? panelEntry.assignedTo
                  }
                />
                <SampleDetailPanel
                  entry={panelEntry}
                  // The template THIS answer was actually submitted under, not
                  // always the single active selection -- a swapped template
                  // mints fresh field ids, and rendering an old answer against
                  // the new template's ids showed the panel as blank even
                  // though the answer is intact on disk. Falls back to the
                  // active template when there is no saved answer yet (a
                  // brand-new study, correctly answered under it).
                  template={resolveTemplateForAnswer(selAnswer, templatesById, activeTpl)}
                  savedAnswer={selAnswer}
                  readonly={panelAuthoring.readonly}
                  onClose={() => { selectEntry(null); forgetLastOpenSample(username, selMonth); }}
                  // Draft protection (P0): the panel tells us it now holds
                  // unsaved input, so a background refresh that removes this
                  // row keeps it on screen instead of swapping the employee to
                  // a different x-ray. See the retention block further up.
                  onDraftDirty={() => setDirtyEntryId(panelEntry.xrayImageId)}
                  // Previous/next within the filtered set. Both go through
                  // `navigateToSample`, which is the ONLY thing standing between
                  // a deliberate chevron click and a remount that would discard
                  // whatever `onDraftDirty` just reported.
                  // Always supplied, so the control keeps its place in the
                  // header and merely disables at the ends of the filtered set
                  // — a chevron that disappears while the reader is filtering
                  // reads as a bug, and moves everything beside it.
                  onPrevSample={() => { if (prevNavEntry) navigateToSample(prevNavEntry.xrayImageId); }}
                  onNextSample={() => { if (nextNavEntry) navigateToSample(nextNavEntry.xrayImageId); }}
                  hasPrevSample={prevNavEntry !== undefined}
                  hasNextSample={nextNavEntry !== undefined}
                  draftKey={panelDraftKey(panelEntry, selMonth)}
                  legacyDraftKey={legacyPanelDraftKey(panelEntry, selMonth)}
                  onSave={(ans) => handleSave(panelEntry, ans)}
                  onReplace={
                    canOpenReplacementDialog(panelEntry, username, canRequestReplacement, pendingReplacementIds)
                      ? openReplacementDialog
                      : undefined
                  }
                  onReassign={
                    // Same authority as the selection bar (see canReassignSamples):
                    // the panel is just a third way to build the id list. An
                    // oversight user holding `bulk-reassign-referrals` may also
                    // reassign ANOTHER employee's row one at a time — reviewing
                    // one person's queue and moving a single sample out of it is
                    // the natural gesture there, and refusing it while allowing
                    // the same thing in bulk was arbitrary. An ordinary employee
                    // still only reaches their own rows (the `=== username` arm).
                    canReassignSamples
                    && (panelEntry.assignedTo === username || canBulkReassignReferrals)
                    && panelEntry.status === "pending"
                      ? (entry) => openReassignModal([entry.xrayImageId], "single")
                      : undefined
                  }
                  onReopen={
                    canReopenAnswer
                      ? (reason) => { void handleReopenAnswer(panelEntry, reason); }
                      : undefined
                  }
                  onRequestReopen={
                    canSubmitAnswers && panelEntry.assignedTo === username
                      ? (reason) => { void handleRequestReopen(panelEntry, reason); }
                      : undefined
                  }
                />
                </>
              ) : (
                <div className="ew-ref-empty-panel">
                  <strong>اختر عينة لعرض التفاصيل</strong>
                  <span>اضغط على أي صف في القائمة لفتح نموذج الفحص والإجراءات.</span>
                </div>
              )}
            </div>
          </div>
        );

        return (
          <ReferralWorkspaceShell
            stats={personalStats}
            quota={myQuota}
            username={username}
            // Exactly the branch `personalStats` itself takes. Three cases
            // now, because the picker made "not mine" and "everyone's" two
            // different things: everyone, one named other employee, or me.
            scope={
              !canSeeAll || scopeEmployee === username
                ? "own"
                : scopeEmployee === QUEUE_SCOPE_ALL ? "all" : "employee"
            }
            scopeEmployeeName={pickedScopeName}
            showingRetainedDraft={showingRetainedDraft}
            caseFilter={caseFilter}
            labels={L}
            table={tableEl}
          />
        );
      })()}

      <SampleNavDraftDialog
        pendingNavId={pendingNavId}
        labels={L}
        onConfirm={(target) => { setPendingNavId(null); selectEntry(target); }}
        onCancel={() => setPendingNavId(null)}
      />

      {replacementDialog ? (
        <ReplacementDialog
          state={replacementDialog}
          stageMappings={stageMappings}
          error={replacementError}
          busy={replacementBusy}
          onClose={() => {
            setReplacementDialog(null);
            setReplacementError(null);
          }}
          onSelect={(row, reason, fromRecommended) => { void handleReplace(replacementDialog.entry, row, reason, fromRecommended, replacementDialog.requestId); }}
        />
      ) : null}

      {reassignModal ? (
        <ReassignModal
          state={reassignModal}
          entries={entries}
          visibleColumns={visiblePreviewColumns}
          dateFmt={effectiveColConfig.dateFmt}
          answersMap={answersMap}
          template={activeTpl}
          templatesById={templatesById}
          currentUser={username}
          busy={reassignBusy}
          error={reassignError}
          direct={canApproveReferrals}
          onClose={() => {
            if (reassignBusy) return;
            setReassignModal(null);
            setReassignError(null);
          }}
          onConfirm={(toEmployee, reason) => { void handleReassignConfirm(toEmployee, reason); }}
        />
      ) : null}
    </section>
  );
}
