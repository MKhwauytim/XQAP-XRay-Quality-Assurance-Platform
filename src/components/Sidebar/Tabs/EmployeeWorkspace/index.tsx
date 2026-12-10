/* eslint-disable react-refresh/only-export-components */
import { useHeldPriority } from "../../../../data/priorityLock/PriorityLockContext";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayoutDashboard } from "lucide-react";
import type { SidebarTabModule } from "../tabTypes";
import { useWorkspace } from "../../../../data/workspace/useWorkspace";
import { usePermissions } from "../../../../auth/usePermissions";
import { tabAllowedRoles } from "../../../../auth/tabCatalog";
import { hasRequiredSubTabFeature } from "../../../../auth/subTabFeatureGate";
import { AccessDenied } from "../../../PermissionGuard";
import { resolveInitialSubTab } from "../../../../app/subTabSelection";
import { useSubTabSelection } from "../../../../app/useSubTabSelection";
import { touchVisitedTabs } from "../../../../app/visitedTabs";
import { useLabels } from "../../../../data/labels/useLabels";
import { LoadingState } from "../../../StateViews/StateViews";
import TemplateBuilderTab from "../TemplateBuilder";
import XrayReferrals from "./views/XrayReferrals";
import XrayInspectionResults from "./views/XrayInspectionResults";
import ReferralApproval from "./views/ReferralApproval";
import "./EmployeeWorkspace.css";

// ── Sub-tab IDs ───────────────────────────────────────────────────────────────

const SUB_TAB_XRAY_REFERRALS    = "xray-referrals";
const SUB_TAB_XRAY_RESULTS      = "xray-results";
const SUB_TAB_REFERRAL_APPROVAL = "referral-approval";
const SUB_TAB_INSPECTION_FORM   = "inspection-form";

type WorkspaceSubTab =
  | typeof SUB_TAB_XRAY_REFERRALS
  | typeof SUB_TAB_XRAY_RESULTS
  | typeof SUB_TAB_REFERRAL_APPROVAL
  | typeof SUB_TAB_INSPECTION_FORM;

const KNOWN_SUB_TABS = new Set<string>([
  SUB_TAB_XRAY_REFERRALS,
  SUB_TAB_XRAY_RESULTS,
  SUB_TAB_REFERRAL_APPROVAL,
  SUB_TAB_INSPECTION_FORM,
]);

/** This tab's id in the sidebar rail / sub-tab selection store. */
const TAB_ID = "employee-workspace";

// ── Tab config (auto-registered by tabRegistry) ───────────────────────────────

export const tabConfig: SidebarTabModule["tabConfig"] = {
  id: "employee-workspace",
  label: "إدارة مساحة العمل",
  order: 15,
  allowedRoles: tabAllowedRoles("employee-workspace"),
  icon: <LayoutDashboard size={20} strokeWidth={1.8} aria-hidden />,
  subTabs: [
    { id: SUB_TAB_XRAY_REFERRALS,    label: "صور الأشعة المحالة" },
    { id: SUB_TAB_XRAY_RESULTS,      label: "نتائج فحص الأشعة" },
    { id: SUB_TAB_REFERRAL_APPROVAL, label: "اعتماد الطلبات" },
    { id: SUB_TAB_INSPECTION_FORM,   label: "نموذج الفحص" },
  ],
};

// ── Main component ────────────────────────────────────────────────────────────

export default function EmployeeWorkspaceTab() {
  const { directoryHandle } = useWorkspace();
  const { canAccessTab, role, featurePermissions } = usePermissions();
  const labels = useLabels();
  // Opens on whatever the rail last selected for this tab -- a click made
  // while this component was unmounted reaches it no other way -- and on the
  // reviewer's own queue otherwise.
  const [activeSubTab, setActiveSubTab] = useState<WorkspaceSubTab>(() =>
    resolveInitialSubTab(TAB_ID, KNOWN_SUB_TABS, SUB_TAB_XRAY_REFERRALS)
  );
  // Once a sub-tab has been the active tab, keep it mounted (hidden, not
  // unmounted) so switching back doesn't re-trigger its own data load — §T.
  // Adjusted during render (not in an effect) per React's "adjusting state
  // during render" pattern — mirrors ReportsTab's Report Designer gate —
  // avoiding both react-hooks/set-state-in-effect and the extra
  // effect-driven render pass a useEffect version would add.
  const [visitedSubTabs, setVisitedSubTabs] = useState<Set<WorkspaceSubTab>>(
    () => new Set([activeSubTab])
  );
  if (!visitedSubTabs.has(activeSubTab)) {
    setVisitedSubTabs((prev) => touchVisitedTabs(prev, activeSubTab));
  }
  // Set once the user has picked a sub-tab themselves. The permission-aware
  // landing correction below is a *landing* fix only: after a deliberate
  // navigation the user stays put even if that sub-tab's permission is
  // revoked mid-session, rather than being silently teleported elsewhere.
  // Deliberately still false when the landing sub-tab came from the rail's
  // recorded selection: the permission-aware correction below has to be able
  // to move a user off a sub-tab they may not view, and a recovered selection
  // is the one case where the click and this mount are not the same moment.
  const userNavigatedRef = useRef(false);

  // Keep sidebar in sync whenever the active subtab changes
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("pop-subtab-changed", { detail: activeSubTab }));
  }, [activeSubTab]);

  // Follow the sidebar rail: its live events, plus the one selection that may
  // have been made before this tab mounted (see useSubTabSelection). Only ids
  // in KNOWN_SUB_TABS reach this callback.
  const applySubTabFromRail = useCallback((subTabId: string) => {
    userNavigatedRef.current = true;
    setActiveSubTab(subTabId as WorkspaceSubTab);
  }, []);
  useSubTabSelection(TAB_ID, KNOWN_SUB_TABS, applySubTabFromRail);

  // Stable element references (recomputed only when directoryHandle changes)
  // so switching activeSubTab back and forth — which re-renders
  // EmployeeWorkspaceTab — doesn't also re-invoke each visited view's own
  // render on every unrelated re-render; React bails out of re-rendering a
  // child subtree when the exact same element reference is passed again.
  const xrayReferralsElement = useMemo(
    () => (directoryHandle ? <XrayReferrals directoryHandle={directoryHandle} /> : null),
    [directoryHandle]
  );
  const referralApprovalElement = useMemo(
    () => (directoryHandle ? <ReferralApproval directoryHandle={directoryHandle} /> : null),
    [directoryHandle]
  );
  // `active` lets the results view skip data-refresh reloads while it is
  // mounted-but-hidden (every own answer save broadcasts one) and catch up once
  // when shown. The element only changes when that flag flips.
  const xrayResultsActive = activeSubTab === SUB_TAB_XRAY_RESULTS;
  const xrayResultsElement = useMemo(
    () => (directoryHandle ? <XrayInspectionResults directoryHandle={directoryHandle} active={xrayResultsActive} /> : null),
    [directoryHandle, xrayResultsActive]
  );
  const inspectionFormElement = useMemo(() => <TemplateBuilderTab />, []);

  // Audit finding 14: these two now read SUB_TAB_FEATURE_MAP (shared with
  // App.tsx's sidebar filter) instead of an inline OR-list of `can()` calls,
  // so the sidebar link and this content gate structurally cannot drift --
  // previously a role with page "view" access but none of these features
  // still got a clickable sidebar link that only ever rendered AccessDenied.
  //
  // Computed above the `!directoryHandle` early return so the landing
  // correction below can be a hook; all four are pure derived booleans, so
  // hoisting them changes nothing about what renders.
  const canViewXrayReferrals =
    canAccessTab("ew/xray-referrals") &&
    hasRequiredSubTabFeature("ew/xray-referrals", role, featurePermissions);
  const canViewReferralApproval =
    canAccessTab("ew/referral-approval") &&
    hasRequiredSubTabFeature("ew/referral-approval", role, featurePermissions);
  const canViewXrayResults = canAccessTab("ew/xray-results");
  const canViewInspectionForm = canAccessTab("ew/inspection-form");

  // «أولوية قصوى»: the case queue is the only sub-tab a held employee may open,
  // whichever one the rail or a remembered selection asked for.
  const held = useHeldPriority() !== null;
  const shownSubTab: WorkspaceSubTab = held ? SUB_TAB_XRAY_REFERRALS : activeSubTab;

  const activeAllowed =
    (shownSubTab === SUB_TAB_XRAY_REFERRALS && canViewXrayReferrals) ||
    (shownSubTab === SUB_TAB_REFERRAL_APPROVAL && canViewReferralApproval) ||
    (shownSubTab === SUB_TAB_XRAY_RESULTS && canViewXrayResults) ||
    (shownSubTab === SUB_TAB_INSPECTION_FORM && canViewInspectionForm);

  // Permission-aware landing sub-tab. `activeSubTab` still *initializes* to
  // XrayReferrals; this only corrects the landing for a role that cannot view
  // it, which today strands the user on AccessDenied until they click a
  // sidebar link. Deliberately a corrective effect rather than a smarter
  // useState initializer: permission state can arrive late (disk sync), and
  // an initializer only ever sees the first render.
  //
  // Containment -- it fires only when the current sub-tab is already denied,
  // so nothing is ever mounted at the moment it runs and no view (nor any
  // boot source such a view registers) can be unmounted by it. For a user who
  // *can* view referrals, `activeAllowed` is true and the effect never acts.
  useEffect(() => {
    if (activeAllowed || userNavigatedRef.current) return;
    const fallbackOrder: [WorkspaceSubTab, boolean][] = [
      [SUB_TAB_XRAY_REFERRALS, canViewXrayReferrals],
      [SUB_TAB_REFERRAL_APPROVAL, canViewReferralApproval],
      [SUB_TAB_XRAY_RESULTS, canViewXrayResults],
      [SUB_TAB_INSPECTION_FORM, canViewInspectionForm],
    ];
    const firstAllowed = fallbackOrder.find(([, allowed]) => allowed)?.[0];
    // No permitted sub-tab at all: leave AccessDenied in place.
    if (firstAllowed && firstAllowed !== activeSubTab) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- corrective landing redirect; must observe permission state that can arrive after the first render
      setActiveSubTab(firstAllowed);
    }
  }, [
    activeAllowed,
    activeSubTab,
    canViewXrayReferrals,
    canViewReferralApproval,
    canViewXrayResults,
    canViewInspectionForm,
  ]);

  if (!directoryHandle) {
    return (
      <section className="page-shell ew-page">
        <p className="ew-empty">يجب تحديد مساحة عمل أولاً.</p>
      </section>
    );
  }

  return (
    <>
      {(held || visitedSubTabs.has(SUB_TAB_XRAY_REFERRALS)) && canViewXrayReferrals && (
        <div hidden={shownSubTab !== SUB_TAB_XRAY_REFERRALS}>{xrayReferralsElement}</div>
      )}
      {!held && visitedSubTabs.has(SUB_TAB_REFERRAL_APPROVAL) && canViewReferralApproval && (
        <div hidden={shownSubTab !== SUB_TAB_REFERRAL_APPROVAL}>{referralApprovalElement}</div>
      )}
      {!held && visitedSubTabs.has(SUB_TAB_XRAY_RESULTS) && canViewXrayResults && (
        <div hidden={shownSubTab !== SUB_TAB_XRAY_RESULTS}>{xrayResultsElement}</div>
      )}
      {!held && visitedSubTabs.has(SUB_TAB_INSPECTION_FORM) && canViewInspectionForm && (
        <div hidden={shownSubTab !== SUB_TAB_INSPECTION_FORM}>
          <Suspense fallback={<LoadingState label={labels.app_tab_loading} />}>
            {inspectionFormElement}
          </Suspense>
        </div>
      )}
      {!activeAllowed && <AccessDenied />}
    </>
  );
}
