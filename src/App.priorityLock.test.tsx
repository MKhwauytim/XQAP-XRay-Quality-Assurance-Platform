/* @vitest-environment jsdom */
// «أولوية قصوى»: a held employee's shell shows only the case queue and no month
// picker — including before the progress read answers (fail-closed), so the
// full app never flashes up first. The admin is never held.
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { AuthRole, AuthSession, UserPriority } from "./auth/authTypes";

const roster = vi.hoisted(() => ({ users: [] as { username: string; priority?: UserPriority }[] }));

vi.mock("./components/Sidebar/Tabs/tabRegistry", () => ({
  SIDEBAR_TABS: [
    {
      id: "population",
      label: "population",
      order: 10,
      allowedRoles: ["employee", "admin"] as AuthRole[],
      TabComponent: () => <div>POP-TAB-CONTENT</div>,
      subTabs: [{ id: "process", label: "process" }],
    },
    {
      id: "employee-workspace",
      label: "employee-workspace",
      order: 15,
      allowedRoles: ["employee", "admin"] as AuthRole[],
      TabComponent: () => <div>EW-TAB-CONTENT</div>,
      subTabs: [
        { id: "xray-referrals", label: "referrals" },
        { id: "xray-results", label: "results" },
      ],
    },
  ],
}));

vi.mock("./components/Sidebar/Sidebar", () => ({
  default: ({ tabs, hideMonthSelector }: { tabs: { id: string; subTabs?: { id: string }[] }[]; hideMonthSelector?: boolean }) => (
    <nav data-testid="sidebar" data-hide-month={String(Boolean(hideMonthSelector))}>
      {tabs.map((tab) => (
        <span key={tab.id} data-testid={`nav-${tab.id}`} data-subtabs={(tab.subTabs ?? []).map((s) => s.id).join(",")} />
      ))}
    </nav>
  ),
}));

vi.mock("./components/FeedbackWidget/FeedbackWidget", () => ({ FeedbackWidget: () => null }));
vi.mock("./components/NotificationBanner/NotificationBanner", () => ({ NotificationBanner: () => null }));

vi.mock("./auth/userManagement", () => ({
  hasRolePermission: () => true,
  hasFeature: () => true,
  readUserManagementState: () => ({ permissions: [], users: roster.users }),
  roleCeilingFor: () => undefined,
  subscribeToUserManagementChanges: () => () => {},
}));

vi.mock("./data/workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: null, status: "not_selected" }),
}));

vi.mock("./data/backup/backupStorage", () => ({
  createDailyAdminBackupIfDue: async () => ({ ok: true, skipped: true }),
}));

import { AppContent } from "./App";

const PRIORITY: UserPriority = {
  importId: "adh-1",
  fileName: "day2.xlsx",
  setBy: "admin",
  setAt: "2026-12-09T10:00:00.000Z",
  cases: ["adh-1::XR-1"],
};

function renderAs(username: string, role: AuthRole) {
  const session: AuthSession = { username, role, loginAt: new Date().toISOString() };
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AppContent session={session} />
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  roster.users = [];
});

describe("App «أولوية قصوى» hold", () => {
  test("a held employee sees only the case queue, no month picker, and the banner", () => {
    roster.users = [{ username: "emp", priority: PRIORITY }];
    renderAs("emp", "employee");

    expect(screen.queryByTestId("nav-population")).not.toBeInTheDocument();
    expect(screen.getByTestId("nav-employee-workspace").dataset.subtabs).toBe("xray-referrals");
    expect(screen.getByTestId("sidebar").dataset.hideMonth).toBe("true");
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("day2.xlsx");
    expect(screen.getByText("EW-TAB-CONTENT")).toBeInTheDocument();
  });

  test("an employee without a priority keeps every tab and the month picker", () => {
    roster.users = [{ username: "emp" }];
    renderAs("emp", "employee");

    expect(screen.getByTestId("nav-population")).toBeInTheDocument();
    expect(screen.getByTestId("nav-employee-workspace").dataset.subtabs).toBe("xray-referrals,xray-results");
    expect(screen.getByTestId("sidebar").dataset.hideMonth).toBe("false");
  });

  test("the admin is never held, even with a priority on record", () => {
    roster.users = [{ username: "admin", priority: PRIORITY }];
    renderAs("admin", "admin");

    expect(screen.getByTestId("nav-population")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar").dataset.hideMonth).toBe("false");
  });
});
