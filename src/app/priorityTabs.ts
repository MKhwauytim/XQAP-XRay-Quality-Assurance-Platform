import type { SidebarTabDefinition } from "../components/Sidebar/Tabs/tabTypes";

export const PRIORITY_TAB_ID = "employee-workspace";
export const PRIORITY_SUB_TAB_ID = "xray-referrals";

/**
 * The tabs a «أولوية قصوى» hold leaves: only the employee workspace's case
 * queue, and only if the account could already see it.
 */
export function restrictToPriorityQueue(tabs: readonly SidebarTabDefinition[]): SidebarTabDefinition[] {
  return tabs
    .filter((tab) => tab.id === PRIORITY_TAB_ID)
    .map((tab) => ({ ...tab, subTabs: (tab.subTabs ?? []).filter((sub) => sub.id === PRIORITY_SUB_TAB_ID) }))
    .filter((tab) => tab.subTabs.length > 0);
}
