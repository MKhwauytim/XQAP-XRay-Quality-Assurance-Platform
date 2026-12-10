import { TabActiveContext } from "./app/tabActiveContext";
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, X, LayoutGrid, Menu } from "lucide-react";

import { EmptyState, LoadingState } from "./components/StateViews/StateViews";
import { ErrorBoundary } from "./components/ErrorBoundary";

import AuthGate from "./auth/AuthGate";
import type { AuthSession } from "./auth/authTypes";
import {
  hasRolePermission,
  readUserManagementState,
  roleCeilingFor,
  subscribeToUserManagementChanges,
  type FeaturePermission,
  type RolePermission
} from "./auth/userManagement";
import { hasRequiredSubTabFeature } from "./auth/subTabFeatureGate";
import Sidebar from "./components/Sidebar/Sidebar";
import { logError } from "./data/storage/errorLogger";
import { BootSplashOverlay } from "./components/Sidebar/BootSplashOverlay";
import { IntegrityReportDialog } from "./components/IntegrityReportDialog/IntegrityReportDialog";
import { AnswersLayoutMigrationPrompt } from "./components/AnswersLayoutMigrationPrompt/AnswersLayoutMigrationPrompt";
import {
  runBootIntegrityScan,
  shouldRunBootIntegrityScan,
  type BootIntegrityReport,
} from "./data/integrity/bootIntegrityScan";
import { BAK_RECOVERY_HEALED_EVENT } from "./data/storage/bakRecoveryReport";
import { SIDEBAR_TABS } from "./components/Sidebar/Tabs/tabRegistry";
import { FeedbackWidget } from "./components/FeedbackWidget/FeedbackWidget";
import { NotificationBanner } from "./components/NotificationBanner/NotificationBanner";
import { OutdatedAppBanner } from "./components/OutdatedAppBanner/OutdatedAppBanner";
import { AppVersionBadge } from "./components/AppVersionBadge/AppVersionBadge";
import { RestoreWarningBanner } from "./components/RestoreWarningBanner/RestoreWarningBanner";
import {
  createDailyAdminBackupIfDue,
} from "./data/backup/backupStorage";
import { useQueryClient } from "@tanstack/react-query";
import { monthFoldersQueryOptions } from "./data/query/monthFoldersQuery";
import { useQueryRefreshBridge } from "./data/query/queryRefreshBridge";
import { getLabels } from "./data/labels/labelsStore";
import { useLabels } from "./data/labels/useLabels";
import { useWorkspace } from "./data/workspace/useWorkspace";
import { resetBootProgress } from "./data/workspace/bootProgress";
import { setErrorPageTab } from "./data/storage/errorContext";
import {
  WorkspaceGate,
  WorkspacePicker
} from "./data/workspace/WorkspaceGate";
import { touchTabMountLru } from "./app/tabMountLru";
import { getDirtyTabIds, subscribeToUnsavedWork } from "./app/unsavedWorkRegistry";
import { useWorkspaceNotifications } from "./data/notifications/useWorkspaceNotifications";
import { useSessionActions } from "./auth/SessionActionsContext";
import { usePriorityLock } from "./app/usePriorityLock";
import { restrictToPriorityQueue } from "./app/priorityTabs";
import { PriorityLockContext } from "./data/priorityLock/PriorityLockContext";
import { PriorityBanner } from "./components/PriorityBanner/PriorityBanner";
import { PriorityDuplicatesPrompt } from "./components/PriorityDuplicates/PriorityDuplicatesPrompt";

import "./App.css";

type AppContentProps = {
  session: AuthSession;
};

export function AppContent({ session }: AppContentProps) {
  // Nav 1b: logout moved from the AdminToolbar into the sidebar footer, which
  // renders here rather than in AuthGate.
  const { logout } = useSessionActions();
  const { directoryHandle, status: workspaceStatus } = useWorkspace();
  const labels = useLabels();
  // The app's single broadcast-notification poll. Feeds both the banner below
  // and the sidebar rail's unacknowledged-count badge, so the badge costs no
  // extra workspace read.
  const {
    notifications,
    unacceptedCount: unacceptedNotificationCount,
    reload: reloadNotifications,
  } = useWorkspaceNotifications(session, directoryHandle);
  const queryClient = useQueryClient();
  useQueryRefreshBridge(queryClient);
  const [selectedTabId, setSelectedTabId] = useState("");
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [permissions, setPermissions] = useState<RolePermission[]>(
    () => readUserManagementState().permissions
  );
  // Audit finding 14: needed so the sidebar filter can also check
  // SUB_TAB_FEATURE_MAP (shared with EmployeeWorkspaceTab's own gate) --
  // page-level "view" access on `permissions` alone is not sufficient to
  // predict whether a sub-tab's content will actually render anything.
  const [featurePermissions, setFeaturePermissions] = useState<FeaturePermission[]>(
    () => readUserManagementState().featurePermissions
  );
  const [bakWarning, setBakWarning] = useState<string | null>(null);
  const bakWarningFileRef = useRef<string | null>(null);
  const [autoBackupNotice, setAutoBackupNotice] = useState<string | null>(null);
  const [autoBackupRunning, setAutoBackupRunning] = useState(false);
  const [integrityReport, setIntegrityReport] = useState<BootIntegrityReport | null>(null);
  const autoBackupAttemptKey = `${session.username}:${session.loginAt}:${directoryHandle?.name ?? ""}`;

  // Post-login "data source checklist" (bootProgress.ts) is cleared once per
  // boot session -- a fresh login or a workspace switch -- reusing the same
  // session+workspace identity key as the auto-backup attempt above.
  //
  // useLayoutEffect, NOT useEffect: the landing tab (Population's useMonthLoad,
  // Employee's XrayReferrals) registers its own boot sources from ITS OWN
  // mount effect, and React fires child effects before parent effects within
  // the same commit -- a plain useEffect here would run AFTER that
  // registration and wipe the sources right after they're set. Layout effects
  // are a separate, earlier phase: ALL of them across the whole tree (still
  // child-before-parent among themselves) run before ANY passive effect
  // anywhere in the tree, so this reset still finishes before a descendant's
  // useEffect-based registerBootSources call even though this component is the
  // outermost parent.
  //
  // Doing it during render instead (the "adjusting state when a prop changes"
  // pattern this used to use) was a genuine render-purity violation:
  // resetBootProgress() -> notify() synchronously setStates a DIFFERENT,
  // already-mounted component (BootSplashOverlay), which React rightly warns
  // about and StrictMode's double-render reproduces on sight. An effect is
  // also allowed to run twice, which render is not.
  useLayoutEffect(() => {
    resetBootProgress();
  }, [autoBackupAttemptKey]);

  useEffect(() => {
    return subscribeToUserManagementChanges(() => {
      setPermissions(readUserManagementState().permissions);
      setFeaturePermissions(readUserManagementState().featurePermissions);
    });
  }, []);

  const roleTabs = useMemo(
    () => {
      return SIDEBAR_TABS
        .filter(
          (tab) =>
            tab.allowedRoles.includes(session.role) &&
            hasRolePermission(permissions, session.role, tab.id, "view")
        )
        .map((tab) => {
          if (!tab.subTabs || tab.subTabs.length === 0) return tab;
          // employee-workspace sub-tabs are registered in MANAGED_TABS as "ew/<subId>".
          // Filter to only sub-tabs the current role can view per the permission matrix
          // AND the sub-tab's own code role ceiling -- a sub-tab's ceiling is independent
          // of its parent's and may be narrower (e.g. reports/kpi vs. reports), so it must
          // be checked with the full sub-tab id, not inherited from the parent tab.
          const prefix = tab.id === "employee-workspace" ? "ew/" : `${tab.id}/`;
          const allowedSubTabs = tab.subTabs.filter((sub) => {
            const subTabId = `${prefix}${sub.id}`;
            const ceiling = roleCeilingFor(subTabId);
            if (ceiling && !ceiling.includes(session.role)) return false;
            if (!hasRolePermission(permissions, session.role, subTabId, "view")) return false;
            // Audit finding 14: page-level "view" access is not the whole
            // story for some sub-tabs (e.g. ew/xray-referrals) -- their
            // content additionally requires one of several specific
            // features. Without this check the link would render but its
            // content would be AccessDenied for a role granted "view" here
            // without any of the required features.
            return hasRequiredSubTabFeature(subTabId, session.role, featurePermissions);
          });
          return { ...tab, subTabs: allowedSubTabs };
        });
    },
    [permissions, featurePermissions, session.role]
  );

  // «أولوية قصوى»: a held employee sees only the held import's case queue.
  const priorityLock = usePriorityLock(session.username, session.role, directoryHandle, workspaceStatus === "ready");
  const heldPriority = priorityLock.kind === "none" ? null : priorityLock.priority;
  const isHeld = heldPriority !== null;
  const allowedTabs = useMemo(
    () => (isHeld ? restrictToPriorityQueue(roleTabs) : roleTabs),
    [isHeld, roleTabs]
  );

  useEffect(() => {
    const handler = (e: CustomEvent<{ tabId: string }>) => {
      setSelectedTabId(e.detail.tabId);
    };
    window.addEventListener("app-navigate", handler as EventListener);
    return () => window.removeEventListener("app-navigate", handler as EventListener);
  }, []);

  useEffect(() => {
    const handler = (e: CustomEvent<{ fileName: string; source?: string }>) => {
      // Names the file AND which copy answered. The previous wording said only
      // "recovered from the backup", which told a user nothing they could act on
      // or report — a deployment saw this on every sign-in for every user and
      // could not say which file it was about.
      // Only an admin session repairs (boot integrity scan), so only an admin
      // is told the automatic repair did not clear it; everyone else is told
      // the admin will repair it at their next sign-in.
      const labels = getLabels();
      const template =
        session.role === "admin"
          ? labels.app_bak_recovered_warning_admin
          : labels.app_bak_recovered_warning;
      bakWarningFileRef.current = e.detail.fileName;
      setBakWarning(
        template
          .replace("{fileName}", e.detail.fileName)
          .replace("{source}", e.detail.source ?? ".bak")
      );
    };
    window.addEventListener("data:recovered-from-bak", handler as EventListener);
    return () => window.removeEventListener("data:recovered-from-bak", handler as EventListener);
  }, [session.role]);

  useEffect(() => {
    // The admin boot scan rewrote this file's live copy: the banner about it is
    // stale. Only dismiss the banner that is actually about THIS file.
    const handler = (e: CustomEvent<{ fileName: string }>) => {
      if (bakWarningFileRef.current === e.detail.fileName) {
        bakWarningFileRef.current = null;
        setBakWarning(null);
      }
    };
    window.addEventListener(BAK_RECOVERY_HEALED_EVENT, handler as EventListener);
    return () => window.removeEventListener(BAK_RECOVERY_HEALED_EVENT, handler as EventListener);
  }, []);

  useEffect(() => {
    // Admin boot self-check (owner requirement, 2026-09-09): scan the workspace
    // for damaged and orphaned files, repair what can be repaired, and show the
    // admin exactly what happened.
    //
    // ADMIN ONLY, and deliberately narrower than the auto-backup above, which
    // also runs for managers. This one WRITES REPAIRS to files nobody has
    // opened yet; that is an admin's call to have made on their behalf, not a
    // manager's. Demo mode is excluded because its workspace is in-memory and
    // has nothing real to repair.
    if (
      !directoryHandle ||
      !shouldRunBootIntegrityScan({
        role: session.role,
        mode: session.mode,
        hasWorkspace: true,
        workspaceReady: workspaceStatus === "ready",
      })
    ) return;
    let cancelled = false;
    void (async () => {
      try {
        // `siblingHeal` (admin-only, like the whole scan): rewrite live files
        // that fail integrity from a verified .tmp/.bak, archive the damaged
        // bytes, and log it. Never run from a read path or a non-admin session.
        const report = await runBootIntegrityScan(directoryHandle, {
          siblingHeal: { actor: session.username },
        });
        // Only surfaces when there is something to say — a healthy workspace
        // must not greet an admin with a dialog on every sign-in.
        if (!cancelled && report.hasFindings) setIntegrityReport(report);
      } catch (error) {
        // The self-check must never be able to keep an admin out. runBootIntegrityScan
        // already swallows per-check failures; this is the backstop for anything
        // that escapes it.
        logError(
          "integrity:boot-scan",
          error instanceof Error ? error : new Error(String(error))
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [autoBackupAttemptKey, directoryHandle, session.mode, session.role, session.username, workspaceStatus]);

  useEffect(() => {
    // Auto-backup runs for admin AND manager sessions now -- day-to-day deployments are
    // often manager-led, and requiring an admin login just to get a daily backup meant
    // most real deployments never actually got one. (The backup itself is unchanged --
    // see backupStorage.ts for the due-check/dedupe logic.)
    if (
      (session.role !== "admin" && session.role !== "manager") ||
      session.mode === "demo" ||
      !directoryHandle ||
      workspaceStatus !== "ready"
    ) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) setAutoBackupRunning(true);
    }, 0);
    void (async () => {
      try {
        const months = await queryClient.fetchQuery(monthFoldersQueryOptions(directoryHandle));
        const result = await createDailyAdminBackupIfDue(directoryHandle, months, session.username);
        if (cancelled) return;
        if (result.ok && "skipped" in result) {
          setAutoBackupNotice(null);
        } else if (result.ok) {
          setAutoBackupNotice(getLabels().app_auto_backup_done.replace("{folderName}", result.folderName));
        } else {
          setAutoBackupNotice(getLabels().app_auto_backup_failed.replace("{error}", result.error));
        }
      } catch (error) {
        if (!cancelled) {
          setAutoBackupNotice(
            getLabels().app_auto_backup_failed.replace(
              "{error}",
              error instanceof Error ? error.message : getLabels().app_unknown_error
            )
          );
        }
      } finally {
        if (!cancelled) setAutoBackupRunning(false);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [autoBackupAttemptKey, directoryHandle, session.mode, session.role, session.username, workspaceStatus, queryClient]);

  // A2: when no explicit tab is selected (or the previous selection is no longer
  // allowed), employees land on their workspace rather than whatever tab happens to
  // sort first in allowedTabs. Landing-order preference only -- employee-workspace
  // must still pass the role + permission-matrix filter above to be present at all.
  const defaultTab =
    session.role === "employee"
      ? allowedTabs.find((tab) => tab.id === "employee-workspace") ?? allowedTabs[0]
      : allowedTabs[0];
  const activeTab =
    allowedTabs.find((tab) => tab.id === selectedTabId) ?? defaultTab;

  const activeTabId = activeTab?.id ?? "";
  const tabScrollPositions = useRef(new Map<string, number>());
  // The document no longer scrolls (see App.css `.app-shell` / `.app-workspace`
  // and the `body { overflow: hidden }` in index.css). `window.scrollY` is
  // therefore permanently 0 and `window.scrollTo` a no-op, so per-tab scroll
  // memory has to read and write the real scrollport instead.
  const workspaceRef = useRef<HTMLElement | null>(null);

  // Tell the error log where the user is, so an error logged from anywhere in
  // the tree — including the data layer, which has no React context — is
  // attributed to the page that produced it. See errorContext.ts.
  useEffect(() => {
    if (activeTabId) setErrorPageTab(activeTabId);
  }, [activeTabId]);

  useEffect(() => {
    if (!activeTabId) return;
    const scrollPositions = tabScrollPositions.current;
    const animationFrame = window.requestAnimationFrame(() => {
      const workspace = workspaceRef.current;
      if (workspace) workspace.scrollTop = scrollPositions.get(activeTabId) ?? 0;
    });
    return () => {
      window.cancelAnimationFrame(animationFrame);
      // Deliberately reads the LIVE ref here, not a value captured when the
      // effect ran: this cleanup fires at the moment the user navigates away
      // from activeTabId, and it's the scroll position at THAT moment (after
      // the user has scrolled the tab) that must be remembered.
      // eslint-disable-next-line react-hooks/exhaustive-deps -- see comment above
      scrollPositions.set(activeTabId, workspaceRef.current?.scrollTop ?? 0);
    };
  }, [activeTabId]);

  // Keep only the three most recently used tabs mounted. This preserves the
  // common back-and-forth workflow without retaining every large dataset and
  // hidden DOM tree for the lifetime of the application.
  const [mountedTabIds, setMountedTabIds] = useState<string[]>(
    () => activeTabId ? [activeTabId] : []
  );

  // Bumped whenever a tab reports (or clears) unsaved work, so the LRU effect
  // below re-runs and can re-admit a tab that just became dirty.
  const [unsavedWorkVersion, setUnsavedWorkVersion] = useState(0);
  useEffect(
    () => subscribeToUnsavedWork(() => setUnsavedWorkVersion((version) => version + 1)),
    []
  );

  useEffect(() => {
    const allowedIds = new Set(allowedTabs.map((tab) => tab.id));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the LRU changes in response to navigation and access changes
    setMountedTabIds((current) =>
      // A tab holding work that lives only in component state must not be
      // evicted: unmounting it destroys the work with no dialog and no trace.
      touchTabMountLru(current, activeTabId, allowedIds, undefined, getDirtyTabIds())
    );
    // unsavedWorkVersion is the invalidation signal for the getDirtyTabIds()
    // read above — it is not otherwise referenced in the effect body.
  }, [activeTabId, allowedTabs, unsavedWorkVersion]);

  useEffect(() => {
    if (!isMobileSidebarOpen) return;
    // Same reason as ModalPortal's lock: the body no longer scrolls, so
    // locking it would be a no-op and the page would scroll behind the open
    // drawer. workspaceRef is the scrollport (see the per-tab scroll effect).
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const previousOverflow = workspace.style.overflow;
    workspace.style.overflow = "hidden";
    return () => {
      workspace.style.overflow = previousOverflow;
    };
  }, [isMobileSidebarOpen]);

  function toggleSidebar(): void {
    setIsSidebarCollapsed((current) => !current);
  }

  return (
    <>
      {/* VIS-01: rendered in flow after the sticky AdminToolbar (never fixed
          over it) so the toolbar — including logout — stays clickable. */}
      {session.mode === "demo" && (
        <div role="status" dir="rtl" className="app-demo-banner">
          {labels.app_demo_banner}
        </div>
      )}
      {/* An interrupted restore leaves 5-system/restore.inprogress.json behind.
          Nothing used to read it, so a half-restored workspace was
          indistinguishable from a healthy one — this banner is that read side. */}
      {/* A copy older than the workspace minimum cannot save; see appVersionGate.ts. */}
      <OutdatedAppBanner />
      <AppVersionBadge />
      <RestoreWarningBanner directoryHandle={directoryHandle} />
      <NotificationBanner
        session={session}
        directoryHandle={directoryHandle}
        notifications={notifications}
        onReload={reloadNotifications}
      />
      <main
        className={`app-shell ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}
        dir="rtl"
      >
      {isMobileSidebarOpen && (
        <button
          type="button"
          className="app-mobile-nav-backdrop"
          onClick={() => setIsMobileSidebarOpen(false)}
          aria-hidden="true"
          tabIndex={-1}
        />
      )}
      {bakWarning && (
        <div className="app-bak-warning">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><AlertTriangle size={16} /> {bakWarning}</span>
          <button
            onClick={() => setBakWarning(null)}
            className="app-bak-warning-close"
            aria-label={labels.app_close_aria}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {integrityReport && (
        <IntegrityReportDialog
          report={integrityReport}
          onDismiss={() => setIntegrityReport(null)}
        />
      )}
      {/* Admin-only offer to migrate months' answers to the per-assignee layout
          (spec 2026-10-13 §6). Waits while the boot integrity report is open. */}
      <AnswersLayoutMigrationPrompt
        session={session}
        directoryHandle={directoryHandle}
        workspaceReady={workspaceStatus === "ready"}
        holdWhile={integrityReport !== null}
      />
      {(autoBackupNotice || autoBackupRunning) && (
        <div className="app-backup-toast" role="status" dir="rtl">
          <span>{autoBackupRunning ? labels.app_auto_backup_running : autoBackupNotice}</span>
          {!autoBackupRunning && (
            <button type="button" onClick={() => setAutoBackupNotice(null)} aria-label={labels.app_close_aria}>
              <X size={16} />
            </button>
          )}
        </div>
      )}
      <Sidebar
        tabs={allowedTabs}
        activeTabId={activeTabId}
        isCollapsed={isSidebarCollapsed}
        isMobileOpen={isMobileSidebarOpen}
        session={session}
        onLogout={logout}
        notificationCount={unacceptedNotificationCount}
        hideMonthSelector={isHeld}
        onTabSelect={(tabId) => {
          setSelectedTabId(tabId);
          setIsMobileSidebarOpen(false);
        }}
        onToggleCollapse={toggleSidebar}
        onMobileClose={() => setIsMobileSidebarOpen(false)}
      />

      <section
        ref={workspaceRef}
        className="app-workspace"
        aria-label={labels.app_workspace_aria}
        aria-hidden={isMobileSidebarOpen || undefined}
        inert={isMobileSidebarOpen || undefined}
      >
        <button
          type="button"
          className="app-mobile-nav-button"
          onClick={() => setIsMobileSidebarOpen(true)}
          aria-label={labels.app_mobile_nav_aria}
          aria-expanded={isMobileSidebarOpen}
          aria-controls="app-sidebar"
        >
          <Menu size={20} aria-hidden />
          <span>{labels.app_mobile_nav_label}</span>
        </button>
        {priorityLock.kind !== "none" && <PriorityBanner state={priorityLock} />}
        {directoryHandle && session.role === "admin" && session.mode !== "demo" && workspaceStatus === "ready" && (
          <PriorityDuplicatesPrompt directoryHandle={directoryHandle} actor={session.username} />
        )}
        {allowedTabs.length === 0 && <NoAvailableTabs role={session.role} />}
        {/* Post-login checklist overlay: covers only the tab-content area (not
            the sidebar/toolbar chrome above/around it) while the landing tab's
            own registered boot sources are still loading. Children are ALWAYS
            mounted underneath -- this is a purely visual overlay, not a gate --
            so every tab's own effects (including the boot-source registration
            they self-report) run on schedule whether or not the checklist is
            still showing. `bootSessionKey` is the same session+workspace
            identity used for the reset above -- it is what tells the overlay a
            genuinely new boot session has begun, so the checklist shows exactly
            once per session and a later tab registering its own sources
            mid-session can never bring it back. It is deliberately NOT a React
            `key`: that would remount every child on a session change. */}
        <PriorityLockContext.Provider value={heldPriority}>
        <BootSplashOverlay bootSessionKey={autoBackupAttemptKey}>
          {allowedTabs.map((tab) =>
            mountedTabIds.includes(tab.id) ? (
              <div
                key={tab.id}
                hidden={tab.id !== activeTabId}
                aria-hidden={tab.id !== activeTabId}
              >
                {/* Per-tab boundary: a crash in one tab shows its own recovery UI
                    without unmounting the shell or the other mounted tabs. The root
                    boundary in main.tsx remains as the last-resort catch-all.
                    Suspense is created fresh per tab.id inside this .map(), so each
                    mounted tab (mountedTabIds can hold up to 3 at once) gets its own
                    independent boundary -- one tab's pending lazy chunk can never
                    blank an already-loaded sibling tab that's also mounted-hidden. */}
                <ErrorBoundary>
                  <Suspense fallback={<LoadingState label={labels.app_tab_loading} />}>
                    <TabActiveContext.Provider value={tab.id === activeTabId}>
                      <tab.TabComponent />
                    </TabActiveContext.Provider>
                  </Suspense>
                </ErrorBoundary>
              </div>
            ) : null
          )}
        </BootSplashOverlay>
        </PriorityLockContext.Provider>
      </section>

      <FeedbackWidget />
      </main>
    </>
  );
}

function NoAvailableTabs({ role }: { role: AuthSession["role"] }) {
  const labels = useLabels();
  return (
    <div className="tab-blank" dir="rtl">
      <EmptyState
        icon={<LayoutGrid />}
        title={labels.app_no_tabs_title}
        description={
          <>
            {labels.app_no_tabs_desc_prefix} <strong>{role}</strong>
          </>
        }
      />
    </div>
  );
}

function App() {
  return (
    <WorkspacePicker>
      <AuthGate>
        {(session) => (
          <WorkspaceGate session={session}>
            {/* key on role so switching the admin role-preview remounts the app,
                forcing components that read the session once at mount to re-read it. */}
            <AppContent key={session.role} session={session} />
          </WorkspaceGate>
        )}
      </AuthGate>
    </WorkspacePicker>
  );
}

export default App;
