import { afterEach, describe, expect, it } from "vitest";

import {
  compareVersions,
  getAppVersionGateState,
  isAppOutdated,
  isAppWriteBlocked,
  OutdatedAppError,
  RUNNING_APP_VERSION,
  setAppVersionGate,
  subscribeToAppVersionGate,
} from "./appVersionGate";
import { errorCodeOf } from "./errorCodes";
import { DEFAULT_LABELS } from "../labels/labelsStore";

/** A version strictly above whatever build is running the tests. */
function aboveRunning(): string {
  const [major] = RUNNING_APP_VERSION.split(".");
  return `${Number(major) + 1}.0.0`;
}

afterEach(() => setAppVersionGate({ minVersion: null, exempt: false }));

describe("compareVersions", () => {
  it.each([
    ["161.10.0", "161.9.0", 1],
    ["161.9.0", "161.10.0", -1],
    ["161.2.0", "161.2.0", 0],
    ["161.2", "161.2.0", 0],
    ["v161.2.0", "161.2.0", 0],
    ["162.0.0", "161.99.99", 1],
    ["1.0.0", "10.0.0", -1],
    [" 161.2.0 ", "161.2.0", 0],
  ])("compareVersions(%s, %s) = %i", (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  it.each([
    ["", "161.2.0"],
    ["161.2.0", "abc"],
    ["161..2", "161.2.0"],
    ["161.2.0-beta", "161.2.0"],
    ["161.2.0", "-1.0.0"],
  ])("returns null for unparsable input (%s, %s)", (a, b) => {
    expect(compareVersions(a, b)).toBeNull();
  });
});

describe("app version gate", () => {
  it("is open when no minimum is set", () => {
    expect(isAppOutdated()).toBe(false);
    expect(isAppWriteBlocked()).toBe(false);
  });

  it("is open when the running version meets the minimum", () => {
    setAppVersionGate({ minVersion: RUNNING_APP_VERSION, exempt: false });
    expect(isAppOutdated()).toBe(false);
  });

  it("blocks writes when the running version is below the minimum", () => {
    setAppVersionGate({ minVersion: aboveRunning(), exempt: false });
    expect(isAppOutdated()).toBe(true);
    expect(isAppWriteBlocked()).toBe(true);
  });

  it("reports an exempt (admin/demo) session as outdated but never write-blocked", () => {
    setAppVersionGate({ minVersion: aboveRunning(), exempt: true });
    expect(isAppOutdated()).toBe(true);
    expect(isAppWriteBlocked()).toBe(false);
  });

  it("fails open on an unparsable minimum", () => {
    setAppVersionGate({ minVersion: "not-a-version", exempt: false });
    expect(isAppOutdated()).toBe(false);
  });

  it("updates only the fields it is given", () => {
    setAppVersionGate({ minVersion: aboveRunning(), exempt: false });
    setAppVersionGate({ exempt: true });
    expect(getAppVersionGateState()).toMatchObject({ minVersion: aboveRunning(), exempt: true });
  });

  it("notifies subscribers on a change and not on a no-op", () => {
    let calls = 0;
    const unsubscribe = subscribeToAppVersionGate(() => {
      calls += 1;
    });
    setAppVersionGate({ minVersion: aboveRunning() });
    setAppVersionGate({ minVersion: aboveRunning() });
    unsubscribe();
    setAppVersionGate({ minVersion: null });
    expect(calls).toBe(1);
  });
});

describe("OutdatedAppError", () => {
  it("carries the Arabic update message and its own error code", () => {
    const error = new OutdatedAppError();
    expect(error.message).toBe(DEFAULT_LABELS.err_io_040_app_outdated);
    expect(error.message).toContain("حدّث التطبيق");
    expect(errorCodeOf(error)).toBe("XQ-IO-040");
    expect(error.code).toBe("app_outdated");
  });
});
