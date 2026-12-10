import { createContext, useContext } from "react";
import type { UserPriority } from "../../auth/authTypes";

/** The file an employee is held to, or null when the account is not held. */
export const PriorityLockContext = createContext<UserPriority | null>(null);

export function useHeldPriority(): UserPriority | null {
  return useContext(PriorityLockContext);
}
