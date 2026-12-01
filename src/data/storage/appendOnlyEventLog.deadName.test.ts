import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDirectory } from "./memoryDirectory";
import type { DirectoryHandleLike } from "./fileSystemAccess";
import {
  __resetAppendOnlyEventLogMemosForTests,
  appendEventSegment,
  buildSegmentBaseName,
  readEventSegmentDelta,
  segmentFileNameForSeq,
} from "./appendOnlyEventLog";
import { buildAnswerEventLogConfig } from "../answers/answerEventStore";
import { createDeadline } from "./operationDeadline";

type Ev = { eventId: string; eventAt: string };
const writer = { deviceId: "dev00001", sessionId: "sess0001", stable: true } as const;
const config = buildAnswerEventLogConfig(0);
const base = buildSegmentBaseName(writer, config.segmentSuffix, config.baseNamePrefix);
const deadName = segmentFileNameForSeq(base, 0, config.segmentSuffix);

function notFound(): Error {
  const err = new Error("A requested file or directory could not be found");
  err.name = "NotFoundError";
  return err;
}

/**
 * A share where ONE file name can never be opened or created — the field
 * failure of 2026-10-18..20 ("NotFoundError persisted after 9 attempts" on
 * the same segment name 2,797 times). Every other name behaves normally.
 */
function withDeadName(dir: DirectoryHandleLike, dead: string): DirectoryHandleLike {
  const wrapDir = (d: DirectoryHandleLike): DirectoryHandleLike =>
    new Proxy(d, {
      get(target, prop, recv) {
        if (prop === "getDirectoryHandle") {
          return async (name: string, opts?: { create?: boolean }) =>
            wrapDir(await target.getDirectoryHandle(name, opts));
        }
        if (prop === "getFileHandle") {
          return async (name: string, opts?: { create?: boolean }) => {
            if (name === dead) throw notFound();
            return target.getFileHandle(name, opts);
          };
        }
        return Reflect.get(target, prop, recv);
      },
    });
  return wrapDir(dir);
}

async function readAll(dir: DirectoryHandleLike): Promise<{ events: Ev[]; segmentNames: string[] }> {
  const delta = await readEventSegmentDelta<Ev>(dir, {}, config);
  return { events: delta.events, segmentNames: [...delta.segmentNames].sort() };
}

describe("a segment name the share refuses to create", () => {
  beforeEach(() => {
    __resetAppendOnlyEventLogMemosForTests();
  });

  it("rotates to the next segment instead of failing every save on that name", async () => {
    const root = createMemoryDirectory("dead-name") as unknown as DirectoryHandleLike;
    const share = withDeadName(root, deadName);

    await appendEventSegment<Ev>(share, [{ eventId: "a", eventAt: "2026-10-18T07:01:45.000Z" }], writer, config, {
      deadline: createDeadline(500, "test"),
    });

    const { events, segmentNames } = await readAll(root);
    expect(events.map((e) => e.eventId)).toEqual(["a"]);
    expect(segmentNames).toEqual([segmentFileNameForSeq(base, 1, config.segmentSuffix)]);
  }, 20_000);

  it("keeps landing later saves in the rotated segment, never back on the dead name", async () => {
    const root = createMemoryDirectory("dead-name-later") as unknown as DirectoryHandleLike;
    const share = withDeadName(root, deadName);

    await appendEventSegment<Ev>(share, [{ eventId: "a", eventAt: "2026-10-18T07:01:45.000Z" }], writer, config, {
      deadline: createDeadline(500, "test"),
    });
    await appendEventSegment<Ev>(share, [{ eventId: "b", eventAt: "2026-10-18T07:02:45.000Z" }], writer, config, {
      deadline: createDeadline(500, "test"),
    });

    const { events, segmentNames } = await readAll(root);
    expect(events.map((e) => e.eventId).sort()).toEqual(["a", "b"]);
    expect(segmentNames).toEqual([segmentFileNameForSeq(base, 1, config.segmentSuffix)]);
  }, 20_000);

  it("still fails when the rotated name is refused too — nothing is silently dropped", async () => {
    const root = createMemoryDirectory("dead-dir") as unknown as DirectoryHandleLike;
    const deadEverywhere = new Proxy(root, {
      get(target, prop, recv) {
        if (prop === "getDirectoryHandle") {
          return async (name: string, opts?: { create?: boolean }) => {
            const events = await target.getDirectoryHandle(name, opts);
            return new Proxy(events, {
              get(t, p, r) {
                if (p === "getFileHandle") return async () => { throw notFound(); };
                return Reflect.get(t, p, r);
              },
            });
          };
        }
        return Reflect.get(target, prop, recv);
      },
    }) as DirectoryHandleLike;

    await expect(
      appendEventSegment<Ev>(deadEverywhere, [{ eventId: "a", eventAt: "2026-10-18T07:01:45.000Z" }], writer, config, {
        deadline: createDeadline(500, "test"),
      })
    ).rejects.toMatchObject({ name: "NotFoundError" });
  }, 30_000);
});
