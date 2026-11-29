import { useSyncExternalStore } from "react";
import { AlertTriangle } from "lucide-react";

import {
  getAppVersionGateState,
  subscribeToAppVersionGate,
} from "../../data/storage/appVersionGate";
import { useLabels } from "../../data/labels/useLabels";
import "./OutdatedAppBanner.css";

/**
 * Non-dismissable warning shown while this copy of the app is older than the
 * workspace's minimum version (`appVersionGate.ts`). Its writes are refused at
 * the storage layer, so the banner has to stay until the user opens the
 * updated shared file — there is deliberately no close button.
 */
export function OutdatedAppBanner() {
  const labels = useLabels();
  const gate = useSyncExternalStore(subscribeToAppVersionGate, getAppVersionGateState);

  if (!gate.outdated || gate.minVersion === null) return null;

  const text = labels.app_outdated_banner
    .replace("{running}", gate.runningVersion)
    .replace("{min}", gate.minVersion);

  return (
    <div role="alert" dir="rtl" className="app-outdated-banner">
      <span className="app-outdated-banner-icon" aria-hidden>
        <AlertTriangle size={16} />
      </span>
      <span className="app-outdated-banner-text">
        {text}
        {gate.exempt && ` ${labels.app_outdated_banner_exempt}`}
      </span>
    </div>
  );
}
