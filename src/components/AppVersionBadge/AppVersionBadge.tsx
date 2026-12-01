import { RUNNING_APP_VERSION } from "../../data/storage/appVersionGate";
import { useLabels } from "../../data/labels/useLabels";
import "./AppVersionBadge.css";

/**
 * The running version in the bottom-left corner of every screen. An outdated
 * copy of the shared HTML file is one confirmed cause of answers other users
 * never see, and the version used to be visible only in Settings — which most
 * roles cannot open — so nobody could tell at a glance which copy they had.
 */
export function AppVersionBadge() {
  const labels = useLabels();
  return (
    <div className="app-version-badge" data-testid="app-version-badge" dir="rtl" aria-hidden>
      {labels.app_version_badge.replace("{version}", `v${RUNNING_APP_VERSION}`)}
    </div>
  );
}
