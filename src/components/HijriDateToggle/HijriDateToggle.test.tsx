/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import HijriDateToggle from "./HijriDateToggle";
import { useHijriDates } from "../../data/preferences/useHijriDates";
import { __resetHijriDatesCacheForTests, getHijriDates, setHijriDates } from "../../data/preferences/hijriDateStore";

function Probe() {
  return <span data-testid="probe">{useHijriDates() ? "hijri" : "gregorian"}</span>;
}

describe("HijriDateToggle", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetHijriDatesCacheForTests();
  });
  afterEach(cleanup);

  it("starts on Gregorian", () => {
    render(<HijriDateToggle />);
    expect(screen.getByRole("button", { name: "ميلادي" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "هجري" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("switches every subscribed view to Hijri and back", () => {
    render(<><HijriDateToggle /><Probe /></>);
    fireEvent.click(screen.getByRole("button", { name: "هجري" }));
    expect(getHijriDates()).toBe(true);
    expect(screen.getByTestId("probe").textContent).toBe("hijri");
    fireEvent.click(screen.getByRole("button", { name: "ميلادي" }));
    expect(screen.getByTestId("probe").textContent).toBe("gregorian");
  });

  it("follows a change made elsewhere", () => {
    render(<HijriDateToggle />);
    act(() => setHijriDates(true));
    expect(screen.getByRole("button", { name: "هجري" }).getAttribute("aria-pressed")).toBe("true");
  });
});
