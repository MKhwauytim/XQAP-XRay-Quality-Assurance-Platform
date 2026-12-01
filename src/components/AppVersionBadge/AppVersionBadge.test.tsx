/* @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { AppVersionBadge } from "./AppVersionBadge";
import { RUNNING_APP_VERSION } from "../../data/storage/appVersionGate";

afterEach(cleanup);

describe("AppVersionBadge", () => {
  it("shows the running version, so a stale copy is visible at a glance", () => {
    render(<AppVersionBadge />);
    expect(screen.getByTestId("app-version-badge").textContent).toContain(`v${RUNNING_APP_VERSION}`);
  });
});
