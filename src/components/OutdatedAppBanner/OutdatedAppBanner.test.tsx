/* @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import { OutdatedAppBanner } from "./OutdatedAppBanner";
import { RUNNING_APP_VERSION, setAppVersionGate } from "../../data/storage/appVersionGate";
import { DEFAULT_LABELS } from "../../data/labels/labelsStore";

const aboveRunning = `${Number(RUNNING_APP_VERSION.split(".")[0]) + 1}.0.0`;

afterEach(() => {
  cleanup();
  setAppVersionGate({ minVersion: null, exempt: false });
});

describe("OutdatedAppBanner", () => {
  it("renders nothing while this copy meets the minimum", () => {
    setAppVersionGate({ minVersion: RUNNING_APP_VERSION, exempt: false });
    const { container } = render(<OutdatedAppBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows both versions, with no way to dismiss it, once the copy is outdated", () => {
    render(<OutdatedAppBanner />);
    act(() => setAppVersionGate({ minVersion: aboveRunning, exempt: false }));

    const banner = screen.getByRole("alert");
    expect(banner.textContent).toContain(`v${RUNNING_APP_VERSION}`);
    expect(banner.textContent).toContain(`v${aboveRunning}`);
    expect(banner.textContent).not.toContain(DEFAULT_LABELS.app_outdated_banner_exempt);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("tells an exempt admin they can still save", () => {
    setAppVersionGate({ minVersion: aboveRunning, exempt: true });
    render(<OutdatedAppBanner />);
    expect(screen.getByRole("alert").textContent).toContain(
      DEFAULT_LABELS.app_outdated_banner_exempt
    );
  });
});
