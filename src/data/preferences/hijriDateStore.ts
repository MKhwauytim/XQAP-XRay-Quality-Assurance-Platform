/**
 * «هجري / ميلادي» — whether the employee queues show case dates in the Hijri
 * (Umm al-Qura) calendar.
 *
 * A per-browser display preference, stored like `queueSplitStore.ts`'s ratio:
 * two reviewers on two machines may each read dates in the calendar they
 * prefer, so nothing here touches the workspace folder or the shared column
 * presets. Stored values on disk are always Gregorian ISO; this only changes
 * how they are rendered.
 */

import type { DateFormatMode } from "../../components/DataTable/utils";
import { logError } from "../storage/errorLogger";

export const HIJRI_DATES_STORAGE_KEY = "xray_hijri_dates_v1";

/**
 * The case's own calendar dates — what the toggle converts. Workflow
 * timestamps (distribution date, observation time) keep their configured
 * format: they carry a time of day the Hijri rendering would drop.
 */
export const HIJRI_DATE_COLUMN_IDS: ReadonlySet<string> = new Set(["xrayEntryDate", "declarationDate"]);

let current = false;
let loaded = false;

type Subscriber = () => void;
const subscribers = new Set<Subscriber>();

function readFromStorage(): boolean {
  try {
    return JSON.parse(localStorage.getItem(HIJRI_DATES_STORAGE_KEY) ?? "false") === true;
  } catch (error) {
    logError("hijriDateStore:read", error);
    return false;
  }
}

export function getHijriDates(): boolean {
  if (!loaded) {
    current = readFromStorage();
    loaded = true;
  }
  return current;
}

function persist(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(HIJRI_DATES_STORAGE_KEY, "true");
    else localStorage.removeItem(HIJRI_DATES_STORAGE_KEY);
  } catch (error) {
    // The switch still applies to this session; it just will not survive a reload.
    logError("hijriDateStore:persist", error);
  }
}

export function setHijriDates(enabled: boolean): void {
  current = enabled;
  loaded = true;
  persist(enabled);
  subscribers.forEach((fn) => fn());
}

export function subscribeToHijriDates(fn: Subscriber): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/** The format a date cell should actually render with, given the toggle. */
export function resolveDateFormat(
  columnId: string,
  configured: DateFormatMode | undefined,
  hijriEnabled: boolean
): DateFormatMode {
  if (hijriEnabled && HIJRI_DATE_COLUMN_IDS.has(columnId)) return "hijri";
  // A "hijri" that reached a stored preset by any route must not override the switch.
  return configured && configured !== "hijri" ? configured : "date";
}

/** Test-only: forget the in-memory copy so the next read hits storage again. */
export function __resetHijriDatesCacheForTests(): void {
  current = false;
  loaded = false;
}
