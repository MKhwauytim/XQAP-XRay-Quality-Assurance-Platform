import { describe, expect, it } from "vitest";
import type { SidebarTabDefinition } from "../components/Sidebar/Tabs/tabTypes";
import { restrictToPriorityQueue } from "./priorityTabs";

function tab(id: string, subIds: string[] = []): SidebarTabDefinition {
  return { id, subTabs: subIds.map((subId) => ({ id: subId })) } as unknown as SidebarTabDefinition;
}

describe("restrictToPriorityQueue", () => {
  it("keeps only the workspace's case queue", () => {
    const result = restrictToPriorityQueue([
      tab("population", ["process"]),
      tab("employee-workspace", ["xray-referrals", "xray-results"]),
      tab("settings"),
    ]);
    expect(result.map((t) => t.id)).toEqual(["employee-workspace"]);
    expect(result[0].subTabs?.map((s) => s.id)).toEqual(["xray-referrals"]);
  });

  it("leaves nothing when the account cannot see the queue", () => {
    expect(restrictToPriorityQueue([tab("employee-workspace", ["xray-results"]), tab("reports")])).toEqual([]);
  });
});
