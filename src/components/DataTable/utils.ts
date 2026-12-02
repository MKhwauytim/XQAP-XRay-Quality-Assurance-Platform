// Shared utilities extracted from DataTable/index.tsx to avoid fast-refresh boundary pollution.
// Import from here instead of from the index when you only need these utilities (not the component).

// ── Filter types ──────────────────────────────────────────────────────────────

export type TextFilter        = { kind: "text";        value: string };
export type DateFilter        = { kind: "date";        mode: "single" | "range"; single: string; from: string; to: string };
export type StatusFilter      = { kind: "status";      value: string };
export type MultiSelectFilter = { kind: "multiselect"; values: string[] };
export type AnyFilter    = TextFilter | DateFilter | StatusFilter | MultiSelectFilter;
export type FiltersMap   = Record<string, AnyFilter>;

// ── Date utilities ────────────────────────────────────────────────────────────

export type DateFormatMode = "date" | "time" | "month" | "datetime" | "hijri";

/**
 * The per-column format menu. "hijri" is deliberately absent: it is driven by
 * the employee queues' «ميلادي | هجري» switch (hijriDateStore.ts), a
 * per-browser preference that must never land in a shared column preset.
 */
export const DATE_FORMAT_LABELS: Record<Exclude<DateFormatMode, "hijri">, string> = {
  date:     "التاريخ",
  time:     "الوقت",
  month:    "الشهر",
  datetime: "التاريخ والوقت",
};

const ISO_DATE_RE  = /^\d{4}-\d{2}-\d{2}(T|\s)\d{2}:\d{2}/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function looksLikeDate(v: string): boolean {
  return ISO_DATE_RE.test(v) || DATE_ONLY_RE.test(v);
}

// ── Numeric utilities ─────────────────────────────────────────────────────────

// Plain integers/decimals, optionally negative, optionally thousand-separated,
// optionally a trailing "%". Deliberately narrow — IDs, phone numbers, and
// codes that merely start with a digit must NOT match, or they'd be wrongly
// end-aligned and shown with tabular-nums as if they were a magnitude.
//
// B11: the plain-digit alternative (second branch) is bounded to ~6 digits
// before an optional decimal fraction. It used to be `\d+` (unbounded), which
// happily matched long ID/declaration/report numbers (national IDs, phone
// numbers, tracking codes) — those merely LOOK numeric but aren't a magnitude,
// so end-aligning them was visually wrong. The thousand-separated alternative
// above is unaffected: an explicit "1,234,567" grouping is unambiguously a
// magnitude no matter how long.
const NUMERIC_RE = /^-?\d{1,3}(,\d{3})*(\.\d+)?%?$|^-?\d{1,6}(\.\d+)?%?$/;

export function looksLikeNumber(v: string): boolean {
  return NUMERIC_RE.test(v.trim());
}

// Umm al-Qura is the official Saudi Hijri calendar, so it is named explicitly
// rather than left to whatever calendar the browser's ar-SA locale defaults to.
const HIJRI_FORMATTER = new Intl.DateTimeFormat("ar-SA-u-ca-islamic-umalqura-nu-latn", {
  year: "numeric", month: "2-digit", day: "2-digit",
});

/**
 * A date-only value ("2026-05-03") names a calendar day, not an instant.
 * `new Date("2026-05-03")` reads it as UTC midnight, which lands on the
 * previous day west of UTC — harmless for a Gregorian label but enough to cross
 * a Hijri month boundary, so it is built as a local date instead.
 */
function parseCalendarDay(raw: string): Date {
  if (!DATE_ONLY_RE.test(raw)) return new Date(raw);
  const [year, month, day] = raw.split("-").map(Number);
  return new Date(year, month - 1, day);
}

// ICU's own string is kept as-is: its right-to-left marks around "/" are what
// keep the day on the right in an RTL cell, matching the Gregorian "date" mode.
function formatHijri(raw: string): string {
  const d = parseCalendarDay(raw);
  return isNaN(d.getTime()) ? raw : HIJRI_FORMATTER.format(d);
}

export function formatDate(raw: string, mode: DateFormatMode): string {
  try {
    if (mode === "hijri") return formatHijri(raw);
    const d = new Date(raw);
    if (isNaN(d.getTime())) return raw;
    if (mode === "date")  return d.toLocaleDateString("ar-SA-u-nu-latn", { year: "numeric", month: "2-digit", day: "2-digit" });
    if (mode === "time")  return d.toLocaleTimeString("ar-SA-u-nu-latn", { hour: "2-digit", minute: "2-digit" });
    if (mode === "month") return d.toLocaleDateString("ar-SA-u-nu-latn", { year: "numeric", month: "long" });
    if (mode === "datetime") {
      const date = d.toLocaleDateString("ar-SA-u-nu-latn", { year: "numeric", month: "2-digit", day: "2-digit" });
      const time = d.toLocaleTimeString("ar-SA-u-nu-latn", { hour: "2-digit", minute: "2-digit" });
      return `${date} ${time}`;
    }
  } catch { /**/ }
  return raw;
}

export function toIsoDate(raw: string): string {
  try {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  } catch { /**/ }
  return raw.slice(0, 10);
}

// ── Filter utilities ──────────────────────────────────────────────────────────

export function isFilterEmpty(f: AnyFilter): boolean {
  if (f.kind === "text")        return !f.value;
  if (f.kind === "status")      return f.value === "all" || !f.value;
  if (f.kind === "date")        return f.mode === "single" ? !f.single : (!f.from && !f.to);
  if (f.kind === "multiselect") return f.values.length === 0;
  return true;
}
