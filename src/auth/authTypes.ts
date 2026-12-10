import type { PasswordHashRecord } from "./passwordCrypto";

export type AuthRole = "guest" | "employee" | "supervisor" | "manager" | "admin";

/**
 * «أولوية قصوى» (owner, 2026-12-09): the account is held to one exceptional
 * file's cases until every one assigned to it has a submitted answer, or an
 * admin sets the account back to «نشط». Absent means an ordinary account.
 * `importId`/`fileName` name the file the admin pressed the button on; `cases`
 * lists that file's cases as `importId::originalXrayImageId` — including ones
 * an earlier import attached — so the hold covers exactly the file.
 */
/**
 * A copy of a held case in another month or import, handed to the held employee
 * so they inspect it once: their answer to the held case is written here too.
 */
export type PriorityLink = {
  assignee: string;
  /** `importId::originalXrayImageId` of the held case. */
  caseKey: string;
  folder: string;
  xrayImageId: string;
};

export type UserPriority = {
  importId: string;
  fileName: string;
  setBy: string;
  setAt: string;
  cases: string[];
  links?: PriorityLink[];
  /** When an admin settled (or found no) copies of these cases elsewhere. Absent: not yet reviewed. */
  duplicatesCheckedAt?: string;
  /** What that review did, so the admin can see it afterwards. */
  duplicatesResult?: { copied: number; pulled: number; skipped: number };
};

export type LoginUser = {
  username: string;
  displayName: string;
  role: AuthRole;
  passwordHash: PasswordHashRecord;
  isActive: boolean;
};

export type PublicLoginUser = {
  username: string;
  displayName: string;
};

export type AuthSession = {
  role: AuthRole;
  username: string;
  loginAt: string;
  /** "demo" = read-only, in-memory preview session (the built-in viewer account). */
  mode?: "demo";
};

export type MessageType = "ok" | "bad" | "";