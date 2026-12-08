import { describe, expect, it } from "vitest";
import type { ItemAnswer } from "../../../../../../data/answers/answerTypes";
import { submittedCaseIds } from "./answeredCases";

const answer = (xrayImageId: string, answeredBy: string, status: ItemAnswer["status"]) =>
  ({ xrayImageId, answeredBy, status }) as ItemAnswer;

describe("submittedCaseIds", () => {
  const assignees = new Map([["a", "alice"], ["b", "alice"], ["c", "bob"]]);
  const answers = new Map<string, ItemAnswer>([
    ["a::alice", answer("a", "alice", "submitted")],
    ["b::alice", answer("b", "alice", "draft")],
    ["c::alice", answer("c", "alice", "submitted")],
  ]);

  it("returns only cases whose CURRENT assignee submitted an answer", () => {
    expect(submittedCaseIds(["a", "b", "c", "missing"], (id) => assignees.get(id), answers)).toEqual(["a"]);
  });

  it("skips an on-hold («لا يوجد صورة») answer", () => {
    const isOnHold = (a: ItemAnswer) => a.xrayImageId === "a";
    expect(submittedCaseIds(["a", "b", "c"], (id) => assignees.get(id), answers, isOnHold)).toEqual([]);
  });
});
