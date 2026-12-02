import { CalendarDays } from "lucide-react";
import { useLabels } from "../../data/labels/useLabels";
import { setHijriDates } from "../../data/preferences/hijriDateStore";
import { useHijriDates } from "../../data/preferences/useHijriDates";

/**
 * «ميلادي | هجري» — flips the case-date columns (X-ray image date, declaration
 * date) of every employee queue between calendars at once. Available to every
 * role: it is a reading preference, not a column-preset change, so it needs no
 * `configure-referral-columns` permission.
 */
export default function HijriDateToggle() {
  const L = useLabels();
  const hijri = useHijriDates();
  return (
    <div className="ew-view-switcher ew-hijri-toggle" role="group" aria-label={L.hijri_toggle_aria} title={L.hijri_toggle_title}>
      <CalendarDays size={14} aria-hidden="true" className="ew-hijri-toggle-icon" />
      <button
        type="button"
        className={`ew-view-seg${hijri ? "" : " active"}`}
        aria-pressed={!hijri}
        onClick={() => setHijriDates(false)}
      >
        {L.hijri_toggle_gregorian}
      </button>
      <button
        type="button"
        className={`ew-view-seg${hijri ? " active" : ""}`}
        aria-pressed={hijri}
        onClick={() => setHijriDates(true)}
      >
        {L.hijri_toggle_hijri}
      </button>
    </div>
  );
}
