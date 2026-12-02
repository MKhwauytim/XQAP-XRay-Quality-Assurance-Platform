import { useSyncExternalStore } from "react";
import { getHijriDates, subscribeToHijriDates } from "./hijriDateStore";

/** Subscribed read of the «هجري / ميلادي» switch; every view re-renders on a flip. */
export function useHijriDates(): boolean {
  return useSyncExternalStore(subscribeToHijriDates, getHijriDates);
}
