/**
 * Single source of truth for every browser-storage location this app owns.
 *
 * The app frequently runs from a `file://` origin, where every local HTML
 * application on the machine shares one storage bucket. Prefixing prevents
 * collisions, but it cannot stop a neighbouring app from clearing the origin.
 * This registry exists so the storage panel, the reset action, and the
 * coverage test all agree on exactly what belongs to us — and so nothing we
 * do can ever touch what does not.
 */

export type StorageLayer = "local" | "session" | "indexeddb";

export type StorageEntry = {
  /** Exact key or database name. When `prefix` is true, keys starting with this are owned. */
  id: string;
  layer: StorageLayer;
  purpose: string;
  lossConsequence: string;
  prefix?: boolean;
};

export const STORAGE_REGISTRY: readonly StorageEntry[] = [
  {
    id: "xray_auth_session_v1",
    layer: "local",
    purpose: "Signed-in session (SEC-02: localStorage, not sessionStorage).",
    lossConsequence: "The user is signed out. Expected, no data at risk.",
  },
  {
    id: "xray_custom_labels_v1",
    layer: "local",
    purpose: "Admin overrides for UI label text.",
    lossConsequence: "Custom wording reverts to defaults; restorable from the workspace snapshot.",
  },
  {
    id: "xray_ui_scale_v1",
    layer: "local",
    purpose: "App-wide UI zoom + data-table height, set from the Settings tab.",
    lossConsequence: "The interface returns to 100%; re-set it from Settings in one drag.",
  },
  {
    id: "xray_deck2_text_preset_v1",
    layer: "local",
    purpose: "Which saved executive-deck text preset opens by default on this browser.",
    lossConsequence: "The deck opens with the default wording; pick the preset again in Reports.",
  },
  {
    id: "xray_queue_split_v1",
    layer: "local",
    purpose: "Width split between the queue and the inspection panel on «صور الأشعة المحالة».",
    lossConsequence: "The split returns to its default; re-drag the divider once.",
  },
  {
    id: "xray_hijri_dates_v1",
    layer: "local",
    purpose: "Whether the employee queues show case dates (X-ray image, declaration) in the Hijri calendar.",
    lossConsequence: "Dates show in Gregorian again; press «هجري» once to switch back.",
  },
  {
    id: "xray_answer_draft_v1:",
    layer: "local",
    prefix: true,
    purpose:
      "In-progress inspection answers an employee has typed but not yet saved to the workspace folder, per (month, sample, answering employee).",
    lossConsequence:
      "Any answer typed but never successfully submitted is lost and must be re-entered. Saved answers are unaffected — they live in the workspace folder.",
  },
  {
    id: "xray_distribution_device_id_v1",
    layer: "local",
    purpose: "Stable per-machine id embedded in distribution event ids.",
    lossConsequence: "A new id is minted. Past events are unaffected; future ids differ.",
  },
  {
    id: "xray_answer_segment_chain_v1",
    layer: "local",
    purpose:
      "Creation minute of this browser's answer-segment chain per (month, user), so every page load keeps appending to the same answers.events segment instead of starting a new file.",
    lossConsequence: "The next save starts a new segment chain. No data at risk — every segment is still read.",
  },
  {
    id: "xray_last_login_username_v1",
    layer: "local",
    purpose: "Pre-fills the username field on the sign-in screen.",
    lossConsequence: "The username must be typed once more.",
  },
  {
    id: "xray_firstrun_dismissed_v1:",
    layer: "local",
    prefix: true,
    purpose: "Per-workspace dismissal of the first-run guidance panel.",
    lossConsequence: "The first-run panel appears again once.",
  },
  {
    id: "xray_feedback_seen_v1:",
    layer: "local",
    prefix: true,
    purpose:
      "Per-user marker for the newest feedback message/reply that user has already seen (drives the unread dot).",
    lossConsequence: "The unread dot lights up once more; the messages themselves are on disk and untouched.",
  },
  {
    id: "xray_global_month_v1",
    layer: "session",
    purpose: "The month selected in the toolbar, for this tab only.",
    lossConsequence: "The month selection resets. No data at risk.",
  },
  {
    id: "xray_last_open_sample_v1:",
    layer: "session",
    prefix: true,
    purpose: "The sample each user last had open on «صور الأشعة المحالة», for this tab, so a reload reopens it.",
    lossConsequence: "After a reload the queue opens its first sample instead. No data at risk.",
  },
  {
    id: "xray_dead_segments_v1:",
    layer: "session",
    prefix: true,
    purpose:
      "Per directory scope (suffix = workspace-relative events folder path): evidence of answer/distribution segment files that are listed but cannot be opened (failure count, first/last failure time), for this tab, so a reload or manual refresh does not restart the 5-minute window before the pending-answer replay may skip them (deadSegmentRegistry.ts).",
    lossConsequence:
      "The 5-minute dead-segment window restarts; a strict replay blocked by an unopenable colleague segment waits that long again. No data at risk.",
  },
  {
    id: "xray_error_log_v1",
    layer: "local",
    purpose:
      "Mirror of the in-memory error ring buffer (errorLogger.ts), so it survives a reload. Since v116 this is the LOCAL copy only — the durable fleet-wide record lives in the workspace at 5-system/system-errors/ (src/data/errorLog/).",
    lossConsequence:
      "Recent-error history for THIS browser is lost; the app keeps working with an empty local ring and the workspace copy is untouched.",
  },
  {
    id: "xray-quality-app-persistence",
    layer: "indexeddb",
    purpose: "Handle for the last selected workspace folder.",
    lossConsequence: "The workspace link is lost and the folder must be re-selected. Files on disk are untouched.",
  },
  {
    id: "xray_answers_local_mirror_v1",
    layer: "indexeddb",
    purpose:
      "Per-browser queue and backup of an employee's answers (answerLocalMirror.ts). Answers submitted here are held until they reach the workspace folder.",
    lossConsequence:
      "Answers marked unsent are LOST if this is cleared before they reach the workspace folder; sent answers are unaffected (the workspace file is authoritative).",
  },
  {
    id: "xray_answer_submit_mode_v1",
    layer: "local",
    purpose: "Rollback switch for answer submission: unset/outbox = save on this device first, sync = write to the shared folder before confirming.",
    lossConsequence: "Submission returns to the default (save on this device first). No data at risk.",
  },
] as const;

function matches(entry: StorageEntry, key: string): boolean {
  return entry.prefix ? key.startsWith(entry.id) : key === entry.id;
}

/** Registered web-storage keys only. Databases are excluded. */
export function listOwnedKeys(): string[] {
  return STORAGE_REGISTRY.filter((entry) => entry.layer !== "indexeddb").map((entry) => entry.id);
}

export function isOwnedKey(key: string): boolean {
  return STORAGE_REGISTRY.some((entry) => entry.layer !== "indexeddb" && matches(entry, key));
}

function clearFrom(store: Storage, layer: StorageLayer): void {
  const doomed: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key === null) continue;
    const owned = STORAGE_REGISTRY.some((entry) => entry.layer === layer && matches(entry, key));
    if (owned) doomed.push(key);
  }
  for (const key of doomed) store.removeItem(key);
}

/**
 * Removes only registered entries. Never calls `clear()` — that would destroy
 * other applications' data on the shared file:// origin.
 */
export async function clearOwnedStorage(): Promise<void> {
  try {
    clearFrom(localStorage, "local");
  } catch {
    // storage unavailable; nothing to clear
  }
  try {
    clearFrom(sessionStorage, "session");
  } catch {
    // storage unavailable; nothing to clear
  }

  const databases = STORAGE_REGISTRY.filter((entry) => entry.layer === "indexeddb");
  await Promise.all(
    databases.map(
      (entry) =>
        new Promise<void>((resolve) => {
          if (typeof indexedDB === "undefined") {
            resolve();
            return;
          }
          const request = indexedDB.deleteDatabase(entry.id);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        })
    )
  );
}

export type PersistenceState = "granted" | "denied" | "unsupported" | "unknown";

let persistenceState: PersistenceState = "unknown";

export function getPersistenceState(): PersistenceState {
  return persistenceState;
}

/**
 * Asks the browser to make this origin's storage persistent, so the saved
 * workspace handle survives disk pressure. Called only after a workspace has
 * been saved: asking before the user has committed to anything makes denial
 * more likely, and denial is sticky.
 *
 * A denial is not an error. Storage simply stays best-effort.
 */
export async function requestStoragePersistence(): Promise<PersistenceState> {
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (!storage || typeof storage.persist !== "function") {
    persistenceState = "unsupported";
    return persistenceState;
  }

  try {
    if (typeof storage.persisted === "function" && (await storage.persisted())) {
      persistenceState = "granted";
      return persistenceState;
    }
    persistenceState = (await storage.persist()) ? "granted" : "denied";
  } catch {
    persistenceState = "denied";
  }
  return persistenceState;
}

/**
 * Side-effect-free read of whether this origin currently holds persistent
 * storage, via `navigator.storage.persisted()`. Unlike
 * `requestStoragePersistence()`, this never calls `.persist()`, so it cannot
 * itself grant persistence for a genuine first-time visitor.
 *
 * Returns `null` when the probe itself is unavailable (no `navigator.storage`,
 * or no `.persisted` method, or the call throws) so callers can distinguish
 * "we don't know" from "we asked and it said no" and fall back to
 * `getPersistenceState()` accordingly.
 */
export async function probeStoragePersisted(): Promise<boolean | null> {
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (!storage || typeof storage.persisted !== "function") return null;
  try {
    return await storage.persisted();
  } catch {
    return null;
  }
}

/**
 * Best-effort signal that this browser origin has held persistent storage
 * before — the only thing `requestStoragePersistence()` (called after every
 * successful workspace save, see `workspacePersistence.ts`) leaves behind
 * that outlives a full page reload. `getPersistenceState()` alone only
 * reflects *this* tab's session (it resets to "unknown" on reload), so it is
 * combined with `probeStoragePersisted()`.
 *
 * This is a heuristic, not a certainty: a full "clear site data" wipes the
 * persisted flag along with everything else, so that specific loss path
 * still looks like a first run. It is the best signal available without
 * introducing new storage of our own.
 *
 * Only meaningful on a served (http/https) origin. On `file://` —
 * this app's primary deployment mode, see `isFileOrigin` — the underlying
 * API is typically unsupported (and `navigator.storage` may be absent
 * entirely), so this always resolves false there. Callers on that origin
 * should branch on `isFileOrigin()` rather than rely on this function.
 */
export async function wasStoragePreviouslyPersisted(): Promise<boolean> {
  if (persistenceState === "granted") return true;
  return (await probeStoragePersisted()) === true;
}
