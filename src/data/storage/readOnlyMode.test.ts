import { afterEach, describe, expect, it } from "vitest";
import { OutdatedAppError, RUNNING_APP_VERSION, setAppVersionGate } from "./appVersionGate";
import {
  assertWritableMode,
  ReadOnlyModeError,
  setReadOnlyMode,
} from "./readOnlyMode";

describe("assertWritableMode", () => {
  afterEach(() => {
    setReadOnlyMode(false);
    setAppVersionGate({ minVersion: null, exempt: false });
  });

  it("allows mutations in writable mode", () => {
    setReadOnlyMode(false);
    expect(() => assertWritableMode()).not.toThrow();
  });

  it("throws a typed error instead of silently succeeding in read-only mode", () => {
    setReadOnlyMode(true);
    expect(() => assertWritableMode()).toThrow(ReadOnlyModeError);

    try {
      assertWritableMode();
    } catch (error) {
      expect(error).toMatchObject({ code: "read_only" });
    }
  });

  it("throws OutdatedAppError when this copy is older than the workspace minimum", () => {
    const [major] = RUNNING_APP_VERSION.split(".");
    setAppVersionGate({ minVersion: `${Number(major) + 1}.0.0`, exempt: false });
    expect(() => assertWritableMode()).toThrow(OutdatedAppError);
  });

  it("lets an exempt (admin/demo) session write even when outdated", () => {
    const [major] = RUNNING_APP_VERSION.split(".");
    setAppVersionGate({ minVersion: `${Number(major) + 1}.0.0`, exempt: true });
    expect(() => assertWritableMode()).not.toThrow();
  });

  it("keeps read-only mode independent of the version gate", () => {
    setAppVersionGate({ minVersion: null, exempt: true });
    setReadOnlyMode(true);
    expect(() => assertWritableMode()).toThrow(ReadOnlyModeError);
  });
});
