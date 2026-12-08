import { afterEach, expect, test } from "vitest";
import {
  createEmptyUserManagementState,
  userDisplayName,
  writeUserManagementState,
} from "./userManagement";

afterEach(() => writeUserManagementState(createEmptyUserManagementState(), false));

test("a known user shows their Arabic display name", () => {
  writeUserManagementState(createEmptyUserManagementState(), false);
  expect(userDisplayName("jalgahamdi")).toBe("جميلة الغامدي");
});

test("an unknown value falls back to itself, and blank stays blank", () => {
  writeUserManagementState(createEmptyUserManagementState(), false);
  expect(userDisplayName("deleted-account")).toBe("deleted-account");
  expect(userDisplayName(null)).toBe("");
  expect(userDisplayName("  ")).toBe("");
});
