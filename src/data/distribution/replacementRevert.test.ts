// Undoing an approved replacement whose original the employee had already
// answered (field report 2026-12-01). `replaced` used to be terminal: once a
// case was retired, nothing could bring it back, so the answer stayed
// stranded on a case nobody could see, reopen or reassign.
import { describe, expect, it } from "vitest";

import type { PreparedPopulationRow } from "../population/populationTypes";
import { foldDistributionEvents } from "./distributionDerivation";
import {
  buildAssignEvent,
  buildReplacedEvent,
  buildReplacementRevertEvents,
  deriveCurrentDistribution,
  READER_EVENT_SCHEMA_VERSION,
} from "./distributionLog";
import type { DistributionEvent, DistributionLog } from "./distributionTypes";

const row = (id: string) => ({ xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" }) as unknown as PreparedPopulationRow;
const ROWS = [row("X"), row("Y")];
const log = (events: DistributionEvent[]): DistributionLog => ({ monthFolderName: "5-May-2026", revision: 1, events });

function replacedXbyY(): DistributionEvent[] {
  return [
    buildAssignEvent({ xrayImageId: "X", assignedTo: "emp1", eventBy: "admin" }),
    buildAssignEvent({ xrayImageId: "Y", assignedTo: "emp1", eventBy: "sup" }),
    buildReplacedEvent({ xrayImageId: "X", assignedTo: "emp1", replacedById: "Y", eventBy: "sup" }),
  ];
}

const byId = (events: DistributionEvent[]) =>
  new Map(deriveCurrentDistribution(log(events), ROWS).entries.map((e) => [e.xrayImageId, e]));

describe("replacement revert", () => {
  it("returns the original to its assignee as pending and retires the replacement in its place", () => {
    const revert = buildReplacementRevertEvents({ originalId: "X", replacementId: "Y", assignedTo: "emp1", eventBy: "admin", notes: "n" });
    const entries = byId([...replacedXbyY(), ...revert]);
    expect(entries.get("X")).toMatchObject({ status: "pending", assignedTo: "emp1", replacedById: null });
    expect(entries.get("Y")).toMatchObject({ status: "replaced", replacedById: "X" });
  });

  it("is dropped on a case that is not replaced, leaving it unchanged", () => {
    const [revertX] = buildReplacementRevertEvents({ originalId: "X", replacementId: "Y", assignedTo: "emp1", eventBy: "admin", notes: "n" });
    const entries = byId([buildAssignEvent({ xrayImageId: "X", assignedTo: "emp1", eventBy: "admin" }), revertX!]);
    expect(entries.get("X")).toMatchObject({ status: "pending", assignedTo: "emp1" });
  });

  it("is invisible to a reader that predates it: both events are dropped and the month reads as before", () => {
    const events = [...replacedXbyY(), ...buildReplacementRevertEvents({ originalId: "X", replacementId: "Y", assignedTo: "emp1", eventBy: "admin", notes: "n" })];
    const oldReader = foldDistributionEvents(events, ROWS, 1);
    const entries = new Map(oldReader.entries.map((e) => [e.xrayImageId, e]));
    expect(entries.get("X")?.status).toBe("replaced");
    expect(entries.get("Y")?.status).toBe("pending");
    expect(READER_EVENT_SCHEMA_VERSION).toBeGreaterThan(1);
  });
});
