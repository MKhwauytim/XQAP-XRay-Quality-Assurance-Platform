// STAGE 2 OF `docs/architecture/ANSWER_SAVE_DELTA_PROPOSAL_2026-08-27.md` (rev 4).
//
// Wires the append-only answer event log (Stage 0's generic
// `src/data/storage/appendOnlyEventLog.ts` + Stage 1's
// `src/data/answers/answerEventStore.ts`) into the real read/write functions
// this file exports. Every item-state write (`upsertItemAnswer`,
// `upsertItemAnswerOnBehalf`, `reopenItemAnswer`, `setItemQualityNote`) now
// APPENDS an `AnswerEvent` instead of rewriting the whole `{username}.answers.json`
// file; the three request queues (referral/replacement/reopen) move to their
// own `{username}.requests.json`, written with the same whole-file-rewrite
// mechanics they always had (§7 — deliberately NOT migrated to the event log).
//
// `{username}.answers.json` is FROZEN the moment an employee's first event is
// appended (§8) and is never written again after that — it is read-only from
// then on, the migration-seed source for folding that employee's segments. An
// employee who never had one still gets an (empty) one written exactly once,
// at that same moment — see `resolveSeed`'s "FREEZING THE LEGACY SOURCE" note
// for why: it is what lets a corrupted/unreadable legacy source be detected
// forever after (P0-1's "never becomes empty" contract), not just at the
// instant of migration.
//
// NO PERSISTED FOLD CHECKPOINT in Stage 2 (a deliberate scope cut, flagged for
// Stage 3): every read cold-folds `answers.events/` fresh. Stage 1's
// `AnswerFoldCheckpoint`/`buildAnswerFoldCheckpoint` exist and are exercised by
// this file's own tests, but nothing here persists one to disk yet. See the
// Stage 2 completion report for the reasoning and the perf follow-up this implies.

import { sameAnswerUser } from "./answerUser";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { readOptionalJson, safeWriteJson } from "../storage/safeWrite";
import { casFailureFromCause, casLoop, isPermissionLostError, withJitter } from "../storage/casLoop";
import {
  createDeadline,
  recordLadderDwell,
  totalLadderDwellMs,
  INTERACTIVE_WRITE_DEADLINE_MS,
  isDeadlineExpired,
  nextRetryDelayMs,
  type OperationDeadline,
} from "../storage/operationDeadline";
import { logError } from "../storage/errorLogger";
import {
  SEALED_REVALIDATE_MS,
  getSealedAnswerSegmentsEpoch,
  getSealedNamesGeneration,
  stillSealedNames,
} from "./answerSealedSegments";
import { logCodedError, tagErrorOnce, type ErrorCode } from "../storage/errorCodes";
import { createSimpleHasher } from "../storage/jsonEnvelope";
import { DIRECTORY_READ_CONCURRENCY, listDirectoryEntries } from "../storage/directoryScan";
import { isNotFoundError, isSnapshotStaleError, writeStepOf } from "../storage/transientFileErrors";
import { ensureMonthWritable } from "../population/monthLock";
import { bumpWorkspaceEpoch, workspaceEpoch, workspaceScopeId } from "../storage/inFlightReads";
import { mapWithConcurrency } from "../storage/concurrency";
import { subscribeToDataRefresh } from "../workspace/dataRefreshSignal";
import { getDistributionDeviceId } from "../distribution/distributionEventStore";
import { stableAnswerChain } from "./answerSegmentChain";
import type { SegmentWriterIdentity, AppendOnlyEventLogConfig } from "../storage/appendOnlyEventLog";
import {
  ANSWER_EVENTS_DIR,
  ANSWER_EVENT_SEGMENT_SUFFIX,
  ANSWER_EVENT_LOG,
  AnswerFoldError,
  appendAnswerEventSegment,
  foldAnswerEvents,
  readAnswerEventDelta,
  type AnswerEvent,
  type AnswerLegacySeed,
} from "./answerEventStore";
import type { EmployeeAnswerFile, ItemAnswer } from "./answerTypes";
import type { ReferralRequest, ReopenRequest, ReplacementRequest } from "../referral/referralTypes";
import { foldSnapshotPlusDelta, isV1OffsetKey, v1OffsetKey, type AnswerSnapshot } from "./v2/answerSnapshot";
import type { SnapshotStat } from "./v2/answerSnapshotStore";
import {
  ANSWER_EVENTS_FOLDERS,
  answerAssigneeFolderName,
  getAnswerEventsDir,
  getPopulationMonthDir,
  getSampleEmployeeDir,
  getAnswerEventsLayout,
  getSampleMainDir,
  LEGACY_MONTH_SUBFOLDERS,
  safeWorkspaceFilePart,
} from "../workspace/workspacePaths";
import { getLabels } from "../labels/labelsStore";
import { timeAnswerStep } from "./answerTimings";
import {
  listAssigneeFolders,
  readAssigneeState,
  resolveAssigneeFolderOwner,
  type AssigneeReadOptions,
  type AssigneeReadResult,
} from "./v2/assigneeEventReader";
import { maybeScheduleCompaction } from "./compaction/compactAssignee";
import { ensureAnswerEventsLayoutForWrite } from "./v2/answerEventsLayout";
import { touchAnswerFolderHead } from "./v2/answerFolderHeads";
import { markAnswerPendingLocally, mirrorAnswerLocally, queueAnswerForLanding } from "./answerLocalMirror";
import type { OutboxIdentity } from "./answerLocalMirror";

export { ANSWER_EVENTS_DIR, ANSWER_EVENT_SEGMENT_SUFFIX };

const ANSWERS_FOLDER = LEGACY_MONTH_SUBFOLDERS.employeeAnswers;

/**
 * `updateEmployeeRequestsFile`'s own casLoop tuning, carried over unchanged
 * from the pre-Stage-2 `updateEmployeeAnswerFile` (B-XQIO032) — same
 * reasoning, same numbers. The request-queue file is lower-stakes than the
 * item-answer stream it used to share a file with (it is now a small,
 * low-volume, whole-file-rewrite file, same mechanics as before), but nothing
 * about that reasoning changed, so the ladder did not either.
 */
const ANSWER_SAVE_MAX_RETRIES = 14;
const ANSWER_SAVE_BASE_DELAY_MS = 150;

async function getAnswersDir(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<DirectoryHandleLike> {
  return getSampleEmployeeDir(directoryHandle, monthFolderName, true);
}

async function getLegacyAnswersDir(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<DirectoryHandleLike> {
  const monthDir = await getPopulationMonthDir(directoryHandle, monthFolderName, false);
  return monthDir.getDirectoryHandle(ANSWERS_FOLDER, { create: false });
}

/** Exported for the selective-restore catalog (`backup/restoreScope.ts`). */
export const ANSWERS_SUFFIX = ".answers.json";
/** Exported for the selective-restore catalog (`backup/restoreScope.ts`). */
export const REQUESTS_SUFFIX = ".requests.json";

function answerFileName(username: string): string {
  // Strip path-dangerous characters so a crafted username can't escape the
  // answers folder (path traversal / separators). Usernames are otherwise
  // admin-controlled and normalized lowercase.
  const safe = safeWorkspaceFilePart(username);
  return `${safe}${ANSWERS_SUFFIX}`;
}

function requestsFileName(username: string): string {
  const safe = safeWorkspaceFilePart(username);
  return `${safe}${REQUESTS_SUFFIX}`;
}

function emptyAnswerFile(username: string, monthFolderName: string): EmployeeAnswerFile {
  return { username, monthFolderName, revision: 0, items: [] };
}

/**
 * Per-item value-history cap (A4). A documented retention decision, not silent
 * loss: on overflow the first/original entry is always preserved and only the
 * middle is pruned, so the earliest recorded state and the most recent
 * VALUE_HISTORY_CAP-1 changes are always available.
 *
 * MUST stay equal to `ANSWER_VALUE_HISTORY_CAP` in `answerEventStore.ts` — that
 * module's own test asserts the two agree, so drift fails the suite.
 */
export const VALUE_HISTORY_CAP = 20;

/**
 * Same normalization `normalizeUsername` (auth/userManagement) applies, inlined
 * so the answer-storage layer keeps no dependency on the auth module. Used only
 * to compare two usernames for equality, never to build a file name — that is
 * `answerFileName`/`safeWorkspaceFilePart`'s job.
 */

/* ───────────────────────── monotonic event clock ─────────────────────────
 * `eventAt` is the fold's PRIMARY total-order key (§4); `eventId` is only a
 * same-instant tie-break, and it is a random UUID — its string order carries
 * no relationship to call order. `Date.now()`/`toISOString()` alone is
 * millisecond-resolution, and two `await`ed writes from the same process
 * routinely land in the same millisecond (an in-memory workspace, a fast
 * share, two awaits with no real I/O between them) — without this, the SECOND
 * of two rapid same-item writes could sort BEFORE the first purely by UUID
 * luck, silently discarding the newer save. This keeps every `eventAt` this
 * process issues strictly increasing (still a valid ISO-8601 instant, just
 * pushed forward at most a few ms during a burst), which is enough to make
 * "the later call wins" true again for the single-process case without
 * touching Stage 1's comparator or its `authority` tie-break (both still
 * matter across DIFFERENT processes/machines, where this clock cannot help). */
let lastIssuedAnswerEventAtMs = 0;

function nextAnswerEventAt(): string {
  const now = Date.now();
  const ms = now > lastIssuedAnswerEventAtMs ? now : lastIssuedAnswerEventAtMs + 1;
  lastIssuedAnswerEventAtMs = ms;
  return new Date(ms).toISOString();
}

/** The identity an answer event will carry, fixed at SUBMIT time so a later (possibly repeated) landing is idempotent. */
export function mintAnswerEventIdentity(): OutboxIdentity {
  return { eventId: crypto.randomUUID(), eventAt: nextAnswerEventAt() };
}

/** @internal test-only — forget the monotonic floor so a fresh test starts from the real clock. */
export function __resetAnswerEventClockForTests(): void {
  lastIssuedAnswerEventAtMs = 0;
}

/* ─────────────────────── error-code tagging helpers (Stage 2) ───────────── */

/** Tag+log a coded failure without shadowing a more specific code already on `error`. */
function tagAndLog(error: unknown, context: string, code: ErrorCode): unknown {
  tagErrorOnce(error, code);
  logCodedError(context, code, error);
  return error;
}

/* ─────────────────── in-memory, per-tab-session event cache (perf) ────────
 *
 * THE PROBLEM: every one of Stage 2's write functions needs the CURRENT
 * folded item state before it can decide what to append (`performAnswerWrite`
 * reads, then decides, then appends). Before this cache, that read was
 * `readAnswerEventDelta(mainDir, {})` — an EMPTY offsets map — on every single
 * call, meaning `readSegmentTails` (`directoryScan.ts`) treated every segment
 * in the month's FLAT, ALL-EMPLOYEES `answers.events/` directory as unread and
 * transferred its full content from byte 0, every time. Because the directory
 * is flat by design (§3 of the proposal — segment names carry no username), an
 * employee's own save paid the cost of every OTHER employee's activity too:
 * the read cost scaled with TOTAL TEAM MONTHLY ACTIVITY, not the saving
 * employee's own growth — a structurally worse version of the exact scaling
 * problem this whole rewrite exists to fix.
 *
 * THE FIX, deliberately NOT a disk-persisted checkpoint (unlike distribution's
 * `distribution.checkpoint.json` sidecar — see `distributionStorage.ts`):
 * round 2 of the design review already rejected a shared, disk-written,
 * per-month file bumped by every employee's save, because that recreates the
 * XQ-IO-032 incident pattern (many concurrent writers contending on one
 * shared file) on the app's HIGHEST-frequency write path. So this cache is
 * in-memory, per-tab, and non-persisted: it holds every `AnswerEvent` this tab
 * has read so far for a (workspace root, month), plus the exact
 * `knownOffsets`/`offsets` shape `readAnswerEventDelta` already accepts and
 * returns (Stage 0's `readSegmentTails` machinery — already built, already
 * tested, previously never fed anything but `{}`). A read after the first one
 * for a given (root, month) in this tab therefore transfers only the bytes
 * appended since the LAST time this tab looked — usually just this tab's own
 * previous save, landing in its own open segment — instead of the whole
 * directory.
 *
 * WHY THIS NEVER NEEDS A LATE-EVENT GUARD (unlike distribution's checkpoint,
 * which resumes a FOLDED accumulator and therefore needs `isEventOutOfOrder`
 * to protect against non-commutative incremental folding): this cache stores
 * only RAW EVENTS, never a folded result. Every call to `foldEmployeeEvents`
 * still folds the complete accumulated raw-event list from scratch, and the
 * fold's own comparator (`compareAnswerEventsForFold`) sorts by
 * `(eventAt, authority, eventId)` regardless of the order events were
 * appended to this array or the order segments happened to be read in. A
 * "late" event — one whose bytes reach this tab after a later-timestamped
 * event's bytes already did — is simply one more array entry the next full
 * fold sorts into its correct place. There is no accumulator to corrupt.
 *
 * SCOPING: keyed on the STABLE workspace root handle (a `WeakMap`, so a
 * disconnected workspace's entries are naturally collectible — unlike
 * `directoryScan.ts`'s own `appendOnlyCache`, this cache never needs
 * enumeration for a per-root partial clear, only a wholesale drop, so a
 * WeakMap loses nothing `appendOnlyCache`'s plain `Map` needed). Every
 * `getDirectoryHandle()` call returns a FRESH object in both the real File
 * System Access API and this repo's `memoryDirectory.ts` test double, so the
 * key must be the root the caller already holds across calls — exactly the
 * scoping convention `workspaceScopeId`/`bumpWorkspaceEpoch`
 * (`inFlightReads.ts`) and `directoryScan.ts`'s own `appendOnlyCache` already
 * use for the same reason.
 *
 * INVALIDATION — deliberately narrow, matching `directoryScan.ts`'s own
 * `appendOnlyCache`/`resetAppendOnlyDirectoryCache` precedent for exactly this
 * class of cache: only an explicit MANUAL refresh (`AdminToolbar`'s button,
 * `broadcastDataRefresh("manual")`) wholesale-drops it. The 45s periodic sync
 * tick's `"answers"`-family broadcast (workspaceSync.ts's
 * `answersEventsSignature` probe) deliberately does NOT — see
 * `dataRefreshSignal.ts`'s own doc comment on `DataRefreshSource`: "a
 * subscriber holding a cache with its own correct invalidation ... should NOT
 * wholesale-reset on this source -- that would defeat the cache for no
 * correctness benefit." That is exactly this cache's situation: in a team with
 * concurrent activity across many employees, the `"answers"` family changes on
 * most ticks, and wholesale-dropping on every one of those would force a full
 * team-wide re-read on almost every tick — defeating the entire point of this
 * fix for the exact "active team" scenario it targets. Growth by ANY writer
 * (this tab or another machine) is instead always picked up correctly and
 * promptly by the incremental byte-diff read itself, live on every call this
 * tab makes — not merely once per 45s tick — because `readSegmentTails`
 * compares each segment's REAL current size on disk against this tab's last
 * known offset every time, regardless of who grew it.
 *
 * THE ONE CASE THAT NEEDS THE MANUAL SAFETY VALVE: a segment's bytes being
 * REPLACED (not merely grown) under an unchanged name — the shape of a backup
 * restore's `merge-events` action. `readSegmentTails` only ever treats a
 * SHRUNK-OR-UNCHANGED file as "no new tail" (see its own doc: "never a
 * negative-length read"), so a restore that rewrites a sealed segment's bytes
 * without growing it past this tab's last-known offset would not be detected
 * by the incremental diff alone. A restore is a rare, explicit admin action;
 * the manual-refresh safety valve is the same one `directoryScan.ts`'s own
 * segment-adjacent cache already relies on for this identical residual risk,
 * so this cache asks nothing new of the operator.
 *
 * SAFE TO DROP AT ANY TIME, BY CONSTRUCTION: because the cache holds only raw
 * events (never folded state) and a miss simply means "read with `{}`
 * offsets" (today's un-cached behaviour, byte-for-byte), losing this cache —
 * a crash, a tab close, a module reload, an explicit reset — can only ever
 * cost one full re-read. It can never make an unreadable source look empty
 * (P0-1): a `readAnswerEventDelta` failure is thrown BEFORE this cache is
 * updated, so a corrupt/unreadable segment throws exactly as it did before
 * this cache existed, every time, cached or not.
 */

type AnswerEventsCacheEntry = {
  /** Every event this tab has read so far for this (root, month), deduped by
   *  `eventId` — see the module doc for why raw-event dedup is enough (no
   *  fold-order tracking needed). */
  events: Map<string, AnswerEvent>;
  /** `readAnswerEventDelta`'s own `knownOffsets`/`offsets` shape: bytes
   *  already consumed, per segment file name. Persist verbatim as the next
   *  call's `knownOffsets`. */
  offsets: Record<string, number>;
  /** Segments a previous read confirmed sealed (a higher-seq chain sibling was
   *  listed when they were read): the next read skips their `getFile()` and
   *  carries their offset forward. In-memory only, like the rest of the cache. */
  sealedConfirmed?: ReadonlySet<string>;
  /** Freshness of `sealedConfirmed` — see `answerSealedSegments.ts`. */
  sealedEpoch?: number;
  sealedAtMs?: number;
  /** `getSealedNamesGeneration()` taken BEFORE the read that produced `sealedConfirmed`. */
  sealedNamesGen?: number;
  /** Names the last SUCCESSFUL listing showed: the writer's floor (`listedSegmentNames`). */
  listedSegmentNames?: readonly string[];
  /**
   * Layout v2 only: per-assignee read state, keyed by assignee FOLDER name, so
   * one month entry holds every assignee this tab read. Each assignee keeps its
   * own byte offsets (bare live-segment names) — deliberately NOT mixed into
   * `offsets` above, whose bare keys are the v1 flat folder's segment names.
   */
  assignees?: Map<string, AssigneeCacheState>;
};

/** One assignee's in-tab v2 read state (Task 10). Raw events + a parsed snapshot only — never a fold. */
type AssigneeCacheState = {
  snapshot: AnswerSnapshot | null;
  snapshotStat: SnapshotStat | null;
  /** Events read past the snapshot's offsets, minus any the snapshot already folds. */
  delta: Map<string, AnswerEvent>;
  /** Bytes consumed per live segment (bare name in `answers.events/{folder}/`). */
  offsets: Record<string, number>;
  listedSegmentNames: readonly string[];
  seeded: boolean;
};

/** WeakMap<workspace root, Map<monthFolderName, entry>> — see the module doc's SCOPING note. */
let answerEventsCacheByRoot = new WeakMap<DirectoryHandleLike, Map<string, AnswerEventsCacheEntry>>();

/**
 * The frozen legacy seed (hash + items) of an employee this tab has already
 * seen SEEDED, per (root, month, user). `{user}.answers.json` is frozen forever
 * once a `migration-seed` event exists (only the test/seed-only
 * `saveEmployeeAnswers` can still write it, and it drops the memo), so re-reading
 * it on every save cost 4 serial share round trips for an answer that could not
 * differ. Populated ONLY by `resolveSeed` after a successful read of an already
 * seeded employee — never from a failed or missing read, so an unreadable
 * legacy file still throws on the first read of a session (P0-1) and an absent
 * one is never memoized before the shell is frozen. Dropped together with the
 * events cache (manual refresh, restore) — same lifetime, same scoping.
 */
let legacySeedMemoByRoot = new WeakMap<DirectoryHandleLike, Map<string, AnswerLegacySeed>>();

function legacySeedMemoKey(monthFolderName: string, username: string): string {
  return `${monthFolderName}\u0000${username.trim().toLowerCase()}`;
}

function getLegacySeedMemo(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string
): AnswerLegacySeed | undefined {
  return legacySeedMemoByRoot.get(directoryHandle)?.get(legacySeedMemoKey(monthFolderName, username));
}

function setLegacySeedMemo(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  seed: AnswerLegacySeed
): void {
  let perRoot = legacySeedMemoByRoot.get(directoryHandle);
  if (!perRoot) {
    perRoot = new Map();
    legacySeedMemoByRoot.set(directoryHandle, perRoot);
  }
  perRoot.set(legacySeedMemoKey(monthFolderName, username), seed);
}

function dropLegacySeedMemo(directoryHandle: DirectoryHandleLike, monthFolderName: string, username: string): void {
  legacySeedMemoByRoot.get(directoryHandle)?.delete(legacySeedMemoKey(monthFolderName, username));
}

/**
 * Test-only: drop the whole `answers.events/` read cache for every root.
 * Mirrors `distributionStorage.ts`'s `__clearDeriveMemoForTests` — safe to
 * drop at any time by the cache's own "SAFE TO DROP" contract above. Needed
 * by a fault-injection test: without this, a read already cached by an
 * earlier step in the same test (e.g. the write that seeded the answer)
 * short-circuits `readAnswerEventDelta` to "nothing new since my last
 * offset" and never touches disk at all, silently masking the very read
 * failure the test means to exercise.
 */
export function __clearAnswerEventsCacheForTests(): void {
  clearAnswerEventsCache();
}

/**
 * Drop the whole `answers.events/` read cache (every root). Safe at any time by
 * the cache's own contract — the next read is a full one. For a caller that has
 * just rewritten segment bytes underneath it (a backup restore that merged
 * events), where a byte-offset checkpoint may no longer describe the files.
 */
export function clearAnswerEventsCache(): void {
  answerEventsCacheByRoot = new WeakMap();
  legacySeedMemoByRoot = new WeakMap();
  requestQueuesMemo.clear();
  legacyRequestQueuesMemo.clear();
  requestProbeGeneration.clear();
}

/**
 * Segment names the most recent successful read of this month listed — the
 * writer's floor for a stable chain (see `AppendEventSegmentOptions.listedSegmentNames`).
 */
function listedAnswerSegmentNames(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): readonly string[] | undefined {
  return getAnswerEventsCacheEntry(directoryHandle, monthFolderName)?.listedSegmentNames;
}

function getAnswerEventsCacheEntry(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): AnswerEventsCacheEntry | undefined {
  return answerEventsCacheByRoot.get(directoryHandle)?.get(monthFolderName);
}

function setAnswerEventsCacheEntry(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  entry: AnswerEventsCacheEntry
): void {
  let perRoot = answerEventsCacheByRoot.get(directoryHandle);
  if (!perRoot) {
    perRoot = new Map();
    answerEventsCacheByRoot.set(directoryHandle, perRoot);
  }
  perRoot.set(monthFolderName, entry);
}

/** Wholesale-drop every cached (root, month) entry — the ONLY invalidation
 *  trigger this cache has in production (see the module doc's INVALIDATION
 *  note): a fresh `WeakMap` sheds every previous entry with no enumeration
 *  needed, since nothing here requires a targeted per-root clear. */
function resetAnswerEventsCache(): void {
  answerEventsCacheByRoot = new WeakMap();
  legacySeedMemoByRoot = new WeakMap();
  requestQueuesMemo.clear();
  legacyRequestQueuesMemo.clear();
  requestProbeGeneration.clear();
}

/** @internal test-only alias — see `resetAnswerEventsCache`. */
export function __resetAnswerEventsCacheForTests(): void {
  resetAnswerEventsCache();
}

// Module-init side effect, matching `directoryScan.ts`'s own precedent for an
// identical class of cache (see that module's own comment on why this is safe
// to do unconditionally at module scope, and why the `typeof window` guard
// keeps this module importable from Vitest's default `node` test environment
// without throwing): only the admin's explicit MANUAL refresh wholesale-drops
// this cache. A bare `subscribeToDataRefresh` callback receives just the
// `DataRefreshSource` string, so no `changed`-family filtering is needed here
// — the periodic branch is simply a no-op, on purpose (see INVALIDATION above).
if (typeof window !== "undefined") {
  subscribeToDataRefresh((source) => {
    if (source === "manual") resetAnswerEventsCache();
  });
}

/**
 * This tab's own just-appended events, reflected into the cache immediately —
 * zero directory reads, per the module doc's requirement #4. Deliberately a
 * no-op when no cache entry exists yet for this (root, month): every call site
 * (`performAnswerWrite`, `performOnBehalfWrite`) already called
 * `readAllAnswerEventsForMonth` earlier in the SAME casLoop attempt to compute
 * `previous`, which populates the entry — so in practice this only ever finds
 * a live entry to update. Refusing to SEED a partial entry from a write alone
 * (rather than lazily creating one here) keeps the "safe to drop at any time"
 * property intact: a cache entry either reflects a real read of the whole
 * directory as of some point, or it does not exist at all.
 *
 * Offsets are deliberately left untouched: this tab's own segment on disk grew
 * by exactly `events`' encoded bytes, but the next real read reads those same
 * bytes again from the (still-accurate, merely stale) offset — a small,
 * bounded re-read of only this tab's own last save, not the whole directory —
 * and the fold's own `duplicate-event-id` dedup (`foldAnswerEvents`, step 1)
 * discards the re-read copy for free. Tracking the exact resulting segment
 * name/size here instead would duplicate `appendOnlyEventLog.ts`'s own
 * rotation/naming logic a second time for a saving that is not worth that
 * risk.
 */
function reflectLocalAppendInAnswerEventsCache(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  appended: readonly AnswerEvent[]
): void {
  const entry = getAnswerEventsCacheEntry(directoryHandle, monthFolderName);
  if (!entry) return;
  for (const event of appended) entry.events.set(event.eventId, event);
}

/* ─────────────── layout v2: per-assignee slice of the same cache ─────────── */

function getAssigneeCacheState(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string
): AssigneeCacheState | undefined {
  return getAnswerEventsCacheEntry(directoryHandle, monthFolderName)?.assignees?.get(answerAssigneeFolderName(assignee));
}

/** What a v2 read may resume from: this tab's offsets, raw delta and parsed snapshot for the assignee. */
function cachedAssigneeReadOptions(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string
): Pick<AssigneeReadOptions, "knownOffsets" | "cachedDelta" | "cachedSnapshot"> {
  const state = getAssigneeCacheState(directoryHandle, monthFolderName, assignee);
  if (!state) return {};
  return {
    knownOffsets: { ...state.offsets },
    cachedDelta: [...state.delta.values()],
    cachedSnapshot: state.snapshot && state.snapshotStat ? { stat: state.snapshotStat, snapshot: state.snapshot } : null,
  };
}

/**
 * Record a SUCCESSFUL v2 read (a failed one throws before reaching here, so the
 * cache is never poisoned — same contract as the v1 month cache). A rebuild's
 * events include `archive/`, which the live offsets do not describe, so a
 * rebuild drops the assignee's state and the next read starts cold.
 */
function storeAssigneeRead(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string,
  read: AssigneeReadResult
): void {
  const folder = answerAssigneeFolderName(assignee);
  const entry = getAnswerEventsCacheEntry(directoryHandle, monthFolderName) ?? { events: new Map<string, AnswerEvent>(), offsets: {} };
  const assignees = new Map(entry.assignees ?? []);
  if (read.rebuilt) {
    assignees.delete(folder);
  } else {
    const folded = new Set(read.snapshot?.foldedEventIds ?? []);
    assignees.set(folder, {
      snapshot: read.snapshot,
      snapshotStat: read.snapshotStat,
      delta: new Map(read.deltaEvents.filter((event) => !folded.has(event.eventId)).map((event) => [event.eventId, event])),
      offsets: { ...read.liveOffsets },
      listedSegmentNames: read.liveSegmentNames,
      seeded: read.result.seeded,
    });
  }
  setAnswerEventsCacheEntry(directoryHandle, monthFolderName, { ...entry, assignees });
}

/** This tab's own v2 append, reflected without a read (offsets untouched — the next read re-reads and dedups). */
function reflectLocalAppendInAssigneeCache(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string,
  appended: readonly AnswerEvent[]
): void {
  const state = getAssigneeCacheState(directoryHandle, monthFolderName, assignee);
  if (!state) return;
  for (const event of appended) {
    state.delta.set(event.eventId, event);
    if (event.eventType === "migration-seed") state.seeded = true;
  }
}

/** `readAssigneeState` through the in-tab cache, storing the result. */
async function readAssigneeStateCached(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string,
  extra: { strict?: boolean; tolerateConfirmedDead?: boolean } = {}
): Promise<AssigneeReadResult> {
  const read = await readAssigneeState(directoryHandle, monthFolderName, assignee, {
    ...v2ReadOptions(directoryHandle, monthFolderName, assignee, extra),
    ...cachedAssigneeReadOptions(directoryHandle, monthFolderName, assignee),
  });
  storeAssigneeRead(directoryHandle, monthFolderName, assignee, read);
  return read;
}

/**
 * Read the WHOLE `answers.events/` directory — incrementally when this tab
 * has already read it at least once this session (see the cache above), fully
 * from byte 0 the first time, exactly as before this cache existed. Any
 * read/parse failure is tagged `XQ-ANS-004` and rethrown — never swallowed
 * into an empty event list (P0-1's contract applied to the event log itself,
 * matching distribution's own `loadDistributionLog`) — and, critically, is
 * thrown BEFORE the cache is updated, so a failed read never poisons it with
 * partial state; the entry (if any) is left exactly as it was before this
 * call, still safe to resume from on the next successful read.
 */
/** `_archive-v1/` of a `v1-migrating` month, read like the flat folder (absent folder = nothing). */
async function readArchiveV1Delta(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  known: Record<string, number>,
  options?: { strict?: boolean; tolerateConfirmedDead?: boolean }
): Promise<{ events: AnswerEvent[]; offsets: Record<string, number>; unopenedNames: string[] } | null> {
  let eventsDir: DirectoryHandleLike;
  try {
    eventsDir = await getAnswerEventsDir(directoryHandle, monthFolderName, false);
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
  return readAnswerEventDelta(eventsDir, known, { ...ANSWER_EVENT_LOG, eventsDirName: ANSWER_EVENTS_FOLDERS.archiveV1 }, options);
}

/**
 * v1 and v1-migrating months only. A v2 month reads per assignee (Task 4/10).
 *
 * Exported for `history/actionHistoryReaders.ts`, which folds exactly this
 * input to derive the pre-change trail the deleted answers-history writer used
 * to copy into its own files. Sharing the reader keeps the two from drifting.
 */
export async function readAllAnswerEventsForMonth(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  options?: { strict?: boolean; tolerateConfirmedDead?: boolean }
): Promise<AnswerEvent[]> {
  return (await readMonthAnswerEvents(directoryHandle, monthFolderName, options)).events;
}

/** A v1 month's events plus the listed segments this read could not open. */
type MonthAnswerEventsRead = { events: AnswerEvent[]; unopenedNames: string[] };

async function readMonthAnswerEvents(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  options?: { strict?: boolean; tolerateConfirmedDead?: boolean }
): Promise<MonthAnswerEventsRead> {
  // A READ never creates the month folder. It used to (`create: true`), so any
  // view still showing a month whose folders an admin had just deleted quietly
  // recreated an empty `2-samples/{month}/1-main/` on its next refresh. A
  // month with no sample folder has no answer events.
  let mainDir: DirectoryHandleLike;
  try {
    mainDir = await getSampleMainDir(directoryHandle, monthFolderName, false);
  } catch (error) {
    if (isNotFoundError(error)) return { events: [], unopenedNames: [] };
    throw error;
  }
  try {
    const cached = getAnswerEventsCacheEntry(directoryHandle, monthFolderName);
    // `options.strict` forwards to `readEventSegmentDelta` (appendOnlyEventLog.ts),
    // which throws EventSegmentUnreadableError — caught here like any other
    // read failure — BEFORE returning a delta, so a skipped/unreadable segment
    // can never reach the cache write below as if it had been read cleanly.
    const epoch = getSealedAnswerSegmentsEpoch();
    const namesGen = getSealedNamesGeneration();
    const nowMs = Date.now();
    const sealedFresh =
      cached?.sealedConfirmed !== undefined &&
      cached.sealedEpoch === epoch &&
      nowMs - (cached.sealedAtMs ?? 0) < SEALED_REVALIDATE_MS;
    // Cached offsets of `_archive-v1/` segments carry the `v1OffsetKey` prefix.
    const flatKnown: Record<string, number> = {};
    const archiveKnown: Record<string, number> = {};
    for (const [key, value] of Object.entries(cached?.offsets ?? {})) {
      if (isV1OffsetKey(key)) archiveKnown[key.slice(ANSWER_EVENTS_FOLDERS.archiveV1.length + 1)] = value;
      else flatKnown[key] = value;
    }
    const delta = await timeAnswerStep("load.openSegments", () => readAnswerEventDelta(mainDir, flatKnown, undefined, {
      ...options,
      // Names the probe saw move since they were confirmed are dropped from the
      // set (and so re-opened by this read); every other confirmation survives.
      sealedConfirmed: sealedFresh ? stillSealedNames(cached.sealedConfirmed!, cached.sealedNamesGen ?? 0) : undefined,
    }), { cachedEvents: cached?.events.size ?? 0 });
    // A migration that crashed after moving segments into `_archive-v1/` leaves
    // the month v1 (`v1-migrating`): those segments' answers must stay visible
    // (Review Focus 4) until an admin re-runs the migration.
    const archived = (await getAnswerEventsLayout(directoryHandle, monthFolderName)) === "v1-migrating"
      ? await readArchiveV1Delta(directoryHandle, monthFolderName, archiveKnown, options)
      : null;
    const events = cached ? new Map(cached.events) : new Map<string, AnswerEvent>();
    for (const event of delta.events) events.set(event.eventId, event);
    for (const event of archived?.events ?? []) events.set(event.eventId, event);
    const offsets: Record<string, number> = { ...delta.offsets };
    for (const [name, value] of Object.entries(archived?.offsets ?? {})) offsets[v1OffsetKey(name)] = value;
    setAnswerEventsCacheEntry(directoryHandle, monthFolderName, {
      events,
      offsets,
      sealedConfirmed: delta.sealedConfirmedNames,
      sealedEpoch: epoch,
      sealedNamesGen: namesGen,
      // A revalidating read (everything re-opened) restarts the interval; a read
      // that reused the confirmations keeps the ORIGINAL timestamp, so the
      // window is fixed rather than sliding forever under frequent reads.
      sealedAtMs: sealedFresh ? cached.sealedAtMs : nowMs,
      listedSegmentNames: delta.segmentNames,
    });
    return { events: [...events.values()], unopenedNames: [...delta.unopenedNames, ...(archived?.unopenedNames ?? [])] };
  } catch (error) {
    throw tagAndLog(error, "answers:read-segments", "XQ-ANS-004");
  }
}

/** Every event this employee is the file-owner of — see `answeredBy` below. */
/** Exported alongside `readAllAnswerEventsForMonth` — see its note. */
export function eventsForEmployee(events: readonly AnswerEvent[], username: string): AnswerEvent[] {
  return events.filter((event) => sameAnswerUser(event.answeredBy ?? "", username));
}

/** (month, user) chains already reported as repaired this session — one log line each, not one per read. */
const seedlessChainsReported = new Set<string>();

function noteSeedlessChainRepaired(username: string, monthFolderName: string): void {
  const key = `${monthFolderName}|${username}`;
  if (seedlessChainsReported.has(key)) return;
  seedlessChainsReported.add(key);
  logError(
    "answers:fold:seedless-chain-repaired",
    new Error(
      `${monthFolderName}/${username}: answer events have no migration-seed but the legacy snapshot is empty — folded from an empty baseline`
    )
  );
}

/**
 * Fold `AnswerFoldError` (§8/§10's "events with no migration-seed" and "seed
 * hash mismatch" failures) into a coded, logged error before it propagates —
 * `XQ-ANS-005` / `XQ-ANS-006` respectively, matched on the exact message shape
 * `answerEventStore.ts`'s `foldAnswerEvents` throws today.
 */
export function foldEmployeeEvents(
  events: readonly AnswerEvent[],
  options: Parameters<typeof foldAnswerEvents>[1]
): ReturnType<typeof foldAnswerEvents> {
  try {
    return foldAnswerEvents(events, options);
  } catch (error) {
    if (
      error instanceof AnswerFoldError &&
      error.reason === "missing-migration-seed" &&
      options?.legacySeed?.contentHash === ""
    ) {
      // The employee's frozen legacy snapshot is empty, so the missing marker
      // could only ever have seeded nothing: the baseline is provably empty and
      // there is nothing to guess. (A non-empty snapshot stays a hard refusal.)
      noteSeedlessChainRepaired(options.username ?? "", options.monthFolderName ?? "");
      return foldAnswerEvents(events, { ...options, requireMigrationSeed: false });
    }
    if (error instanceof AnswerFoldError) {
      // Discriminated on `error.reason` (a real field on `AnswerFoldError`,
      // set at each of its two throw sites) rather than matching on message
      // text — the message is free-form prose meant for a log/error, not a
      // classification contract.
      const code: ErrorCode = error.reason === "missing-migration-seed" ? "XQ-ANS-005" : "XQ-ANS-006";
      throw tagAndLog(error, "answers:fold", code);
    }
    throw error;
  }
}

/* ───────────────────────── legacy `.answers.json` (frozen) ──────────────── */

/**
 * Read the legacy `{username}.answers.json` — current location, then the
 * pre-numbered-root legacy folder, matching the two-location probe this file
 * always used. **Throws** on an unreadable or corrupt file (P0-1): this is the
 * migration-seed source, so an unreadable legacy file must never be silently
 * treated as "no legacy file" — that would seed from nothing and quietly
 * discard whatever answers were there before Stage 2.
 *
 * Read on EVERY fold that needs a legacy-derived baseline, not just once at
 * migration time — Stage 2 keeps no persisted checkpoint (see this file's
 * module doc), so every cold fold re-supplies the seed content fresh. The file
 * is frozen (this module never writes it again after `resolveSeed`'s one-time
 * freeze), so a healthy read always answers the same content; an unhealthy one
 * still throws, which is exactly what `readContract.test.ts`'s P0-1 corruption
 * case exercises.
 */
async function loadLegacyAnswersFile(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string
): Promise<EmployeeAnswerFile | null> {
  const fileName = answerFileName(username);
  const read = await readOptionalJson<EmployeeAnswerFile>(
    `answers:legacy:${monthFolderName}/${username}`,
    [
      { directory: () => getAnswersDir(directoryHandle, monthFolderName), fileName },
      { directory: () => getLegacyAnswersDir(directoryHandle, monthFolderName), fileName },
    ],
    { fallThroughOnMissingFile: false }
  );
  return read.kind === "found" ? read.value : null;
}

function hashLegacyAnswerItems(items: readonly ItemAnswer[]): string {
  const hasher = createSimpleHasher();
  hasher.update(JSON.stringify(items));
  return hasher.digest();
}

/**
 * §8's `legacyContentHash`: "" for BOTH a genuinely absent legacy file AND one
 * that is present but empty. Treating the two identically is what keeps a
 * retried migration-seed attempt consistent — see `resolveSeed`'s freeze step,
 * which can leave an empty shell on disk from an earlier failed attempt; the
 * retry must compute the SAME hash the first attempt did, not a different one
 * because a file that did not exist before now does.
 */
function legacyContentHashOf(legacy: EmployeeAnswerFile | null): string {
  return legacy && legacy.items.length > 0 ? hashLegacyAnswerItems(legacy.items) : "";
}

/** The frozen legacy seed (hash + items) for one employee — P0-1: throws on an unreadable file. */
export async function loadLegacyAnswerSeed(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string
): Promise<AnswerLegacySeed> {
  const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
  return { contentHash: legacyContentHashOf(legacy), items: legacy?.items ?? [] };
}

/** `readAssigneeState` options every answerStorage v2 caller shares. */
function v2ReadOptions(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  extra: { strict?: boolean; tolerateConfirmedDead?: boolean } = {}
): AssigneeReadOptions {
  return {
    foldFn: foldEmployeeEvents,
    loadLegacySeed: () => loadLegacyAnswerSeed(directoryHandle, monthFolderName, username),
    ...extra,
  };
}

/** v1's compatibility overlay (see loadEmployeeItemState), from the snapshot's frozen legacy items. */
function withLegacyOnlyItems(folded: readonly ItemAnswer[], legacyItems: readonly ItemAnswer[]): ItemAnswer[] {
  const foldedIds = new Set(folded.map((item) => item.xrayImageId));
  const legacyOnly = legacyItems.filter((item) => !foldedIds.has(item.xrayImageId));
  return legacyOnly.length > 0 ? [...folded, ...legacyOnly] : [...folded];
}

async function loadEmployeeItemStateV2(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  extra: { strict?: boolean; tolerateConfirmedDead?: boolean } = {}
): Promise<EmployeeItemState> {
  const read = await readAssigneeStateCached(directoryHandle, monthFolderName, username, extra);
  // Spec §7: the employee's own browser compacts its own folder, after a successful load.
  // Fire-and-forget: the scheduler gates (owner, rate, closed month) and never rejects.
  void maybeScheduleCompaction(directoryHandle, monthFolderName, username, read, {
    loadLegacySeed: () => loadLegacyAnswerSeed(directoryHandle, monthFolderName, username),
    foldFn: foldEmployeeEvents,
  });
  const items = read.snapshot || read.deltaEvents.length > 0
    ? withLegacyOnlyItems(read.result.file.items, read.legacySeed.items)
    : read.result.file.items;
  return { items, seeded: read.result.seeded, unreadableSegments: read.unopenedNames };
}

/* ───────────────────────── item-state read (segments + legacy) ──────────── */

/**
 * `unreadableSegments`: listed segments this read could not open. In v2 they
 * are the employee's own; in v1 the flat folder mixes everyone's segments, so
 * any unopened one may hold this employee's answers and is reported for all.
 */
type EmployeeItemState = { items: ItemAnswer[]; seeded: boolean; unreadableSegments: string[] };

/**
 * One employee's item state: fold their own slice of `answers.events/` (with
 * the frozen legacy file supplying the migration-seed baseline) when they have
 * any segments at all; otherwise pass the legacy file's items straight
 * through unfolded — the ordinary pre-migration read, byte-identical to what
 * this file always returned before Stage 2.
 *
 * `allEvents`, when supplied, is the whole month's already-read event list
 * (the fan-out reads it once and reuses it for every employee instead of
 * re-reading the same flat directory per employee).
 */
async function loadEmployeeItemState(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  monthRead?: MonthAnswerEventsRead
): Promise<EmployeeItemState> {
  if (!monthRead && (await getAnswerEventsLayout(directoryHandle, monthFolderName)) === "v2") {
    return loadEmployeeItemStateV2(directoryHandle, monthFolderName, username);
  }
  const { events, unopenedNames } = monthRead ?? (await readMonthAnswerEvents(directoryHandle, monthFolderName));
  const ownEvents = eventsForEmployee(events, username);
  if (ownEvents.length === 0) {
    const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
    return { items: legacy?.items ?? [], seeded: false, unreadableSegments: unopenedNames };
  }
  const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
  const legacySeed: AnswerLegacySeed = {
    contentHash: legacyContentHashOf(legacy),
    items: legacy?.items ?? [],
  };
  const result = await timeAnswerStep(
    "load.fold",
    async () => foldEmployeeEvents(ownEvents, { legacySeed, username, monthFolderName }),
    { events: ownEvents.length },
  );
  // Compatibility overlay for `saveEmployeeAnswers` (§11: explicitly stays on
  // the legacy whole-array-replace path, test/seed-only). That path can write
  // an item straight into `.answers.json` for an employee who ALSO has
  // segments (mixed test/seed usage), after the migration-seed's own
  // `legacyContentHash` has already frozen at an earlier value — the fold
  // correctly ignores such a rewrite for hash-verification purposes (§8), so
  // an item that exists ONLY there and never went through an event is added
  // here rather than silently dropped. An item the fold DOES know about always
  // wins over this overlay; this never overrides folded/event-sourced state.
  const foldedIds = new Set(result.file.items.map((item) => item.xrayImageId));
  const legacyOnly = (legacy?.items ?? []).filter((item) => !foldedIds.has(item.xrayImageId));
  const items = legacyOnly.length > 0 ? [...result.file.items, ...legacyOnly] : result.file.items;
  return { items, seeded: result.seeded, unreadableSegments: unopenedNames };
}

/** Present only when non-empty, so a fully readable file keeps its exact old shape. */
function unreadableField(state: EmployeeItemState): Pick<EmployeeAnswerFile, "unreadableSegments"> {
  return state.unreadableSegments.length > 0 ? { unreadableSegments: [...state.unreadableSegments] } : {};
}

/* ─────────────────────── request queues (§7 — own file, unchanged mechanics) ─ */

type EmployeeRequestsFile = {
  username: string;
  monthFolderName: string;
  revision?: number;
  _writeToken?: string;
  referralRequests?: ReferralRequest[];
  replacementRequests?: ReplacementRequest[];
  reopenRequests?: ReopenRequest[];
  lastUpdatedAt?: string;
};

function emptyRequestsFile(username: string, monthFolderName: string): EmployeeRequestsFile {
  return { username, monthFolderName, revision: 0 };
}

/**
 * `{username}.requests.json` if it exists; otherwise fall back to whatever
 * referral/replacement/reopen arrays are embedded in the legacy
 * `{username}.answers.json` (pre-Stage-2 data that predates the split) so that
 * data stays visible until the first write moves it into its own file. The
 * legacy file is never rewritten by this fallback — only read.
 */
async function loadEmployeeRequestsFile(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string
): Promise<EmployeeRequestsFile> {
  const fileName = requestsFileName(username);
  const read = await readOptionalJson<EmployeeRequestsFile>(
    `answers:requests:${monthFolderName}/${username}`,
    [{ directory: () => getAnswersDir(directoryHandle, monthFolderName), fileName }],
    { fallThroughOnMissingFile: false }
  );
  if (read.kind === "found") return read.value;
  const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
  if (!legacy) return emptyRequestsFile(username, monthFolderName);
  return {
    username,
    monthFolderName,
    revision: 0,
    referralRequests: legacy.referralRequests,
    replacementRequests: legacy.replacementRequests,
    reopenRequests: legacy.reopenRequests,
  };
}

type RequestsFileUpdate = EmployeeRequestsFile | { refuse: string };

function isRefusal<T extends { refuse: string }>(update: unknown): update is T {
  return typeof update === "object" && update !== null && "refuse" in update;
}

/**
 * Whole-file read-modify-write on `{username}.requests.json` — the exact
 * mechanics `updateEmployeeAnswerFile` always used, scoped down to the three
 * request queues now that item answers no longer share this file (§7). Low
 * volume, already correct, deliberately not touched beyond the narrower shape.
 */
async function updateEmployeeRequestsFile(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  updater: (file: EmployeeRequestsFile) => RequestsFileUpdate,
  telemetryAction: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureMonthWritable(directoryHandle, monthFolderName);
  const fileName = requestsFileName(username);
  // Q1 (D1 stage 1): a refused swap-to-target replace of THIS file fails fast.
  // safeWriteJson's writeText has already retried the commit on a short
  // ladder. A held file usually comes in bursts, so ONE more ladder is allowed
  // (absorbs a ~1 s burst); after that the target is the same on every casLoop
  // attempt and further attempts only burn the 30 s budget (~490 operations)
  // before ending in the same XQ-IO-036. A retry from the UI is idempotent by
  // requestId, so nothing is lost or duplicated. Read failures
  // (NotReadableError) and lock contention (NoModificationAllowedError) are
  // NOT counted here and keep the full casLoop ladder.
  let refusedCommits = 0;
  return casLoop<{ ok: true } | { ok: false; error: string }>(
    async (writeToken) => {
      const dir = await getAnswersDir(directoryHandle, monthFolderName);
      const existing = await loadEmployeeRequestsFile(directoryHandle, monthFolderName, username);
      const update = updater(existing);
      if (isRefusal(update)) {
        return { done: true, result: { ok: false as const, error: update.refuse } };
      }
      const nextRevision = (existing.revision ?? 0) + 1;
      const updated: EmployeeRequestsFile = {
        ...update,
        username,
        monthFolderName,
        revision: nextRevision,
        _writeToken: writeToken,
        lastUpdatedAt: new Date().toISOString(),
      };
      try {
        await safeWriteJson(dir, fileName, updated);
      } catch (error) {
        if (isRefusedCommit(error)) refusedCommits += 1;
        throw error;
      }
      const verify = await loadEmployeeRequestsFile(directoryHandle, monthFolderName, username);
      if (verify.revision === nextRevision && verify._writeToken === writeToken) {
        bumpWorkspaceEpoch(directoryHandle, monthFolderName);
        return {
          done: true,
          result: { ok: true as const },
          verify: async () => {
            const recheck = await loadEmployeeRequestsFile(directoryHandle, monthFolderName, username);
            return recheck.revision === nextRevision && recheck._writeToken === writeToken;
          },
        };
      }
      return { done: false };
    },
    {
      context: `answers:requestsFile:${fileName}`,
      abortOn: (cause) => isRefusedCommit(cause) && refusedCommits >= REQUESTS_REFUSED_COMMIT_LIMIT,
      maxRetries: ANSWER_SAVE_MAX_RETRIES,
      baseDelayMs: ANSWER_SAVE_BASE_DELAY_MS,
      // One budget for this whole user action. Without it the 14 attempts above
      // multiply against safeWriteJson's two ~11 s verify-readback ladders —
      // ~308 s, the "answer save takes 4 minutes" report. See
      // operationDeadline.ts; the first attempt always runs regardless.
      deadline: createDeadline(INTERACTIVE_WRITE_DEADLINE_MS, "answers:interactive-write"),
      conflictError: "تعارض في الكتابة: لم يتمكن النظام من حفظ طلبات الموظف بعد عدة محاولات.",
      onExhausted: (cause, code) => {
        // Name the step and the target so the log says WHICH file the share
        // refused to replace (or only failed to read back), not just "requests".
        const step = writeStepOf(cause);
        logError(
          `answerStorage:${telemetryAction}${step ? ` step=${step}` : ""} file=${fileName}`,
          cause instanceof Error ? cause : new Error(String(cause)),
          { action: telemetryAction, errorCode: code }
        );
      },
    }
  );
}

/** A refused swap-to-target replace of the live file after writeText's own ladder. */
function isRefusedCommit(error: unknown): boolean {
  return writeStepOf(error) === "commit" && isSnapshotStaleError(error);
}

/** Refused-commit attempts (each already a full writeText ladder) tolerated on the SAME target. */
const REQUESTS_REFUSED_COMMIT_LIMIT = 2;

/* ───────────────────────────── loadEmployeeAnswers (§7) ─────────────────── */

/**
 * The employee's answer file: a merge of exactly two sources (§7) — item state
 * (segments-and-fold, or the legacy file directly pre-migration; §8) and
 * `{username}.requests.json` (or its legacy fallback) — returning the
 * identical `EmployeeAnswerFile` shape every existing caller expects.
 *
 * Never defaults to empty on an unreadable source (P0-1): a throw from either
 * half propagates to the caller.
 */
export async function loadEmployeeAnswers(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string
): Promise<EmployeeAnswerFile> {
  const [itemState, requests] = await Promise.all([
    loadEmployeeItemState(directoryHandle, monthFolderName, username),
    loadEmployeeRequestsFile(directoryHandle, monthFolderName, username),
  ]);
  return {
    username,
    monthFolderName,
    revision: requests.revision ?? 0,
    items: itemState.items,
    ...unreadableField(itemState),
    referralRequests: requests.referralRequests,
    replacementRequests: requests.replacementRequests,
    reopenRequests: requests.reopenRequests,
    lastUpdatedAt: requests.lastUpdatedAt,
  };
}

/* ───────────────────────────── the event-append write path ──────────────── */

/**
 * The writer chain for one (month, actor) on this browser — STABLE across page
 * loads (A1, see answerSegmentChain.ts). `deviceId` is the persisted per-browser
 * id distribution also uses; `consumerNamespace: "ans"` keeps the two
 * consumers' module-level memos apart (appendOnlyEventLog's `segmentMemoKey`).
 * `actor` is whoever writes the event: the employee, or the supervisor
 * answering on their behalf.
 */
function answerWriterIdentity(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  actor: string,
  assigneeFolder?: string
): { writer: SegmentWriterIdentity; config: AppendOnlyEventLogConfig } {
  const chain = stableAnswerChain(monthFolderName, actor);
  const scope = `${workspaceScopeId(directoryHandle)}|${monthFolderName}`;
  return {
    writer: {
      deviceId: getDistributionDeviceId(),
      sessionId: chain.chainId,
      // v2: the SAME chain base appears in every assignee folder this actor
      // writes into (on-behalf). The module-level seq/written memos are keyed on
      // scopeId, so without the folder in it the second folder would resume at
      // the first folder's seq and take the ~11 s patient ladder (Review Focus 3).
      scopeId: assigneeFolder ? `${scope}|${assigneeFolder}` : scope,
      stable: true,
    },
    config: assigneeFolder ? { ...chain.config, eventsDirName: assigneeFolder } : chain.config,
  };
}

/**
 * Resolve whether `username` needs a `migration-seed` event prepended to this
 * write's batch (§8), and the legacy-derived seed to fold with either way
 * (Stage 2 cold-folds every read/write — see the module doc).
 *
 * FREEZING THE LEGACY SOURCE. When no legacy `.answers.json` exists at all,
 * one is written here — ONCE, holding an empty shell — before the
 * `migration-seed` event is built. This is not a second copy of item state
 * (segments own that from here on) and it is never written again after this.
 * It exists so the migration-seed's `legacyContentHash` always names a real,
 * durably-readable artifact on disk: an employee who never had a legacy file
 * still gets the SAME "unreadable source never silently becomes empty"
 * guarantee (P0-1) as one who did, on every subsequent fold, not just at this
 * instant. `legacyContentHashOf` treats "absent" and "present-but-empty"
 * identically, so a retried attempt that finds this shell already frozen (an
 * earlier attempt wrote it, then failed later in the same call) computes the
 * SAME hash the first attempt did — the stable-`eventId` retry contract (§3)
 * would otherwise see the same id carry two different `legacyContentHash`
 * values across attempts.
 */
async function resolveSeed(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  alreadySeeded: boolean,
  eventId: string,
  eventAt: string
): Promise<{ seedEvent: AnswerEvent | null; legacySeed: AnswerLegacySeed }> {
  if (alreadySeeded) {
    // Frozen once seeded (see `legacySeedMemoByRoot`): after one successful read
    // this session, every later save reuses it instead of re-reading the share.
    const memo = getLegacySeedMemo(directoryHandle, monthFolderName, username);
    if (memo) return { seedEvent: null, legacySeed: memo };
  }
  const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
  const legacySeed: AnswerLegacySeed = {
    contentHash: legacyContentHashOf(legacy),
    items: legacy?.items ?? [],
  };
  if (alreadySeeded) {
    // Only a read that FOUND the file may be memoized. An absent answer (`legacy === null`)
    // from an already-seeded employee is a transient share hiccup, not the truth: memoizing
    // its empty seed would make every later fold fail its hash check for the whole session.
    if (legacy !== null) setLegacySeedMemo(directoryHandle, monthFolderName, username, legacySeed);
    return { seedEvent: null, legacySeed };
  }

  if (!legacy) {
    const answersDir = await getAnswersDir(directoryHandle, monthFolderName);
    await safeWriteJson(answersDir, answerFileName(username), emptyAnswerFile(username, monthFolderName));
  }

  const seedEvent: AnswerEvent = {
    eventId: `${eventId}-seed`,
    eventType: "migration-seed",
    eventAt,
    eventBy: username,
    authority: "self",
    answeredBy: username,
    legacyContentHash: legacySeed.contentHash,
  };
  return { seedEvent, legacySeed };
}

/** What one of the four write functions wants to happen, given the CURRENT (freshly-folded) item. */
type AnswerEventDraft = Omit<AnswerEvent, "eventId" | "eventAt" | "answeredBy">;

/** `events` is a batch for one employee in ONE append (bulk reopen): never
 *  queued for replay, since only a single full save can be (`pendingEligible`). */
type AnswerWriteDecision =
  | { event: AnswerEventDraft }
  | { events: AnswerEventDraft[] }
  | { skip: true };

/**
 * A save whose retry ladders slept at least this long in total writes one
 * error-log entry (`logLadderDwell`). Below it a save is healthy as far as the
 * ladders go, and logging every save would only add noise.
 */
export const LADDER_DWELL_LOG_THRESHOLD_MS = 1000;

/**
 * Telemetry only (A7): say WHICH retry ladder a slow save waited on. The sleeps
 * are accumulated per step on the action's deadline (`recordLadderDwell`); this
 * turns them into one error-log entry — `outcome`, the total, each step
 * (`append.reread`, `append.write`, `append.blocked-replace`, `append.verify`,
 * `decision-read`) and the wall time of the append — for a save that slept at
 * least the threshold, or any FAILED save that slept at all. No behaviour depends on it.
 */
function logLadderDwell(
  deadline: OperationDeadline,
  telemetryAction: string,
  outcome: "ok" | "failed",
  startedAtMs: number
): void {
  const total = totalLadderDwellMs(deadline);
  if (total < LADDER_DWELL_LOG_THRESHOLD_MS && !(outcome === "failed" && total > 0)) return;
  const steps = Object.entries(deadline.dwellMs ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([step, ms]) => `${step}=${Math.round(ms)}`)
    .join(" ");
  logError(
    `answerStorage:${telemetryAction}:ladder-dwell`,
    new Error(`ladder dwell outcome=${outcome} total=${Math.round(total)} ${steps} elapsed=${Date.now() - startedAtMs}ms`),
    { action: telemetryAction }
  );
}

/**
 * Re-run the READ side of an answer write (month read, seed resolution, fold,
 * `build`) when it throws — a transient share fault such as a stale-snapshot
 * `InvalidStateError` on the read-back, which the ladder inside the read does
 * not always outlast. Nothing is written by this step (`resolveSeed`'s one-time
 * empty legacy shell is idempotent and already tolerates a re-run), so a retry
 * cannot duplicate an event. Same ladder and deadline gating casLoop used
 * for the whole save; a lost folder grant is terminal and is not retried. The
 * cache-backed read makes each extra attempt a delta read, not a month re-fold.
 */
async function retryDecisionRead<T>(deadline: OperationDeadline, step: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < ANSWER_SAVE_MAX_RETRIES; attempt += 1) {
    if (attempt > 0 && isDeadlineExpired(deadline)) break;
    try {
      return await step();
    } catch (error) {
      if (isPermissionLostError(error)) throw error;
      lastError = error;
    }
    if (attempt < ANSWER_SAVE_MAX_RETRIES - 1) {
      const delay = nextRetryDelayMs(withJitter(ANSWER_SAVE_BASE_DELAY_MS * (attempt + 1)), deadline);
      if (delay === null) break;
      recordLadderDwell(deadline, "decision-read", delay);
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

/**
 * The decision step of a plain self-save WITHOUT reading the month (A5).
 *
 * Why it is safe: for `upsertItemAnswer` the decision (`build`) never depends on
 * `previous` -- it always appends the same `item-saved`; `previous` only feeds
 * the IndexedDB mirror candidate's history fields. "Seeded" is monotonic (a
 * `migration-seed` event is never removed), so once this tab has observed the
 * employee seeded there is no seeding to do. The append itself re-reads its OWN
 * target segment under the chain lock before rewriting it (E1 guards, unreadable
 * segments never overwritten) and never depended on the month read, and the
 * fold orders whatever lands by `(eventAt, authority, eventId)`, so the events
 * appended -- and the folded state -- are identical to the full-read path.
 *
 * Only taken when this tab's events cache holds a `migration-seed` event of the
 * employee (the queue view's own load usually warmed it). The frozen legacy seed
 * comes from the session memo (set by `resolveSeed`, or here) or, if absent, is
 * read ONCE now (4 ops) and memoized only when the file was FOUND. A manual
 * refresh or a restore drops the cache and the memo (`clearAnswerEventsCache`),
 * so the next save reads in full. Returns null (never throws) whenever the cache
 * has no seed, the legacy read is absent/failed, or the cached fold cannot be
 * built -- the caller then runs the unchanged full path, which reports any real
 * problem itself. `previous` is folded from the cache, so it can lag a colleague's
 * very latest event; that only affects the local mirror's history fields (the
 * backfill overwrites a mirror record only with a strictly NEWER disk item).
 */
async function decideFromSeededCache(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageId: string,
  build: WriteBuild
): Promise<{ previous: ItemAnswer | undefined; decision: AnswerWriteDecision } | null> {
  const entry = getAnswerEventsCacheEntry(directoryHandle, monthFolderName);
  if (!entry) return null;
  const ownEvents = eventsForEmployee([...entry.events.values()], username);
  if (!ownEvents.some((event) => event.eventType === "migration-seed")) return null;
  try {
    let legacySeed = getLegacySeedMemo(directoryHandle, monthFolderName, username);
    if (!legacySeed) {
      // The cache already proves the employee is seeded (typically warmed by the queue
      // view's own load), so the month need not be re-read; only the frozen legacy seed
      // is missing. Read it once (4 ops), memoizing only a FOUND file (never absent/failed).
      const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
      if (legacy === null) return null;
      legacySeed = { contentHash: legacyContentHashOf(legacy), items: legacy.items };
      setLegacySeedMemo(directoryHandle, monthFolderName, username, legacySeed);
    }
    const folded = foldEmployeeEvents(ownEvents, { legacySeed, username, monthFolderName });
    const previous = folded.file.items.find((item) => item.xrayImageId === xrayImageId);
    return { previous, decision: build({ previous, items: folded.file.items }) };
  } catch {
    return null;
  }
}

/** Everything the append needs, whichever layout decided it. */
type DecidedWrite = {
  parentDir: DirectoryHandleLike;
  appendConfig: AppendOnlyEventLogConfig;
  writer: SegmentWriterIdentity;
  listedNames: readonly string[] | undefined;
  seedEvent: AnswerEvent | null;
  blind: boolean;
  previous: ItemAnswer | undefined;
  decision: AnswerWriteDecision;
};

type WriteBuild = (ctx: { previous: ItemAnswer | undefined; items: readonly ItemAnswer[] }) => AnswerWriteDecision;

/**
 * Thrown inside a write attempt when the month is mid-migration (`v1-migrating`):
 * the flat folder is being moved, so nothing may be appended until the admin's
 * migration commits (spec §6). Caught by `performAnswerWrite`, which defers the
 * save to the local pending queue / outbox.
 */
/**
 * A full answer save whose segment `close()` resolved but could not be read
 * back ("unverified"). The bytes are probably on the share, but this machine
 * cannot prove another one will see them, so the save stays queued: a later
 * attempt with the same event identity confirms it (the fold dedupes by id).
 */
class AnswerAppendUnverifiedError extends Error {
  constructor() {
    super("answer segment written but could not be read back");
    this.name = "AnswerAppendUnverifiedError";
  }
}

class AnswersMigrationInProgressError extends Error {
  constructor() {
    super("answers layout migration in progress");
    this.name = "AnswersMigrationInProgressError";
  }
}

/**
 * Fresh layout re-probe immediately before a v1 FLAT append. Throws
 * AnswersMigrationInProgressError when the month is no longer plain v1 (a
 * migration took the lock, or already committed v2), so the caller defers the
 * save through the same path a save that found the lock takes.
 */
async function assertStillV1BeforeFlatAppend(directoryHandle: DirectoryHandleLike, monthFolderName: string): Promise<void> {
  // `absent` only happens for a month pinned to v1 with no answers.events/ yet
  // (the flat append creates it); no migration can be running there.
  const layout = await getAnswerEventsLayout(directoryHandle, monthFolderName);
  if (layout !== "v1" && layout !== "absent") throw new AnswersMigrationInProgressError();
}

/**
 * v2: after a SUCCESSFUL append into the assignee's folder, move the sync
 * probe's change marker (v2/answerFolderHeads.ts). Best-effort: it never throws,
 * so a failed touch never fails a save that is already durable.
 */
async function touchV2FolderHead(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  eventsDir: DirectoryHandleLike,
  assignee: string,
  actor: string
): Promise<void> {
  let folder: string;
  try {
    folder = answerAssigneeFolderName(assignee);
  } catch {
    return;
  }
  await touchAnswerFolderHead(eventsDir, folder, actor, `${workspaceScopeId(directoryHandle)}|${monthFolderName}`);
}

/** v2: every append — self-save or on-behalf — lands in the ASSIGNEE's folder. */
async function assigneeAppendTarget(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string,
  actor: string
): Promise<Pick<DecidedWrite, "parentDir" | "appendConfig" | "writer">> {
  const parentDir = await getAnswerEventsDir(directoryHandle, monthFolderName, true);
  const { writer, config } = answerWriterIdentity(directoryHandle, monthFolderName, actor, answerAssigneeFolderName(assignee));
  return { parentDir, appendConfig: config, writer };
}

async function decideV1Write(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageId: string,
  eventId: string,
  eventAt: string,
  build: WriteBuild,
  blindAppendWhenSeeded: boolean
): Promise<DecidedWrite> {
  // Resolving the month folder is a share round trip like any other read
  // here; a transient fault on it is retried with the rest of this step.
  const parentDir = await getSampleMainDir(directoryHandle, monthFolderName, true);
  const { writer, config } = answerWriterIdentity(directoryHandle, monthFolderName, username);
  if (blindAppendWhenSeeded) {
    // A plain self-save by an employee this tab already knows is seeded:
    // skip the pre-append month read (one getFile per unsealed segment of
    // the whole month) -- see `decideFromSeededCache`. Null means "not
    // provably safe": fall through to the full read, exactly as before.
    const cachedDecision = await decideFromSeededCache(directoryHandle, monthFolderName, username, xrayImageId, build);
    if (cachedDecision) {
      return { parentDir, appendConfig: config, writer, listedNames: listedAnswerSegmentNames(directoryHandle, monthFolderName), seedEvent: null, blind: true, ...cachedDecision };
    }
  }
  const allEvents = await readAllAnswerEventsForMonth(directoryHandle, monthFolderName);
  const ownEvents = eventsForEmployee(allEvents, username);
  const { seedEvent, legacySeed } = await resolveSeed(
    directoryHandle, monthFolderName, username, ownEvents.some((event) => event.eventType === "migration-seed"), eventId, eventAt
  );
  const foldedNow = foldEmployeeEvents(seedEvent ? [...ownEvents, seedEvent] : ownEvents, { legacySeed, username, monthFolderName });
  const previous = foldedNow.file.items.find((item) => item.xrayImageId === xrayImageId);
  return { parentDir, appendConfig: config, writer, listedNames: listedAnswerSegmentNames(directoryHandle, monthFolderName), seedEvent, blind: false, previous, decision: build({ previous, items: foldedNow.file.items }) };
}

/**
 * v2 counterpart of `decideFromSeededCache` (A5): a plain self-save by an
 * assignee this tab's per-assignee cache already holds SEEDED decides from the
 * cached snapshot + delta, skipping the folder read. Same safety argument (the
 * save's event never depends on `previous`, "seeded" is monotonic, the append
 * re-reads its own target segment under the chain lock and probes ahead for a
 * rotated head). Never throws: null whenever the cache has no
 * seeded state, the frozen legacy seed (snapshot, session memo, or one read of
 * a FOUND file) is unavailable, or the cached fold is not resumable — the
 * caller then takes the full read.
 */
async function decideFromAssigneeCache(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string,
  xrayImageId: string,
  build: WriteBuild
): Promise<Pick<DecidedWrite, "previous" | "decision" | "listedNames"> | null> {
  const state = getAssigneeCacheState(directoryHandle, monthFolderName, assignee);
  if (!state?.seeded) return null;
  try {
    let legacySeed = state.snapshot?.legacySeed ?? getLegacySeedMemo(directoryHandle, monthFolderName, assignee);
    if (!legacySeed) {
      // Same as v1: read the frozen legacy seed once, memoizing only a FOUND file.
      const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, assignee);
      if (legacy === null) return null;
      legacySeed = { contentHash: legacyContentHashOf(legacy), items: legacy.items };
      setLegacySeedMemo(directoryHandle, monthFolderName, assignee, legacySeed);
    }
    const folded = foldSnapshotPlusDelta(state.snapshot, [...state.delta.values()], {
      legacySeed, username: assignee, monthFolderName, foldFn: foldEmployeeEvents,
    });
    if (folded.kind === "late") return null;
    const previous = folded.result.file.items.find((item) => item.xrayImageId === xrayImageId);
    return { previous, decision: build({ previous, items: folded.result.file.items }), listedNames: state.listedSegmentNames };
  } catch {
    return null;
  }
}

async function decideV2Write(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assignee: string,
  actor: string,
  xrayImageId: string,
  eventId: string,
  eventAt: string,
  build: WriteBuild,
  blindAppendWhenSeeded: boolean
): Promise<DecidedWrite> {
  const target = await assigneeAppendTarget(directoryHandle, monthFolderName, assignee, actor);
  if (blindAppendWhenSeeded) {
    // A5 parity on v2: see `decideFromAssigneeCache`. Null = not provably safe, read in full.
    const cached = await decideFromAssigneeCache(directoryHandle, monthFolderName, assignee, xrayImageId, build);
    if (cached) return { ...target, seedEvent: null, blind: true, ...cached };
  }
  const state = await readAssigneeStateCached(directoryHandle, monthFolderName, assignee);
  // The snapshot carries the frozen legacy seed: memoize it so resolveSeed does not re-read the file.
  if (state.result.seeded) setLegacySeedMemo(directoryHandle, monthFolderName, assignee, state.legacySeed);
  const { seedEvent } = await resolveSeed(directoryHandle, monthFolderName, assignee, state.result.seeded, eventId, eventAt);
  const previous = state.result.file.items.find((item) => item.xrayImageId === xrayImageId);
  return { ...target, listedNames: state.liveSegmentNames, seedEvent, blind: false, previous, decision: build({ previous, items: state.result.file.items }) };
}

/**
 * Shared append machinery for `upsertItemAnswer`, `reopenItemAnswer` and
 * `setItemQualityNote` — the three writers whose outcome does not depend on
 * winning a race (unlike on-behalf; see `performOnBehalfWrite`). `eventId`/
 * `eventAt` are fixed ONCE per call, before entering the retry loop, and reused
 * for the whole call (§3: a re-driven append after an ambiguous failure — the
 * pending-answer replay — must be a detectable duplicate, not a silent replay
 * with a fresh id). There is no casLoop here (S2): see the note at the append.
 *
 * `build` sees the item's CURRENT state (freshly folded from the real event
 * log, not a caller-supplied snapshot) and may decline to append at all
 * (`{ skip: true }`) — the idempotent-no-op cases (`reopenItemAnswer` on a
 * non-submitted item, `setItemQualityNote` on an item that does not exist yet)
 * stay genuine no-ops: nothing is appended, exactly as the pre-Stage-2
 * whole-file update reported `{ ok: true }` without writing.
 */
async function performAnswerWrite(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageId: string,
  build: WriteBuild,
  telemetryAction: string,
  options: { blindAppendWhenSeeded?: boolean; identity?: OutboxIdentity } = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureMonthWritable(directoryHandle, monthFolderName);
  const eventId = options.identity?.eventId ?? crypto.randomUUID();
  const eventAt = options.identity?.eventAt ?? nextAnswerEventAt();
  // ONE budget for the whole user action, spent by the append's inner ladders
  // (A1) — see operationDeadline.ts.
  const deadline = createDeadline(INTERACTIVE_WRITE_DEADLINE_MS, "answers:interactive-write");
  const startedAtMs = Date.now();
  // No pre-change history write here any more. The state a snapshot would have
  // copied is already durable in `answers.events/*.ndjson`, which is
  // append-only and never pruned, so `actionHistoryReaders.ts` derives the same
  // trail by folding those events instead. That removes a whole-file write from
  // the hot save path — and with it the deep per-record path that made the
  // write fail on every save on a workspace deep on the share (XQ-IO-034).
  // The item state to mirror locally once the append succeeds (or to queue as
  // pending if it fails) — built from the in-memory `previous`/`event` the
  // decision step already computed, so mirroring never costs an extra disk
  // read. If the decision step itself never succeeds, the failure path builds
  // it from the caller's answer alone.
  let mirrorCandidate: ItemAnswer | null = null;

  // NO casLoop here (S2). This append targets a writer chain no other machine
  // can touch (the chain is keyed on this browser's device id), and casLoop has
  // no revision or token to compare on it: the attempt below always "succeeded"
  // or threw, so the loop was purely a retry-on-throw that re-read and re-folded
  // the whole month on every attempt. The decision is computed once, from the
  // incremental read cache (`retryDecisionRead` re-runs ONLY that read-side
  // step, and only when it throws — e.g. a stale-snapshot InvalidStateError on
  // the share), and the append, which owns its own bounded rotate-once ladders
  // capped by `deadline`, runs exactly once and is never re-decided around.
  //
  // The one read-decide-write race left is the same employee saving the same
  // item from two tabs of one browser (they share the stable chain). casLoop
  // never protected it either — it re-decided on every attempt from a fresh
  // read but never compared anything before appending — and it is resolved where
  // it always was: the per-chain lock serialises the appends within the origin,
  // and the fold orders the two events by `(eventAt, authority, eventId)`, so
  // the later save wins. `build` reads `previous` only to skip no-ops
  // (reopen/note on a missing or non-submitted item), which a duplicate event
  // could not make harmful.
  const onExhausted = (cause: unknown, code: ErrorCode): void => {
    logError(`answerStorage:${telemetryAction}`, cause instanceof Error ? cause : new Error(String(cause)), {
      action: telemetryAction,
      errorCode: code,
    });
  };
  // The pending queue replays as an `item-saved` of the candidate, so it is
  // only correct for a FULL answer save. For a reopen or quality note it would
  // re-assert the previous (submitted) state with a fresh lastSavedAt — undoing
  // the reopen — and never replay the note; those failures are reported to the
  // caller instead. Decided from the event type the builder produced.
  let pendingEligible = false;
  // Set when the month is mid-migration: the save is deferred (never appended).
  let migrationDeferred = false;
  const candidateFor = (event: AnswerEvent, previous: ItemAnswer | undefined): ItemAnswer => ({
    xrayImageId: event.xrayImageId ?? xrayImageId,
    templateId: event.templateId ?? previous?.templateId ?? "",
    templateVersion: event.templateVersion ?? previous?.templateVersion ?? 1,
    answers: event.answers ?? previous?.answers ?? [],
    lastSavedAt: event.lastSavedAt ?? eventAt,
    submittedAt: event.submittedAt ?? previous?.submittedAt ?? null,
    answeredBy: username,
    status: event.status ?? previous?.status ?? "draft",
    history: previous?.history,
    valueHistory: previous?.valueHistory,
    qualityNote: previous?.qualityNote,
    answeredOnBehalfBy: event.answeredOnBehalfBy,
  });
  const attempt = async (): Promise<{ ok: true }> => {
    // Probed fresh per write (v2 is cached monotone): a brand-new month is
    // stamped v2 here before its first append; a month mid-migration defers.
    const layout = await retryDecisionRead(deadline, () =>
      ensureAnswerEventsLayoutForWrite(directoryHandle, monthFolderName, username)
    );
    if (layout === "v1-migrating") throw new AnswersMigrationInProgressError();
    const decided = await timeAnswerStep("submit.decide", () => retryDecisionRead(deadline, () =>
      layout === "v2"
        ? decideV2Write(directoryHandle, monthFolderName, username, username, xrayImageId, eventId, eventAt, build, options.blindAppendWhenSeeded ?? false)
        : decideV1Write(directoryHandle, monthFolderName, username, xrayImageId, eventId, eventAt, build, options.blindAppendWhenSeeded ?? false)
    ));
    if ("skip" in decided.decision) return { ok: true as const };

    let events: AnswerEvent[];
    if ("events" in decided.decision) {
      if (decided.decision.events.length === 0) return { ok: true as const };
      // Distinct ids so the fold keeps every one; the first reuses the call's id.
      events = decided.decision.events.map((draft, index) => ({
        ...draft, eventId: index === 0 ? eventId : crypto.randomUUID(), eventAt, answeredBy: username,
      }));
    } else {
      const event: AnswerEvent = { ...decided.decision.event, eventId, eventAt, answeredBy: username };
      events = [event];
      mirrorCandidate = candidateFor(event, decided.previous);
      pendingEligible = event.eventType === "item-saved";
    }
    const batch = decided.seedEvent ? [decided.seedEvent, ...events] : events;
    // The v1 decide step reads the whole month (slow on the share); an admin
    // migration may have started — or committed — since the layout probe
    // above. Re-check right before the flat append and defer exactly like a
    // save that found the lock (review finding 4): a flat append landing after
    // the migration's last listing would be invisible to every v2 reader.
    if (layout === "v1") await assertStillV1BeforeFlatAppend(directoryHandle, monthFolderName);
    const verification = await timeAnswerStep("submit.append", () => appendAnswerEventSegment(decided.parentDir, batch, decided.writer, decided.appendConfig, {
      deadline,
      listedSegmentNames: decided.listedNames,
      // A blind append has no fresh listing: probe for a head another tab rotated to.
      probeAheadForHead: decided.blind,
    }), { events: batch.length });
    // Only a full save can be re-queued safely (see `pendingEligible`); a reopen
    // or note keeps the old "inconclusive, not failed" contract.
    if (verification === "unverified" && pendingEligible) throw new AnswerAppendUnverifiedError();
    if (layout === "v2") {
      reflectLocalAppendInAssigneeCache(directoryHandle, monthFolderName, username, batch);
      await touchV2FolderHead(directoryHandle, monthFolderName, decided.parentDir, username, username);
    } else reflectLocalAppendInAnswerEventsCache(directoryHandle, monthFolderName, batch);
    return { ok: true as const };
  };
  const written: Promise<{ ok: true } | { ok: false; error: string }> = attempt().catch((error: unknown) => {
    // ANY failure after the user's answer is known must queue it for background
    // replay. If the read side never recovered, no candidate was built from the
    // folded state; build one from the answer alone (the event carries the whole
    // item for a save, and a skip decision has nothing to lose).
    if (!mirrorCandidate) {
      try {
        const fallback = build({ previous: undefined, items: [] });
        if ("event" in fallback) {
          mirrorCandidate = candidateFor({ ...fallback.event, eventId, eventAt, answeredBy: username }, undefined);
          pendingEligible = fallback.event.eventType === "item-saved";
        }
      } catch {
        // `build` is pure over the caller's own data; if it throws there is nothing to queue.
      }
    }
    if (error instanceof AnswersMigrationInProgressError) {
      migrationDeferred = true;
      const labels = getLabels();
      return {
        ok: false as const,
        error: mirrorCandidate && pendingEligible ? labels.answers_migration_save_deferred : labels.answers_migration_action_blocked,
      };
    }
    if (error instanceof AnswerAppendUnverifiedError) {
      return { ok: false as const, error: getLabels().answer_save_unverified_queued };
    }
    return casFailureFromCause(error, { context: `answers:${telemetryAction}`, onExhausted });
  });
  return written.then(async (result) => {
    logLadderDwell(deadline, telemetryAction, result.ok ? "ok" : "failed", startedAtMs);
    // Cache/derived-state refresh, after the durable append, never gating the
    // save's own success — same contract as distribution's
    // `refreshDistributionCacheAfterWrite` (awaited, wrapped so its own
    // failure can never flip a successful save to a failure).
    if (result.ok) {
      await refreshAnswerCacheAfterWrite(directoryHandle, monthFolderName);
      // Best-effort local backup — built from in-memory state above, so this
      // never costs an extra read of the file it is backing up.
      // `mirrorAnswerLocally` never throws (see its own doc comment).
      if (mirrorCandidate) await mirrorAnswerLocally(monthFolderName, username, mirrorCandidate);
    } else if (mirrorCandidate && pendingEligible) {
      // The append never reached the shared folder (share down, permission
      // lost, exhausted retries) — queue it in the local backup as PENDING
      // rather than dropping it, so the app-level `PendingAnswerReplayRunner`
      // (`pendingAnswerReplay.ts`, mounted once in AuthGate — not scoped to
      // any one view or month any more) keeps trying until it lands, and the
      // employee sees a "not saved yet" count instead of a silently lost
      // answer. `markAnswerPendingLocally` never throws (see its doc comment).
      //
      // A save deferred by an in-progress layout migration that came from the
      // outbox keeps its queued event identity, so its eventual landing after
      // the migration folds once (`queueAnswerForLanding`); otherwise (or if
      // IndexedDB refuses) it is queued exactly like any other failed save.
      const requeued =
        migrationDeferred && options.identity
          ? await queueAnswerForLanding(monthFolderName, username, mirrorCandidate, options.identity)
          : false;
      if (!requeued) await markAnswerPendingLocally(monthFolderName, username, mirrorCandidate);
    }
    return result;
  });
}

// `reconcileAnswersWithLocalMirror` (the "sign-in"/periodic reconcile that
// used to live here) was DELETED in the A1 fix round (IMPORTANT 5). Its
// re-landing pass — replaying every mirrored item that looked newer than
// disk, regardless of whether it was ever marked pending — was a hidden
// background WRITER into the shared folder: no lock, no permission gate, and
// no idea whether the folder it wrote into had just been restored from a
// backup (Workstream D will make restoring a folder an explicit operation
// with its own safeguards; a reconciler quietly re-writing into a
// freshly-restored folder is exactly the surprise that must not exist before
// then). Landing a genuinely pending answer is `replayPendingAnswers`'s job
// now (`pendingAnswerReplay.ts`), and it only ever touches items this
// browser itself marked `synced: false`. The function's other, NON-WRITING
// half — re-mirroring the file's current items into IndexedDB so the local
// backup stays current — survives as `backfillAnswerMirror` in
// `pendingAnswerReplay.ts`.

/**
 * Best-effort post-write refresh, matching distribution's
 * `refreshDistributionCacheAfterWrite` contract exactly: awaited by the caller
 * (never fire-and-forget, never debounced) but wrapped so its own failure can
 * never turn a successful append into a reported failure.
 *
 * Stage 2 keeps no persisted derived cache for answers (see this file's module
 * doc), so there is no cache file to rebuild here the way distribution rebuilds
 * `distribution.current.json` — the one piece of shared, cross-tab state a
 * write needs to invalidate is the workspace epoch that `dedupeInFlight`
 * readers key on, so another read in this tab does not serve a pre-write
 * result. `bumpWorkspaceEpoch` is idempotent and cheap (no I/O), so this never
 * meaningfully adds to the write's own latency even though it is awaited.
 */
async function refreshAnswerCacheAfterWrite(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<void> {
  try {
    bumpWorkspaceEpoch(directoryHandle, monthFolderName);
  } catch (error) {
    logError("answers:refresh-after-write", error);
  }
}

export async function saveEmployeeAnswers(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  items: ItemAnswer[]
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Explicitly excluded from the Stage 2 migration (proposal §11): test/seed
  // data only. Stays on the legacy whole-array-replace path, writing directly
  // to `{username}.answers.json` — the file every OTHER write path in this
  // module now treats as frozen once an employee has segments. Do not call
  // this after an employee has any real answer activity through the event log.
  await ensureMonthWritable(directoryHandle, monthFolderName);
  return casLoop<{ ok: true } | { ok: false; error: string }>(
    async (writeToken) => {
      const dir = await getAnswersDir(directoryHandle, monthFolderName);
      const existing = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
      const file = existing ?? emptyAnswerFile(username, monthFolderName);
      const prevById = new Map(file.items.map((item) => [item.xrayImageId, item]));
      const nextRevision = (file.revision ?? 0) + 1;
      const updated: EmployeeAnswerFile = {
        ...file,
        username,
        monthFolderName,
        revision: nextRevision,
        _writeToken: writeToken,
        lastUpdatedAt: new Date().toISOString(),
        items: items.map((item) => {
          const previous = prevById.get(item.xrayImageId);
          return withLegacyValueHistory(previous, withLegacyStoredHistory(previous, stripLegacyOnBehalf(item)));
        }),
      };
      await safeWriteJson(dir, answerFileName(username), updated);
      // The one legacy writer left: whatever seed this tab memoized is stale now.
      dropLegacySeedMemo(directoryHandle, monthFolderName, username);
      const verify = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
      if (verify?.revision === nextRevision && verify._writeToken === writeToken) {
        bumpWorkspaceEpoch(directoryHandle, monthFolderName);
        return { done: true, result: { ok: true as const } };
      }
      return { done: false };
    },
    {
      context: "answers:legacySeedWrite",
      maxRetries: ANSWER_SAVE_MAX_RETRIES,
      baseDelayMs: ANSWER_SAVE_BASE_DELAY_MS,
      // One budget for this whole user action. Without it the 14 attempts above
      // multiply against safeWriteJson's two ~11 s verify-readback ladders —
      // ~308 s, the "answer save takes 4 minutes" report. See
      // operationDeadline.ts; the first attempt always runs regardless.
      deadline: createDeadline(INTERACTIVE_WRITE_DEADLINE_MS, "answers:interactive-write"),
      conflictError: "تعارض في الكتابة: لم يتمكن النظام من حفظ ملف الموظف بعد عدة محاولات.",
    }
  );
}

/* ── legacy A4/history helpers, used ONLY by saveEmployeeAnswers above ──────
 * Kept byte-identical to the pre-Stage-2 logic that used to serve every write
 * path — saveEmployeeAnswers is explicitly excluded from the event-log
 * migration (§11), so it keeps behaving exactly as it always did. */

function legacyChangeReason(previous: ItemAnswer): "save" | "reopen-correction" {
  const wasReopened =
    previous.status === "draft" && (previous.history?.some((h) => h.action === "reopened") ?? false);
  return wasReopened ? "reopen-correction" : "save";
}

function withLegacyValueHistory(previous: ItemAnswer | undefined, next: ItemAnswer): ItemAnswer {
  if (!previous) return { ...next, valueHistory: undefined };
  const entry = {
    changedAt: new Date().toISOString(),
    changedBy: next.answeredOnBehalfBy ?? next.answeredBy,
    reason: legacyChangeReason(previous),
    previous: {
      answers: previous.answers,
      status: previous.status,
      submittedAt: previous.submittedAt,
      lastSavedAt: previous.lastSavedAt,
    },
  };
  const list = [...(previous.valueHistory ?? []), entry];
  const capped =
    list.length <= VALUE_HISTORY_CAP ? list : [list[0]!, ...list.slice(list.length - (VALUE_HISTORY_CAP - 1))];
  return { ...next, valueHistory: capped };
}

function stripLegacyOnBehalf(item: ItemAnswer): ItemAnswer {
  if (item.answeredOnBehalfBy === undefined) return item;
  return { ...item, answeredOnBehalfBy: undefined };
}

function withLegacyStoredHistory(previous: ItemAnswer | undefined, next: ItemAnswer): ItemAnswer {
  if (previous?.history === next.history) return next;
  return { ...next, history: previous?.history };
}

/* ────────────────────────── the four Stage-2 write functions ────────────── */

export async function upsertItemAnswer(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  item: ItemAnswer,
  identity?: OutboxIdentity
): Promise<{ ok: true } | { ok: false; error: string }> {
  return performAnswerWrite(
    directoryHandle,
    monthFolderName,
    username,
    item.xrayImageId,
    () => ({
      event: {
        eventType: "item-saved",
        eventBy: username,
        authority: "self",
        xrayImageId: item.xrayImageId,
        answers: item.answers,
        status: item.status,
        submittedAt: item.submittedAt,
        templateId: item.templateId,
        templateVersion: item.templateVersion,
        lastSavedAt: item.lastSavedAt,
        // `answeredOnBehalfBy` deliberately never copied from `item` here: every
        // ordinary save strips it (foldSelfSave), so a client cannot forge
        // attribution through this path — matching the pre-Stage-2 `stripOnBehalf`.
      },
    }),
    "answer-save",
    // Only this writer: its decision never reads `previous` (see decideFromSeededCache).
    // Reopen and quality-note decide FROM `previous`, and on-behalf has its own protocol.
    { blindAppendWhenSeeded: true, identity }
  );
}

/**
 * Write an answer that a user OTHER than the assignee authored — the
 * `answer-on-behalf` feature. See `performOnBehalfWrite` for the
 * append-then-confirm protocol (§5) this now goes through: the event is always
 * appended durably, then a single-item fold under the true `(eventAt,
 * authority, eventId)` order (§4) decides whether it actually took effect.
 *
 * Refuses BEFORE any read or append when no author is named — this guard has
 * no fold-level equivalent (the fold cannot express "refuse to append at
 * all"), so it has to live here, ahead of everything else.
 */
export async function upsertItemAnswerOnBehalf(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assigneeUsername: string,
  item: ItemAnswer,
  authorUsername: string,
  reason = ""
): Promise<{ ok: true } | { ok: false; error: string }> {
  const author = authorUsername.trim();
  if (author === "") {
    return {
      ok: false,
      error: "تعذر حفظ الإجابة نيابةً عن الموظف: لم يُحدَّد المستخدم الذي قام بالإجابة.",
    };
  }
  if (sameAnswerUser(author, assigneeUsername)) {
    // Not on behalf of anyone — the assignee answering their own sample.
    return upsertItemAnswer(directoryHandle, monthFolderName, assigneeUsername, item);
  }
  return performOnBehalfWrite(directoryHandle, monthFolderName, assigneeUsername, item, author, reason);
}

function buildOnBehalfEvent(
  eventId: string, eventAt: string, author: string, assigneeUsername: string, item: ItemAnswer, reason: string
): AnswerEvent {
  return {
    eventId, eventType: "item-saved", eventAt, eventBy: author, authority: "supervisor",
    xrayImageId: item.xrayImageId, answers: item.answers, status: item.status, submittedAt: item.submittedAt,
    templateId: item.templateId, templateVersion: item.templateVersion, lastSavedAt: item.lastSavedAt,
    answeredBy: assigneeUsername, answeredOnBehalfBy: author, reason,
  };
}

/** v2 on-behalf: append into the ASSIGNEE's folder, then confirm from a fresh per-assignee read. */
async function appendOnBehalfV2(
  directoryHandle: DirectoryHandleLike, monthFolderName: string, assigneeUsername: string, author: string,
  event: AnswerEvent, deadline: OperationDeadline
): Promise<{ refused: boolean }> {
  const target = await assigneeAppendTarget(directoryHandle, monthFolderName, assigneeUsername, author);
  const before = await readAssigneeStateCached(directoryHandle, monthFolderName, assigneeUsername);
  const { seedEvent } = await resolveSeed(directoryHandle, monthFolderName, assigneeUsername, before.result.seeded, event.eventId, event.eventAt);
  await appendAnswerEventSegment(target.parentDir, seedEvent ? [seedEvent, event] : [event], target.writer, target.appendConfig, {
    deadline,
    listedSegmentNames: before.liveSegmentNames,
  });
  reflectLocalAppendInAssigneeCache(directoryHandle, monthFolderName, assigneeUsername, seedEvent ? [seedEvent, event] : [event]);
  await touchV2FolderHead(directoryHandle, monthFolderName, target.parentDir, assigneeUsername, author);
  // CONFIRM (§5): a fresh event is never folded into the snapshot inside the
  // compaction quiet window, so a refusal of it is in this read's refusals.
  const after = await readAssigneeStateCached(directoryHandle, monthFolderName, assigneeUsername);
  return { refused: after.result.refusals.some((refusal) => refusal.eventId === event.eventId) };
}

/** v1 on-behalf: today's flat append + single-item confirm, unchanged. */
async function appendOnBehalfV1(
  directoryHandle: DirectoryHandleLike, monthFolderName: string, assigneeUsername: string, author: string,
  event: AnswerEvent, deadline: OperationDeadline
): Promise<{ refused: boolean }> {
  const mainDir = await getSampleMainDir(directoryHandle, monthFolderName, true);
  const { writer, config } = answerWriterIdentity(directoryHandle, monthFolderName, author);
  const ownBefore = eventsForEmployee(await readAllAnswerEventsForMonth(directoryHandle, monthFolderName), assigneeUsername);
  // `legacySeed` from `resolveSeed` is not used here — the confirm step
  // below re-derives it fresh from a post-append read.
  const { seedEvent } = await resolveSeed(directoryHandle, monthFolderName, assigneeUsername, ownBefore.some((e) => e.eventType === "migration-seed"), event.eventId, event.eventAt);
  const batch = seedEvent ? [seedEvent, event] : [event];
  // Same decide-then-append race as performAnswerWrite (review finding 4): the
  // throw makes the casLoop re-probe the layout and refuse (v1-migrating) or
  // route to the assignee folder (v2) instead of appending flat.
  await assertStillV1BeforeFlatAppend(directoryHandle, monthFolderName);
  await appendAnswerEventSegment(mainDir, batch, writer, config, { deadline, listedSegmentNames: listedAnswerSegmentNames(directoryHandle, monthFolderName) });
  reflectLocalAppendInAnswerEventsCache(directoryHandle, monthFolderName, batch);
  // CONFIRM (§5): fresh read, same comparator, SINGLE-ITEM scope — the
  // exact slice `foldSingleItem` narrows to (migration-seed events plus
  // this one `xrayImageId`'s own), replicated inline rather than calling
  // it directly because `foldSingleItem` returns only the folded
  // `ItemAnswer`, not the `refusals` list this confirmation needs to know
  // whether THIS eventId specifically won or lost. `requireMigrationSeed:
  // false` matches `foldSingleItem`'s own default for the same reason it
  // documents: this call is confirming its own just-appended event
  // against a slice it narrowed itself, not reading a whole chain.
  const ownAfter = eventsForEmployee(await readAllAnswerEventsForMonth(directoryHandle, monthFolderName), assigneeUsername);
  const scopedToItem = ownAfter.filter((c) => c.eventType === "migration-seed" || c.xrayImageId === event.xrayImageId);
  const legacyForConfirm = await loadLegacyAnswersFile(directoryHandle, monthFolderName, assigneeUsername);
  const confirmed = foldEmployeeEvents(scopedToItem, {
    legacySeed: { contentHash: legacyContentHashOf(legacyForConfirm), items: (legacyForConfirm?.items ?? []).filter((i) => i.xrayImageId === event.xrayImageId) },
    username: assigneeUsername,
    monthFolderName,
    requireMigrationSeed: false,
  });
  return { refused: confirmed.refusals.some((refusal) => refusal.eventId === event.eventId) };
}

/**
 * §5's append-then-confirm on-behalf write.
 *
 * 1. Append the `item-saved` event unconditionally — no pre-check, no
 *    read-then-refuse. The fold itself already encodes the ONLY refusal rule
 *    (`previous?.status === "submitted"` at this event's place in true fold
 *    order), and a refused event provably changes nothing in the folded item
 *    state either way (`applyAnswerEvent` returns `undefined` for it), so
 *    skipping the append buys nothing.
 * 2. Re-fold this employee's events FRESH from disk — including the event
 *    just appended — with the SAME comparator the full fold uses (there is
 *    only one, `compareAnswerEventsForFold`), and check whether THIS event's
 *    id landed in `refusals`.
 *
 * In every single-writer scenario this reproduces the pre-Stage-2 synchronous
 * refusal exactly (the freshly-read state IS the state the old code would have
 * checked), and it additionally closes round 2's Finding 3: a genuinely
 * concurrent self-save that lands between the read and the append is now
 * caught by the confirm step instead of silently losing the race unnoticed.
 */
async function performOnBehalfWrite(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  assigneeUsername: string,
  item: ItemAnswer,
  author: string,
  reason: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureMonthWritable(directoryHandle, monthFolderName);
  const eventId = crypto.randomUUID();
  const eventAt = nextAnswerEventAt();
  // ONE budget for the whole user action, shared by casLoop (new attempts) and
  // the append's inner ladders (A1) — see operationDeadline.ts.
  const deadline = createDeadline(INTERACTIVE_WRITE_DEADLINE_MS, "answers:interactive-write");
  const startedAtMs = Date.now();

  const result = await casLoop<{ ok: true } | { ok: false; error: string }>(
    async () => {
      const layout = await ensureAnswerEventsLayoutForWrite(directoryHandle, monthFolderName, author);
      // An on-behalf save is never queued locally (it races the assignee by
      // design), so during a migration it is refused with a retry-later message.
      if (layout === "v1-migrating") {
        return { done: true, result: { ok: false as const, error: getLabels().answers_migration_action_blocked } };
      }
      const event = buildOnBehalfEvent(eventId, eventAt, author, assigneeUsername, item, reason);
      const { refused } = layout === "v2"
        ? await appendOnBehalfV2(directoryHandle, monthFolderName, assigneeUsername, author, event, deadline)
        : await appendOnBehalfV1(directoryHandle, monthFolderName, assigneeUsername, author, event, deadline);
      if (refused) {
        return {
          done: true,
          result: {
            ok: false as const,
            error:
              "لا يمكن الإجابة نيابةً عن الموظف: تم تقديم إجابة لهذه العينة بالفعل. أعد فتح الإجابة أولاً إذا لزم تصحيحها.",
          },
        };
      }
      return { done: true, result: { ok: true as const } };
    },
    {
      context: "answers:answer-save-on-behalf",
      maxRetries: ANSWER_SAVE_MAX_RETRIES,
      baseDelayMs: ANSWER_SAVE_BASE_DELAY_MS,
      // One budget for this whole user action. Without it the 14 attempts above
      // multiply against safeWriteJson's two ~11 s verify-readback ladders —
      // ~308 s, the "answer save takes 4 minutes" report. See
      // operationDeadline.ts; the first attempt always runs regardless.
      deadline,
      conflictError: "تعارض في الكتابة: لم يتمكن النظام من حفظ الإجابة نيابةً عن الموظف بعد عدة محاولات.",
      onExhausted: (cause, code) => {
        logError("answerStorage:answer-save-on-behalf", cause instanceof Error ? cause : new Error(String(cause)), {
          action: "answer-save-on-behalf",
          errorCode: code,
        });
      },
    }
  );
  logLadderDwell(deadline, "answer-save-on-behalf", result.ok ? "ok" : "failed", startedAtMs);
  if (result.ok) await refreshAnswerCacheAfterWrite(directoryHandle, monthFolderName);
  return result;
}

/**
 * Reopen a submitted answer for correction (Tier-1 Item D).
 * Idempotent: if the item is missing or not "submitted", this is a no-op —
 * nothing is appended.
 */
export async function reopenItemAnswer(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageId: string,
  reopenedBy: string,
  reason: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  return performAnswerWrite(
    directoryHandle,
    monthFolderName,
    username,
    xrayImageId,
    ({ previous }) => {
      if (!previous || previous.status !== "submitted") return { skip: true };
      return {
        event: {
          eventType: "item-reopened",
          eventBy: reopenedBy,
          authority: "supervisor",
          xrayImageId,
          reason,
        },
      };
    },
    "answer-reopen"
  );
}

/**
 * `reopenItemAnswer` for many of one employee's items in ONE read and ONE
 * append, instead of a full read-decide-append per item (bulk reopen took 1-2
 * hours for ~1,000 cases, field report 2026-12-08). Same per-item rule: only a
 * `submitted` item gets an `item-reopened` event; any other id is skipped, so
 * a re-run after an interruption reopens only what is still left.
 *
 * Returns the ids that were submitted when decided (each carrying the
 * `submittedAt` it had, which keys the distribution `reopened` event's replay
 * guard), and the rest as skipped.
 */
export async function reopenItemAnswers(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageIds: readonly string[],
  reopenedBy: string,
  reason: string
): Promise<
  | { ok: true; reopened: { xrayImageId: string; previousSubmittedAt: string | null }[]; skipped: string[] }
  | { ok: false; error: string }
> {
  const wanted = new Set(xrayImageIds);
  let reopened: { xrayImageId: string; previousSubmittedAt: string | null }[] = [];
  const result = await performAnswerWrite(
    directoryHandle,
    monthFolderName,
    username,
    xrayImageIds[0] ?? "",
    ({ items }) => {
      reopened = items
        .filter((item) => wanted.has(item.xrayImageId) && item.status === "submitted")
        .map((item) => ({ xrayImageId: item.xrayImageId, previousSubmittedAt: item.submittedAt }));
      if (reopened.length === 0) return { skip: true };
      return {
        events: reopened.map(({ xrayImageId }) => ({
          eventType: "item-reopened" as const,
          eventBy: reopenedBy,
          authority: "supervisor" as const,
          xrayImageId,
          reason,
        })),
      };
    },
    "answer-reopen-batch"
  );
  if (!result.ok) return result;
  const done = new Set(reopened.map((r) => r.xrayImageId));
  return { ok: true, reopened, skipped: xrayImageIds.filter((id) => !done.has(id)) };
}

/**
 * Set (or clear, on an empty/whitespace-only string) a supervisor coaching
 * note on one item (P2-2). Idempotent no-op when the item doesn't exist yet.
 */
export async function setItemQualityNote(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageId: string,
  qualityNote: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  return performAnswerWrite(
    directoryHandle,
    monthFolderName,
    username,
    xrayImageId,
    ({ previous }) => {
      if (!previous) return { skip: true };
      return {
        event: {
          eventType: "quality-note-set",
          eventBy: username,
          authority: "self",
          xrayImageId,
          qualityNote,
        },
      };
    },
    "quality-note-save"
  );
}

/* ────────────────────────── request-queue append helpers ────────────────── */

/** Idempotently append a referral request to the originating employee's personal file. */
export async function appendReferralToEmployee(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  request: ReferralRequest
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const username = request.fromEmployee;
    return await updateEmployeeRequestsFile(directoryHandle, monthFolderName, username, (file) => {
      if (file.referralRequests?.some((r) => r.requestId === request.requestId)) return file;
      return { ...file, referralRequests: [...(file.referralRequests ?? []), request] };
    }, "referral-request-append");
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "خطأ غير معروف." };
  }
}

/** Idempotently append a replacement request to the requesting employee's personal file. */
export async function appendReplacementToEmployee(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  request: ReplacementRequest
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const username = request.employeeUsername;
    return await updateEmployeeRequestsFile(directoryHandle, monthFolderName, username, (file) => {
      if (file.replacementRequests?.some((r) => r.requestId === request.requestId)) return file;
      return { ...file, replacementRequests: [...(file.replacementRequests ?? []), request] };
    }, "replacement-request-append");
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "خطأ غير معروف." };
  }
}

/** Idempotently append a reopen-case request to the requesting employee's personal file. */
export async function appendReopenToEmployee(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  request: ReopenRequest
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const username = request.employeeUsername;
    return await updateEmployeeRequestsFile(directoryHandle, monthFolderName, username, (file) => {
      if (file.reopenRequests?.some((r) => r.requestId === request.requestId)) return file;
      return { ...file, reopenRequests: [...(file.reopenRequests ?? []), request] };
    }, "reopen-request-append");
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "خطأ غير معروف." };
  }
}

/* ───────────────────────── loadAllEmployeeFiles fan-out (§7 Finding 5c) ─── */

const STEM_SUFFIXES = [ANSWERS_SUFFIX, REQUESTS_SUFFIX] as const;

function stemOf(name: string): string | null {
  for (const suffix of STEM_SUFFIXES) {
    if (name.endsWith(suffix)) return name.slice(0, -suffix.length);
  }
  return null;
}

/** Every filename stem in the per-employee answers directory (`.answers.json` and `.requests.json`). */
async function listAnswerDirStems(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<Set<string>> {
  return (await listAnswerDirStemKinds(directoryHandle, monthFolderName)).stems;
}

/** Same listing, but also says which stems have a `.requests.json` of their own (from the LISTING, no per-file probe). */
async function listAnswerDirStemKinds(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<{ stems: Set<string>; withRequestsFile: Set<string> }> {
  const stems = new Set<string>();
  const withRequestsFile = new Set<string>();
  let dir: DirectoryHandleLike;
  try {
    dir = await getAnswersDir(directoryHandle, monthFolderName);
  } catch (error) {
    // A month with no answers directory at all is a FACT about the data, and
    // stays absence. (`getAnswersDir` opens with `create: true`, so this is
    // reachable only on a workspace that refuses the create.)
    if (isNotFoundError(error)) return { stems, withRequestsFile };
    logError("answerStorage:listAnswerDirStems", error);
    throw error;
  }
  try {
    for (const entry of await listDirectoryEntries(dir)) {
      if (entry.kind !== "file") continue;
      const stem = stemOf(entry.name);
      if (stem) stems.add(stem);
      if (stem && entry.name.endsWith(REQUESTS_SUFFIX)) withRequestsFile.add(stem);
    }
  } catch (error) {
    // Never a PARTIAL set. The stems this returns are the set of employees the
    // caller will report on, so a listing that died halfway handed a supervisor
    // a month in which every employee it never reached had simply done no work
    // — logged, but on screen indistinguishable from the truth.
    logError("answerStorage:listAnswerDirStems", error);
    throw error;
  }
  return { stems, withRequestsFile };
}

/** Every distinct employee named by ANY event in the month's flat answer event log. */
function employeeUsernamesFromEvents(events: readonly AnswerEvent[]): Set<string> {
  const usernames = new Set<string>();
  for (const event of events) {
    const raw = event.answeredBy;
    if (raw && raw.trim().length > 0) usernames.add(raw);
  }
  return usernames;
}

/**
 * Thrown by `loadAllEmployeeFiles(..., { strict: true })` when any part of the
 * scan — the event log, or one employee's item/requests read — could not be
 * completed. The lenient (default) call folds each of those into "this
 * employee/month answered nothing"; a strict caller cannot afford that (see
 * `populationOverwriteGuard.ts`, which must never treat an unreadable answers
 * scan as "no answers").
 */
export class AnswersUnreadableError extends Error {
  readonly monthFolderName: string;
  constructor(monthFolderName: string, options?: { cause?: unknown }) {
    super(`Answers for ${monthFolderName} exist but could not be read.`, options as ErrorOptions);
    this.name = "AnswersUnreadableError";
    this.monthFolderName = monthFolderName;
  }
}

/**
 * Read all employee answer files for the month (used by supervisor/admin
 * aggregation) — full item state included.
 *
 * Converted (§7 Finding 5c) from a raw `*.answers.json` directory scan into an
 * enumerate-then-`loadEmployeeAnswers` fan-out: the candidate set is the union
 * of `*.answers.json` stems, `*.requests.json` stems, and every username named
 * by an event in `answers.events/` (an employee who migrated may have no
 * `.answers.json`/`.requests.json` of their own at all). Preserves the
 * existing `onUnreadable: "skip"` per-employee isolation: one employee whose
 * legacy file is corrupt, or whose segment chain fails to fold, is skipped and
 * logged rather than aborting the whole scan.
 *
 * `options.strict` (default false, every existing caller unaffected) turns
 * off BOTH lenient folds that made this function's answer wrong for a
 * safety-critical caller: a failed `readAllAnswerEventsForMonth` used to be
 * caught and folded into `[]` (reported here), and a per-employee read
 * failure used to be caught, logged and skipped (reported here too) instead
 * of aborting the scan. In strict mode neither is swallowed — both raise
 * {@link AnswersUnreadableError} (wrapping the original cause), same as the
 * pre-existing "scan itself could not be established" rethrow below.
 *
 * `options.tolerateConfirmedDead` (strict only) forwards to
 * `readEventSegmentDelta`: a segment the dead-segment registry has confirmed
 * unopenable is skipped instead of throwing. Only the pending-answer replay
 * passes it; the population-overwrite guard must keep refusing.
 */
export async function loadAllEmployeeFiles(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  options?: { strict?: boolean; tolerateConfirmedDead?: boolean }
): Promise<EmployeeAnswerFile[]> {
  const strict = options?.strict ?? false;
  try {
    // v2 months keep no flat month log: fan out per assignee folder instead.
    if ((await getAnswerEventsLayout(directoryHandle, monthFolderName)) === "v2") {
      return await loadAllEmployeeFilesV2(directoryHandle, monthFolderName, strict, options?.tolerateConfirmedDead ?? false);
    }
    const [dirStems, monthRead] = await Promise.all([
      listAnswerDirStems(directoryHandle, monthFolderName),
      strict
        ? readMonthAnswerEvents(directoryHandle, monthFolderName, {
            strict: true,
            tolerateConfirmedDead: options?.tolerateConfirmedDead ?? false,
          })
        : readMonthAnswerEvents(directoryHandle, monthFolderName).catch((error: unknown): MonthAnswerEventsRead => {
            logError("answerStorage:loadAllEmployeeFiles:events", error);
            // The whole events folder failed: every employee's answers are unknown, not absent.
            return { events: [], unopenedNames: [ANSWER_EVENT_LOG.eventsDirName] };
          }),
    ]);
    const usernames = new Set<string>([...dirStems, ...employeeUsernamesFromEvents(monthRead.events)]);

    const files: EmployeeAnswerFile[] = [];
    for (const username of usernames) {
      try {
        const [itemState, requests] = await Promise.all([
          loadEmployeeItemState(directoryHandle, monthFolderName, username, monthRead),
          loadEmployeeRequestsFile(directoryHandle, monthFolderName, username),
        ]);
        files.push({
          username,
          monthFolderName,
          revision: requests.revision ?? 0,
          items: itemState.items,
          ...unreadableField(itemState),
          referralRequests: requests.referralRequests,
          replacementRequests: requests.replacementRequests,
          reopenRequests: requests.reopenRequests,
          lastUpdatedAt: requests.lastUpdatedAt,
        });
      } catch (error) {
        if (strict) throw error;
        logError("answerStorage:loadAllEmployeeFiles:employee", error, { action: username });
      }
    }
    return files.sort((a, b) => a.username.localeCompare(b.username));
  } catch (err) {
    // Rethrown, not folded into `[]`. The per-employee `catch` above is the
    // deliberate isolation policy — one employee's unreadable file must not
    // abort the scan — and it is unaffected in LENIENT mode. This outer one is
    // different: it fires when the SCAN ITSELF could not be established (or,
    // in strict mode, when any part of it failed), and returning an empty
    // array there tells every caller (the results view, the executive report,
    // the Power BI export, a backup) that nobody answered anything all month.
    // Callers already handle a rejection; none of them can handle a lie.
    logError("answerStorage:loadAllEmployeeFiles", err instanceof Error ? err : new Error(String(err)));
    throw strict && !(err instanceof AnswersUnreadableError)
      ? new AnswersUnreadableError(monthFolderName, { cause: err })
      : err;
  }
}

/**
 * The v2 candidate set: `2-employees/` stems plus every assignee folder, keyed
 * by folder so a stem and its own folder are one employee. A folder no stem
 * accounts for is attributed to the username its own content names
 * (`resolveAssigneeFolderOwner`); an unattributable folder is an unreadable
 * employee — skipped (logged) when lenient, a refusal when strict.
 */
async function listV2Employees(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  strict: boolean,
  tolerateConfirmedDead: boolean
): Promise<string[]> {
  const [dirStems, folders] = await Promise.all([
    listAnswerDirStems(directoryHandle, monthFolderName),
    listAssigneeFolders(directoryHandle, monthFolderName),
  ]);
  const byFolder = new Map<string, string>();
  for (const stem of dirStems) {
    let key: string;
    try {
      key = answerAssigneeFolderName(stem);
    } catch {
      key = ` ${stem}`; // not a valid assignee: legacy-only, still reported
    }
    if (!byFolder.has(key)) byFolder.set(key, stem);
  }
  const orphans = folders.filter((folder) => !byFolder.has(folder));
  const owners = await mapWithConcurrency(orphans, DIRECTORY_READ_CONCURRENCY, async (folder) => {
    const owner = await resolveAssigneeFolderOwner(directoryHandle, monthFolderName, folder, { strict, tolerateConfirmedDead });
    if (owner === null) {
      const error = new Error(`answers.events/${folder}: no snapshot or event names its assignee`);
      if (strict) throw error;
      logError("answerStorage:loadAllEmployeeFiles:unattributed-folder", error, { action: folder });
    }
    return owner;
  });
  const folderSet = new Set(folders);
  for (let index = 0; index < orphans.length; index += 1) {
    const owner = owners[index];
    if (!owner) continue;
    // v154.0 review finding 5: `a/b`'s 2-employees files are stemmed `a_b`
    // (lossy sanitizer) while its folder is `a_b~hash`. A stem whose OWN folder
    // does not exist and whose file name is this owner's is the same person --
    // drop it, or the fan-out reports them twice (once with no events).
    const ownerStem = safeWorkspaceFilePart(owner).toLowerCase();
    for (const [key, stem] of byFolder) {
      if (!folderSet.has(key) && stem.toLowerCase() === ownerStem) byFolder.delete(key);
    }
    byFolder.set(orphans[index]!, owner);
  }
  return [...byFolder.values()];
}

/**
 * v2 fan-out (spec §5): enumerate, then read each assignee's OWN folder
 * (snapshot + live delta, through the in-tab cache), concurrency 8. Same
 * strict/lenient contract as the v1 scan: lenient skips (and logs) one
 * unreadable employee; strict throws (wrapped in AnswersUnreadableError by the
 * caller); a failed enumeration always throws.
 */
async function loadAllEmployeeFilesV2(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  strict: boolean,
  tolerateConfirmedDead: boolean
): Promise<EmployeeAnswerFile[]> {
  const usernames = await listV2Employees(directoryHandle, monthFolderName, strict, tolerateConfirmedDead);
  const files = await mapWithConcurrency(usernames, DIRECTORY_READ_CONCURRENCY, async (username): Promise<EmployeeAnswerFile | null> => {
    try {
      const [itemState, requests] = await Promise.all([
        loadEmployeeItemStateV2(directoryHandle, monthFolderName, username, strict ? { strict, tolerateConfirmedDead } : {}),
        loadEmployeeRequestsFile(directoryHandle, monthFolderName, username),
      ]);
      return {
        username,
        monthFolderName,
        revision: requests.revision ?? 0,
        items: itemState.items,
        ...unreadableField(itemState),
        referralRequests: requests.referralRequests,
        replacementRequests: requests.replacementRequests,
        reopenRequests: requests.reopenRequests,
        lastUpdatedAt: requests.lastUpdatedAt,
      };
    } catch (error) {
      if (strict) throw error;
      logError("answerStorage:loadAllEmployeeFiles:employee", error, { action: username });
      return null;
    }
  });
  return files.filter((file): file is EmployeeAnswerFile => file !== null).sort((a, b) => a.username.localeCompare(b.username));
}

/** The subset of `EmployeeAnswerFile` the requests-only fast path below returns. */
export type EmployeeRequestQueues = Pick<
  EmployeeAnswerFile,
  "username" | "monthFolderName" | "referralRequests" | "replacementRequests" | "reopenRequests"
>;

/**
 * Requests-only fast path (§7 Finding 5c): reads `*.requests.json` (and the
 * legacy embedded-array fallback for a not-yet-migrated employee) ONLY — never
 * opens `answers.events/`, never folds a single event. For a caller that only
 * needs the three request queues (today: `referralStorage.loadRequestLogs`,
 * the entire supervisor referral/replacement/reopen-approval surface), this is
 * the read-cost reduction the fan-out above was built to enable: it genuinely
 * drops to per-employee small-file reads instead of rising to a full
 * item-segment fold it never needed.
 *
 * Candidate usernames come from the SAME directory listing
 * `loadAllEmployeeFiles` uses (`.answers.json` ∪ `.requests.json` stems) —
 * deliberately NOT unioned with event-log usernames, since an employee who has
 * ONLY answer segments and no request of any kind contributes nothing this
 * function returns anyway.
 */
/**
 * Session memo of `loadAllEmployeeRequestFiles`, per (root, month), valid for one
 * workspace epoch (A10). Every write of a requests file, every non-manual
 * broadcast and every manual refresh bumps the epoch, so a hit can only be
 * served when nothing this tab knows of has moved. The sync layer carries it
 * across the bump of a tick that saw `answers` change but not `requests`
 * (`carryRequestQueuesAcrossEpochBump`), so a colleague saving their own answer
 * does not force every client to re-read every employee's queue. A failed scan
 * is never stored.
 */
const requestQueuesMemo = new Map<string, { epoch: number; files: EmployeeRequestQueues[]; probeGen: number }>();
/** Frozen legacy `.answers.json` request arrays, per (root, month, user): read once, like the seed. Found files only. */
const legacyRequestQueuesMemo = new Map<string, EmployeeRequestsFile>();
/** Completed sync probes per (root, month): what makes a memo carry-safe (see `carryRequestQueuesAcrossEpochBump`). */
const requestProbeGeneration = new Map<string, number>();

function requestQueuesKey(directoryHandle: DirectoryHandleLike, monthFolderName: string): string {
  return `${workspaceScopeId(directoryHandle)}|${monthFolderName}`;
}

/** The sync layer calls this when a probe of the month has COMPLETED (baseline included). */
export function markRequestQueueProbeCompleted(directoryHandle: DirectoryHandleLike, monthFolderName: string): void {
  const key = requestQueuesKey(directoryHandle, monthFolderName);
  requestProbeGeneration.set(key, (requestProbeGeneration.get(key) ?? 0) + 1);
}

/**
 * See `requestQueuesMemo`: re-key a memo taken at `previousEpoch` to the current one,
 * but ONLY if the memo was read AFTER the previous probe completed. A request another
 * machine wrote between an earlier read and a probe is folded into that probe's
 * baseline and never diffed, so a memo older than the baseline could hide it forever.
 */
export function carryRequestQueuesAcrossEpochBump(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  previousEpoch: number
): void {
  const key = requestQueuesKey(directoryHandle, monthFolderName);
  const memo = requestQueuesMemo.get(key);
  const generation = requestProbeGeneration.get(key) ?? 0;
  if (memo && memo.epoch === previousEpoch && memo.probeGen === generation - 1) {
    requestQueuesMemo.set(key, { ...memo, epoch: workspaceEpoch(directoryHandle, monthFolderName), probeGen: generation });
  }
}

export async function loadAllEmployeeRequestFiles(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<EmployeeRequestQueues[]> {
  const memoKey = requestQueuesKey(directoryHandle, monthFolderName);
  const epoch = workspaceEpoch(directoryHandle, monthFolderName);
  const probeGenAtStart = requestProbeGeneration.get(memoKey) ?? 0;
  const memo = requestQueuesMemo.get(memoKey);
  if (memo && memo.epoch === epoch) return [...memo.files];
  let anyFailed = false;
  try {
    const { stems, withRequestsFile } = await listAnswerDirStemKinds(directoryHandle, monthFolderName);
    // Bounded concurrency (was one employee at a time). A per-employee failure is
    // still isolated (logged, that employee skipped) exactly as before; a failed
    // LISTING above still throws, never a partial set.
    const loaded = await mapWithConcurrency([...stems], 4, async (username): Promise<EmployeeRequestQueues | null> => {
      try {
        // The stem came from the LISTING, so a file exists: an absent answer is a
        // transient share hiccup, never "no requests" (same rule as the seed memo).
        const queues = await loadEmployeeRequestQueues(directoryHandle, monthFolderName, username, !withRequestsFile.has(username));
        if (queues === null) throw new Error(`Legacy answers file for ${username} listed but not found.`);
        return queues;
      } catch (error) {
        logError("answerStorage:loadAllEmployeeRequestFiles:employee", error, { action: username });
        anyFailed = true;
        return null;
      }
    });
    const files = loaded
      .filter((entry): entry is EmployeeRequestQueues => entry !== null)
      .sort((a, b) => a.username.localeCompare(b.username));
    // Store only a COMPLETE scan (a skipped employee would otherwise be a persistent gap) and
    // only if the epoch did not move while we read (a write mid-scan must not be memoized stale).
    if (!anyFailed && workspaceEpoch(directoryHandle, monthFolderName) === epoch) {
      requestQueuesMemo.set(memoKey, { epoch, files, probeGen: probeGenAtStart });
    }
    return [...files];
  } catch (err) {
    // Same reasoning as the sibling above: an unestablished scan is not an
    // empty set of request queues.
    logError(
      "answerStorage:loadAllEmployeeRequestFiles",
      err instanceof Error ? err : new Error(String(err))
    );
    throw err;
  }
}

/**
 * One employee's request queues -- the `scopeToUser` fast path for
 * `loadRequestLogs`, and the single per-user reader the all-user scan uses.
 * Reads `{user}.requests.json` only (skipped when `knownNoRequestsFile`, i.e. the
 * directory listing already showed there is none); if absent, falls back to the
 * frozen legacy `{user}.answers.json` arrays, memoised per session in
 * `legacyRequestQueuesMemo` (found files only). `null` when neither file exists.
 */
export async function loadEmployeeRequestQueues(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  knownNoRequestsFile = false
): Promise<EmployeeRequestQueues | null> {
  let requests: EmployeeRequestsFile | undefined;
  if (!knownNoRequestsFile) {
    const read = await readOptionalJson<EmployeeRequestsFile>(
      `answers:requests:${monthFolderName}/${username}`,
      [{ directory: () => getAnswersDir(directoryHandle, monthFolderName), fileName: requestsFileName(username) }],
      { fallThroughOnMissingFile: false }
    );
    if (read.kind === "found") requests = read.value;
  }
  if (!requests) {
    const legacyKey = `${requestQueuesKey(directoryHandle, monthFolderName)}|${username}`;
    requests = legacyRequestQueuesMemo.get(legacyKey);
    if (!requests) {
      const legacy = await loadLegacyAnswersFile(directoryHandle, monthFolderName, username);
      if (legacy === null) return null;
      requests = {
        username,
        monthFolderName,
        revision: 0,
        referralRequests: legacy.referralRequests,
        replacementRequests: legacy.replacementRequests,
        reopenRequests: legacy.reopenRequests,
      };
      legacyRequestQueuesMemo.set(legacyKey, requests);
    }
  }
  return {
    username,
    monthFolderName,
    referralRequests: requests.referralRequests,
    replacementRequests: requests.replacementRequests,
    reopenRequests: requests.reopenRequests,
  };
}
