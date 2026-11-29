import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type SyntheticEvent
} from "react";

import "./AuthGate.css";

import { useFocusTrap } from "../hooks/useFocusTrap";
import { AdminToolbar } from "./AdminToolbar";
import { FeedbackUnreadProvider } from "../data/feedback/FeedbackUnreadProvider";
import {
  ADMIN_SHORTCUT_KEYS,
  BOOTSTRAP_ADMIN_USERNAME,
  DEMO_USERNAME
} from "./authConfig";

import {
  clearSession,
  readPreviewRole,
  readRealSession,
  setPreviewRole,
  writeSession
} from "./authSession";
import {
  configureAuthActivityLogWorkspace,
  endAuthActivitySession,
  recordAuthActivityHeartbeat,
} from "./authActivityLog";
import type { AuthRole, AuthSession, MessageType } from "./authTypes";
import {
  createPasswordHash,
  needsRehash
} from "./passwordCrypto";
import { verifyPasswordWithLayoutFallback } from "./keyboardLayout";
import {
  clearLastLoginUsername,
  readLastLoginUsername,
  writeLastLoginUsername
} from "./loginPersistence";
import {
  getManagedLoginUsers,
  normalizeUsername,
  persistUserPasswordHash,
  readAdminAccount,
  readUserManagementState,
  resolveAdminPasswordHash,
  subscribeToUserManagementChanges,
  type ManagedLoginUser
} from "./userManagement";
import { ORGANIZATION_PATH_TEXT, ZATCA_LOGO_URL } from "../branding/organization";
import { setAppVersionGate } from "../data/storage/appVersionGate";
import { DEMO_WORKSPACE_NAME } from "../data/workspace/demoWorkspace";
import {
  readSimModeConfig,
  SIM_WORKSPACE_HANDLE_NAME
} from "../dev/simMode";
import { useWorkspace } from "../data/workspace/useWorkspace";
import { syncUserManagementToDisk } from "../data/workspace/userSync";
import { codedMessage, logCodedError } from "../data/storage/errorCodes";
import { logError } from "../data/storage/errorLogger";
import { LoadingState } from "../components/StateViews/StateViews";
import { GlobalMonthProvider } from "../data/month/GlobalMonthProvider";
import { useLabels } from "../data/labels/useLabels";
import { getLabels } from "../data/labels/labelsStore";
import { SyncTick } from "../data/workspace/SyncTick";
import { WorkspaceErrorSink } from "../data/errorLog/WorkspaceErrorSink";
import { PendingAnswerReplayRunner } from "../data/answers/PendingAnswerReplayRunner";
import { SessionActionsContext, type SessionActions } from "./SessionActionsContext";

type AuthGateProps = {
  children: ReactNode | ((session: AuthSession) => ReactNode);
};

const ADMIN_ROLE: AuthRole = "admin";

function createSession(role: AuthRole, username: string): AuthSession {
  return {
    role,
    username,
    loginAt: new Date().toISOString()
  };
}

function isBootstrapAdminSession(session: AuthSession): boolean {
  return (
    session.role === ADMIN_ROLE && session.username === BOOTSTRAP_ADMIN_USERNAME
  );
}

// Sessions never backed by a managed/disk user record: the real bootstrap admin
// (a hardcoded credential, never present in the managed-users list) and the
// demo/viewer account (an in-memory-only preview identity — role "admin" for
// full tab visibility, but username "viewer", so it fails isBootstrapAdminSession
// too). Both must be exempt from stillHasManagedUser() validation, or they are
// misdiagnosed as a deleted/deactivated managed user and cleared on every login.
function isExemptFromManagedUserValidation(session: AuthSession): boolean {
  return isBootstrapAdminSession(session) || session.mode === "demo";
}

// The real admin (never a previewed role) and the in-memory demo session keep
// writing when this copy is older than the workspace's minimum app version, so
// the admin can always lower or clear the minimum (appVersionGate.ts).
function isExemptFromAppVersionGate(session: AuthSession | null): boolean {
  return session !== null && (session.role === ADMIN_ROLE || session.mode === "demo");
}

function getRememberedLoginUsername(): string {
  const username = readLastLoginUsername();
  return username === BOOTSTRAP_ADMIN_USERNAME ? "" : username;
}

function stillHasManagedUser(
  session: AuthSession,
  users: ManagedLoginUser[]
): boolean {
  return users.some(
    (user) =>
      user.username === session.username &&
      user.role === session.role &&
      user.isActive
  );
}

// Intentionally does NOT validate a non-bootstrap-admin session against
// getManagedLoginUsers() here. At first mount, WorkspaceProvider has not yet
// hydrated the in-memory user-management state from the workspace's
// users.permissions.json — that sync (applyDiskUsers) runs asynchronously,
// strictly after the workspace resolves to "ready". Checking this early would
// only ever see the default seed users, so a legitimate persisted session for
// a real disk-backed managed user would be misdiagnosed as stale and cleared
// (the startup session-drop race). The real existence check runs later, once
// WorkspaceContext reports usersHydrated — see the effect below.
function getInitialSession(): AuthSession | null {
  return readRealSession();
}

function normalizeShortcutKey(key: string): string {
  return key.trim().toLowerCase();
}

function isAdminShortcutSequence(sequence: string): boolean {
  return sequence === "at" || sequence === "شف";
}

export default function AuthGate({ children }: AuthGateProps) {
  const {
    directoryHandle,
    status: workspaceStatus,
    usersHydrated,
    selectWorkspace,
    clearWorkspace
  } = useWorkspace();
  const labels = useLabels();
  const [session, setSession] = useState<AuthSession | null>(getInitialSession);
  // A LAYOUT effect so the exemption is in place before any child's passive
  // effect (SyncTick, the answer replay runner) can start a write.
  useLayoutEffect(() => {
    setAppVersionGate({ exempt: isExemptFromAppVersionGate(session) });
  }, [session]);
  const [managedUsers, setManagedUsers] = useState<ManagedLoginUser[]>(() =>
    getManagedLoginUsers()
  );

  const [selectedUsername, setSelectedUsername] = useState(getRememberedLoginUsername);
  const [password, setPassword] = useState("");
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);

  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<MessageType>("");

  // Login-screen banner shown after an involuntary logout (session expiry or a
  // permission/role change that forced re-authentication).
  const [logoutNotice, setLogoutNotice] = useState("");

  const [isAdminModalOpen, setIsAdminModalOpen] = useState(false);
  const [adminPasscode, setAdminPasscode] = useState("");

  // Admin-only role-preview override (impersonate a role to test its view/permissions).
  const [previewRole, setPreviewRoleState] = useState<AuthRole | null>(() =>
    readPreviewRole()
  );

  // Ref-backed (not state): overlapping verifies must each see the true count,
  // not the stale value captured in their own render's closure (E7).
  const failedAttemptsRef = useRef(0);
  // True while a passcode verify is running; a second submit is ignored.
  const verifyInFlightRef = useRef(false);
  const [isVerifying, setIsVerifying] = useState(false);
  // Disabling the focused input during a verify drops focus to <body>; the
  // input used is refocused once the guard is released and it is enabled again.
  const refocusRef = useRef<(() => HTMLElement | null) | null>(null);
  const adminPasscodeInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!isVerifying && refocusRef.current) {
      refocusRef.current()?.focus();
      refocusRef.current = null;
    }
  }, [isVerifying]);
  const [lockoutUntil, setLockoutUntil] = useState<number | null>(null);
  const [lockoutSecondsLeft, setLockoutSecondsLeft] = useState(0);

  const LOCKOUT_AFTER_ATTEMPTS = 3;
  const LOCKOUT_DURATION_MS = 30_000;

  const altSequenceRef = useRef<string[]>([]);
  const altSequenceTimerRef = useRef<number | null>(null);

  // Focus-trap for the bootstrap-admin passcode modal: traps Tab, focuses the
  // passcode input on open, closes on Escape, and restores focus to the trigger
  // (the element focused when the Alt+A/Alt+T shortcut fired) on close.
  const adminModalRef = useFocusTrap<HTMLElement>({
    onEscape: closeAdminModal,
    enabled: isAdminModalOpen
  });
  const isDemoSessionRef = useRef(false);

  // Derive whether there are any active users (to decide which form to show).
  // The form also stays up when admin-username sign-in is enabled but no managed
  // user is active yet — otherwise a workspace with zero users would have no way
  // in except the hidden shortcut.
  const hasConfiguredUsers = managedUsers.some((user) => user.isActive);
  const allowsAdminUsernameLogin = readAdminAccount().allowUsernameLogin;
  const canShowLoginForm = hasConfiguredUsers || allowsAdminUsernameLogin;

  useEffect(() => {
    if (!session) return;
    // Deferred until a session exists — configuring the activity log
    // workspace immediately triggers a disk write (queueFlush inside
    // configureAuthActivityLogWorkspace), which requires "readwrite"
    // permission, a separate File System Access prompt from "read". There's
    // nothing to log before a session exists, so this waits for one —
    // covering fresh logins, demo logins, AND a session that survives a
    // page reload (getInitialSession() can already be non-null on first
    // render, before workspaceStatus catches up to "ready" — this effect's
    // own dependency array re-fires it once that happens too).
    configureAuthActivityLogWorkspace(
      workspaceStatus === "ready" ? directoryHandle : null
    );
  }, [session, directoryHandle, workspaceStatus]);

  // Auto-login for the demo account: when the picker (or the login form's
  // demo/demo branch) mounts the in-memory demo workspace, enter the demo
  // session directly — no further login step. The session carries the admin
  // role so the role-preview switch can walk through every role's view.
  // Keyed on the demo handle's name so it survives React StrictMode remounts;
  // logout unmounts the workspace, so it can't re-fire after the user leaves.
  useEffect(() => {
    if (!session && directoryHandle?.name === DEMO_WORKSPACE_NAME) {
      isDemoSessionRef.current = true;
      const demoSession: AuthSession = {
        role: ADMIN_ROLE,
        username: DEMO_USERNAME,
        loginAt: new Date().toISOString(),
        mode: "demo"
      };
      // LOG-01: register the session with the authSession module too, so
      // permission checks (usePermissions → readSession) agree with the UI.
      writeSession(demoSession);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- derive the demo session from the mounted demo workspace; guarded by !session so it settles in one step
      setSession(demoSession);
    }
  }, [directoryHandle, session]);

  // ── DEV-ONLY: auto-login for the `?sim=1` simulated workspace ────────────
  // Same shape as the demo auto-login above (keyed on the mounted handle's name
  // so it survives a StrictMode remount and cannot fire once the user logs out),
  // with two deliberate differences:
  //
  //   • the session carries NO `mode: "demo"`. That flag forces
  //     `usePermissions().isReadOnly` true, which would block every mutation the
  //     simulation exists to exercise.
  //   • because it is an ordinary session, it is subject to AuthGate's
  //     `stillHasManagedUser` re-validation once the workspace hydrates — which
  //     is why the seed writes a real, active managed account for every role
  //     `?role=` accepts (see `SIM_ROLE_USERNAMES` in src/dev/simWorkspace.ts).
  //     `role=admin` maps to the bootstrap admin, exempt by design.
  //
  // Compile-time dead in a production build, and `simMode.ts` resolves to an
  // inert stub there whose SIM_WORKSPACE_HANDLE_NAME is "" — a name no handle
  // can have — so even a caller that lost its guard could not match.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    if (!SIM_WORKSPACE_HANDLE_NAME) return;
    if (directoryHandle?.name !== SIM_WORKSPACE_HANDLE_NAME) return;
    const simConfig = readSimModeConfig();
    if (!simConfig) return;
    // NOT `if (session) return`. `writeSession` persists an ordinary session to
    // localStorage, so navigating from `?sim=1&role=employee` to
    // `?sim=1&role=admin` in the same browser context restores the PREVIOUS
    // run's session and the new `role=` would be silently ignored — which is
    // precisely the move a Playwright suite makes between scenarios. Re-issue
    // whenever the persisted identity disagrees with the URL; matching sessions
    // fall through, so this still settles in one step.
    if (session?.role === simConfig.role && session.username === simConfig.username) {
      return;
    }

    const simSession: AuthSession = {
      role: simConfig.role,
      username: simConfig.username,
      // Wall-clock on purpose: authSession's 7-day TTL rejects a fixed past
      // timestamp. This is session identity, not seeded workspace data — the
      // seed itself never reads the clock.
      loginAt: new Date().toISOString()
    };
    writeSession(simSession);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- derive the sim session from the mounted sim workspace; the identity guard above makes it settle in one step
    setSession(simSession);
  }, [directoryHandle, session]);

  useEffect(() => {
    return subscribeToUserManagementChanges(() => {
      const nextUsers = getManagedLoginUsers();
      setManagedUsers(nextUsers);

      setSession((currentSession) => {
        if (!currentSession || isExemptFromManagedUserValidation(currentSession)) {
          return currentSession;
        }

        if (stillHasManagedUser(currentSession, nextUsers)) {
          return currentSession;
        }

        clearSession();
        // Notify on the next tick so the state updater stays side-effect-free.
        queueMicrotask(() =>
          setLogoutNotice(codedMessage("XQ-AUTH-005"))
        );
        return null;
      });
    });
  }, []);

  // Deferred counterpart to getInitialSession(): performs the "does this
  // session's user still exist" check once WorkspaceContext confirms the
  // workspace's on-disk users have actually been synced in (usersHydrated),
  // rather than at mount time when only the default seed users are visible.
  // Reads the CURRENT session (whatever getInitialSession produced, or a
  // session set since), so it correctly re-validates whenever usersHydrated
  // flips back to true — including after a workspace switch, since
  // WorkspaceProvider resets usersHydrated to false in clearWorkspace().
  useEffect(() => {
    if (!usersHydrated) return;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot re-validation reacting to WorkspaceContext's usersHydrated flip (an external sync source, not derivable render state); guarded by usersHydrated so it settles in one step per hydration
    setSession((currentSession) => {
      if (!currentSession || isExemptFromManagedUserValidation(currentSession)) {
        return currentSession;
      }

      if (stillHasManagedUser(currentSession, getManagedLoginUsers())) {
        return currentSession;
      }

      clearSession();
      queueMicrotask(() =>
        setLogoutNotice(codedMessage("XQ-AUTH-005"))
      );
      return null;
    });
  }, [usersHydrated]);

  useEffect(() => {
    if (lockoutUntil === null) return;
    const tick = () => {
      const remaining = Math.ceil((lockoutUntil - Date.now()) / 1000);
      if (remaining <= 0) {
        setLockoutUntil(null);
        setLockoutSecondsLeft(0);
      } else {
        setLockoutSecondsLeft(remaining);
      }
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [lockoutUntil]);

  useEffect(() => {
    if (!session) return;

    recordAuthActivityHeartbeat();
    const heartbeatId = window.setInterval(() => {
      recordAuthActivityHeartbeat();
      // Session-expiry watch: if the persisted session has vanished or aged out
      // (sessionStorage cleared, 7-day TTL exceeded) while we still hold a session
      // in state, drop to the login screen with a notice.
      if (readRealSession() === null) {
        setSession(null);
        setLogoutNotice(codedMessage("XQ-AUTH-004"));
      }
    }, 60_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") recordAuthActivityHeartbeat();
    };
    const handlePageHide = () => {
      endAuthActivitySession("page-closed");
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.clearInterval(heartbeatId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [session]);

  // NOTE: AuthGate no longer runs an auto-refresh interval of its own. It used
  // to keep a second 45s timer here that only called refreshPermissions(),
  // alongside SyncTick's data probe and the toolbar's blind manual broadcast
  // -- three overlapping refresh paths. All three are now the single
  // runSync() in data/workspace/workspaceSync.ts, with exactly two triggers:
  // the timer inside <SyncTick/> (rendered below) and the AdminToolbar
  // button. Permission propagation still happens on every automatic run,
  // month selected or not -- see SyncTick's module doc.

  const logout = useCallback((): void => {
    if (isDemoSessionRef.current) {
      isDemoSessionRef.current = false;
      clearWorkspace();
    }
    clearSession();

    setSession(null);
    setPreviewRoleState(null);
    setSelectedUsername(getRememberedLoginUsername());
    setPassword("");
    setAdminPasscode("");
    setIsAdminModalOpen(false);
    setMessage("");
    setMessageType("");
    setLogoutNotice("");
    failedAttemptsRef.current = 0;
    setLockoutUntil(null);
  }, [clearWorkspace]);

  /**
   * Session actions published to the subtree (nav 1b's sidebar-footer logout).
   * Handed over as a context VALUE rather than through the render prop — see
   * SessionActionsContext's module comment for why that distinction matters to
   * `react-hooks/refs`.
   */
  const sessionActions = useMemo<SessionActions>(() => ({ logout }), [logout]);

  // Switch the previewed role (admin only). Selecting "admin" exits preview mode.
  const changePreviewRole = useCallback((role: AuthRole): void => {
    const next = role === ADMIN_ROLE ? null : role;
    setPreviewRole(next);
    setPreviewRoleState(next);
  }, []);

  useEffect(() => {
    function handleHiddenAdminShortcut(event: KeyboardEvent) {
      if (!event.altKey) {
        return;
      }

      const key = normalizeShortcutKey(String(event.key || ""));

      if (
        !ADMIN_SHORTCUT_KEYS.includes(
          key as (typeof ADMIN_SHORTCUT_KEYS)[number]
        )
      ) {
        return;
      }

      event.preventDefault();

      altSequenceRef.current = [...altSequenceRef.current, key].slice(-2);

      if (altSequenceTimerRef.current) {
        window.clearTimeout(altSequenceTimerRef.current);
      }

      altSequenceTimerRef.current = window.setTimeout(() => {
        altSequenceRef.current = [];
      }, 2000);

      const currentSequence = altSequenceRef.current.join("");

      if (isAdminShortcutSequence(currentSequence)) {
        altSequenceRef.current = [];

        if (altSequenceTimerRef.current) {
          window.clearTimeout(altSequenceTimerRef.current);
        }

        setAdminPasscode("");
        setMessage("");
        setMessageType("");
        setIsAdminModalOpen(true);
      }
    }

    document.addEventListener("keydown", handleHiddenAdminShortcut, true);

    return () => {
      document.removeEventListener("keydown", handleHiddenAdminShortcut, true);

      if (altSequenceTimerRef.current) {
        window.clearTimeout(altSequenceTimerRef.current);
      }
    };
  }, []);

  function renderAuthenticatedChildren(currentSession: AuthSession): ReactNode {
    if (typeof children === "function") {
      return children(currentSession);
    }

    return children;
  }

  function showMessage(nextMessage: string, nextType: MessageType): void {
    setMessage(nextMessage);
    setMessageType(nextType);
  }

  function registerFailedAttempt(): void {
    failedAttemptsRef.current += 1;
    if (failedAttemptsRef.current >= LOCKOUT_AFTER_ATTEMPTS) {
      setLockoutUntil(Date.now() + LOCKOUT_DURATION_MS);
    }
  }

  function applySession(nextSession: AuthSession): void {
    writeSession(nextSession);
    setSession(nextSession);
    setLogoutNotice("");
  }

  // Runs one passcode verification at a time. A submit that arrives while
  // another is still running (key-repeat Enter, fast clicks) is dropped, so a
  // wrong guess can never be verified without being counted.
  async function runGuardedLogin(
    attempt: () => Promise<void>,
    refocus: () => HTMLElement | null
  ): Promise<void> {
    if (verifyInFlightRef.current) return;
    verifyInFlightRef.current = true;
    setIsVerifying(true);
    refocusRef.current = refocus;
    try {
      await attempt();
    } catch (error) {
      // A throwing verifier is not a wrong guess: log it, never count it.
      logError("authGate:verify", error);
    } finally {
      verifyInFlightRef.current = false;
      setIsVerifying(false);
    }
  }

  async function loginAsEmployee(
    event: FormEvent<HTMLFormElement>
  ): Promise<void> {
    event.preventDefault();
    await runGuardedLogin(
      () => performEmployeeLogin(),
      () => document.getElementById("authPassword")
    );
  }

  async function performEmployeeLogin(): Promise<void> {
    if (lockoutUntil !== null && Date.now() < lockoutUntil) return;

    const normalizedInput = normalizeUsername(selectedUsername);

    // NOTE: the demo has exactly ONE entry point — WorkspaceGate's «الدخول
    // بنمط التجربة» popup on the address-picker screen, BEFORE any workspace
    // is chosen (owner decision, 2026-08-26: a second demo/demo branch here
    // was removed as redundant). The login form only ever authenticates
    // against the mounted workspace's own accounts.

    // Bootstrap admin through the ordinary form (owner requirement, 2026-08-13):
    // "admin" + the admin passcode signs in as the bootstrap superuser without
    // the hidden Alt+A / Alt+T shortcut. Checked BEFORE the managed-user lookup
    // so the reserved name always resolves to the bootstrap account. Admins can
    // turn this off from Settings, which restores shortcut-only access.
    if (
      normalizedInput === BOOTSTRAP_ADMIN_USERNAME &&
      readAdminAccount().allowUsernameLogin
    ) {
      const isPasscodeValid = await verifyPasswordWithLayoutFallback(
        password,
        resolveAdminPasswordHash()
      ) !== null;

      if (!isPasscodeValid) {
        registerFailedAttempt();
        showMessage(codedMessage("XQ-AUTH-001"), "bad");
        return;
      }

      applySession(createSession(ADMIN_ROLE, BOOTSTRAP_ADMIN_USERNAME));
      clearLastLoginUsername();
      setPassword("");
      failedAttemptsRef.current = 0;
      setLockoutUntil(null);
      showMessage(getLabels().auth_msg_login_success, "ok");
      return;
    }

    const user = managedUsers.find(
      (item) => normalizeUsername(item.username) === normalizedInput
    );

    if (!user) {
      registerFailedAttempt();
      showMessage(codedMessage("XQ-AUTH-001"), "bad");
      return;
    }

    if (!user.isActive) {
      showMessage(codedMessage("XQ-AUTH-002"), "bad");
      return;
    }

    // The plaintext that actually matched — which is not necessarily what was
    // typed. An operator who left the keyboard on Arabic submits `ةاةي` for the
    // password `mhmd`; both are the same keystrokes and both sign in, but only
    // the matching one may ever be re-hashed below. See `keyboardLayout.ts`.
    const matchedPassword = await verifyPasswordWithLayoutFallback(
      password,
      user.passwordHash
    );

    if (matchedPassword === null) {
      registerFailedAttempt();
      showMessage(codedMessage("XQ-AUTH-001"), "bad");
      return;
    }

    // Transparently upgrade legacy/weak password hashes (e.g. PBKDF2 → Argon2id)
    // now that we hold the plaintext. Non-fatal: keep the old hash on failure.
    if (needsRehash(user.passwordHash)) {
      try {
        const upgraded = await createPasswordHash(matchedPassword);
        persistUserPasswordHash(user.id, upgraded);
        // Persist the upgraded hash to the shared workspace file too — otherwise
        // the Argon2id rehash lived only in this tab's runtime state and was lost
        // on reload, re-triggering the upgrade every login. Fire-and-forget.
        if (directoryHandle) {
          void syncUserManagementToDisk(
            directoryHandle,
            readUserManagementState(),
            user.username
          ).catch((error: unknown) =>
              logCodedError("authGate:persistRehash", "XQ-AUTH-007", error));
        }
      } catch (error) {
        // Non-fatal: login still succeeds with the existing hash. Coded so the
        // silent degradation is visible in the error log.
        logCodedError("authGate:rehash", "XQ-AUTH-006", error);
      }
    }

    const nextSession = createSession(user.role, user.username);
    applySession(nextSession);
    writeLastLoginUsername(user.username);

    setPassword("");
    failedAttemptsRef.current = 0;
    setLockoutUntil(null);
    showMessage(getLabels().auth_msg_login_success, "ok");
  }

  async function loginAsBootstrapAdmin(): Promise<void> {
    await runGuardedLogin(
      () => performBootstrapAdminLogin(),
      () => adminPasscodeInputRef.current
    );
  }

  async function performBootstrapAdminLogin(): Promise<void> {
    // Same secret as loginAsEmployee's bootstrap-admin branch, so it shares
    // that path's lockout: unguarded, this hidden modal was a second way to
    // brute-force the admin passcode with no attempt limit at all.
    if (lockoutUntil !== null && Date.now() < lockoutUntil) return;

    const isPasscodeValid = await verifyPasswordWithLayoutFallback(
      adminPasscode,
      // The workspace's own admin passcode once one has been set in Settings,
      // otherwise the shipped default.
      resolveAdminPasswordHash()
    ) !== null;

    if (!isPasscodeValid) {
      registerFailedAttempt();
      showMessage(codedMessage("XQ-AUTH-003"), "bad");
      return;
    }

    const nextSession = createSession(ADMIN_ROLE, BOOTSTRAP_ADMIN_USERNAME);
    applySession(nextSession);
    clearLastLoginUsername();

    setAdminPasscode("");
    setIsAdminModalOpen(false);
    failedAttemptsRef.current = 0;
    setLockoutUntil(null);
    showMessage("", "");
  }

  function handleAdminModalKeyDown(
    event: ReactKeyboardEvent<HTMLInputElement>
  ): void {
    if (event.key === "Enter") {
      void loginAsBootstrapAdmin();
      return;
    }

    if (event.key === "Escape") {
      closeAdminModal();
    }
  }

  function closeAdminModal(): void {
    setIsAdminModalOpen(false);
    setAdminPasscode("");
    // Focus is restored to the trigger by the useFocusTrap hook on unmount.
  }

  function handleLogoError(event: SyntheticEvent<HTMLImageElement>): void {
    const image = event.currentTarget;

    image.style.display = "none";
    image.closest(".auth-logo")?.classList.add("auth-logo-empty");
  }

  if (session) {
    // Mirrors WorkspaceGate's identical usersHydrated race guard one layer
    // down (WorkspaceGate.tsx:264,275-283): status flips to "ready" before
    // the workspace's real disk-synced user list has been synced into
    // memory, so rendering AdminToolbar/children on session+status alone
    // can briefly show a since-revoked identity's UI before the deferred
    // re-validation effect above (line ~253) clears it. Exempt sessions
    // (bootstrap admin, demo) are never subject to that re-validation, so
    // they are never gated here either. Bounded to workspaceStatus ===
    // "ready" specifically (not bare !usersHydrated) so a session with no
    // workspace connected at all is never stuck behind this gate.
    if (
      !isExemptFromManagedUserValidation(session) &&
      workspaceStatus === "ready" &&
      !usersHydrated
    ) {
      return (
        <div className="auth-hydrating-gate" dir="rtl">
          <LoadingState />
        </div>
      );
    }

    // Only a real admin may impersonate other roles. The effective session (with the
    // role swapped) is what the rest of the app sees; identity/username stay real.
    const isRealAdmin = session.role === ADMIN_ROLE;
    const effectiveRole: AuthRole =
      isRealAdmin && previewRole ? previewRole : session.role;
    const isImpersonating = effectiveRole !== session.role;
    const effectiveSession: AuthSession = isImpersonating
      ? { ...session, role: effectiveRole }
      : session;

    return (
      <GlobalMonthProvider>
        {/* Headless -- the app's ONE automatic refresh timer: re-syncs
            permissions and computes the §4.2 change set for the selected
            month, broadcasting only what changed. Rendered here (not in
            AuthGate's own body) because it needs useGlobalMonth(), which only
            exists below this provider -- see SyncTick.tsx's module doc for the
            full F17 rationale. Workspace-readiness gating happens inside
            SyncTick via useWorkspace(); demo sessions are writable now, so
            the periodic sync runs for them too (it only ever touches the
            in-memory demo tree). */}
        <SyncTick enabled />
        {/* Headless — installs the durable error-log sink for THIS user, so an
            error hit anywhere in the tree (including the data layer, which has
            no React context) lands in 5-system/system-errors/{stem}.errors.json.
            Mounted beside SyncTick for the same reason: it needs a ready
            workspace via useWorkspace(). Demo sessions write too now — their
            errors land in the in-memory demo tree and vanish with it. Keyed on
            the REAL username, never the previewed role's identity. */}
        <WorkspaceErrorSink username={session.username} enabled />
        {/* A1: replays answers that never reached the shared folder, on every
            page, for every month and ad-hoc import -- not only while «نتائج
            فحص الأشعة» is mounted. Mounted beside WorkspaceErrorSink for the
            same reason (needs a ready workspace). Keyed on the REAL user. */}
        <PendingAnswerReplayRunner username={session.username} enabled />
        {/* The unread-feedback count is read once here and shared by BOTH
            triggers of the feedback widget: the toolbar icon below (real admin)
            and the floating button inside the app tree (everyone else). They sit
            on opposite sides of this subtree, so the provider has to wrap both —
            otherwise each would poll the same file for the same dot. Keyed on
            the REAL identity, not the previewed role: an admin previewing
            "employee" is still reading their own inbox. */}
        <FeedbackUnreadProvider session={session}>
          <AdminToolbar
            session={session}
            previewRole={previewRole}
            onPreviewRoleChange={changePreviewRole}
            onFeedback={() => window.dispatchEvent(new CustomEvent("feedback:toggle"))}
          />

          <SessionActionsContext.Provider value={sessionActions}>
            {renderAuthenticatedChildren(effectiveSession)}
          </SessionActionsContext.Provider>
        </FeedbackUnreadProvider>
      </GlobalMonthProvider>
    );
  }

  return (
    <main className="auth-root" dir="rtl">
      <div className="auth-split">

        {/* ── Right panel: branding ─────────────────────────── */}
        <aside className="auth-panel-brand">
          <div className="auth-brand-ring" aria-hidden="true" />
          <div className="auth-brand-inner">
            <div className="auth-logo" aria-label="شعار النظام">
              <img
                src={ZATCA_LOGO_URL}
                alt=""
                aria-hidden="true"
                onError={handleLogoError}
              />
            </div>
            <h1>{labels.app_display_name}</h1>
            <p>{labels.auth_tagline}</p>
          </div>
          <div className="auth-brand-footer">
            <div className="auth-org-path">{ORGANIZATION_PATH_TEXT}</div>
          </div>
        </aside>

        {/* ── Left panel: form ──────────────────────────────── */}
        <section
          className="auth-panel-form"
          role="dialog"
          aria-modal="true"
          aria-labelledby="authTitle"
        >
          <div className="auth-form-inner">
            <div className="auth-form-header">
              <h2 id="authTitle">{labels.auth_login_title}</h2>
              <p>{labels.auth_login_subtitle}</p>
            </div>

            {logoutNotice && (
              <div className="auth-message bad" role="alert" aria-live="assertive">
                {logoutNotice}
              </div>
            )}

            {!hasConfiguredUsers && canShowLoginForm && (
              <div className="auth-message bad" role="status">
                {labels.auth_no_active_users}
              </div>
            )}

            {canShowLoginForm ? (
              <form
                className="auth-form"
                autoComplete="off"
                onSubmit={loginAsEmployee}
              >
                <label className="auth-field" htmlFor="authUsername">
                  <span>{labels.auth_username_label}</span>
                  <div className="auth-input-wrap">
                    <span className="auth-input-icon" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="8" r="4" />
                        <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
                      </svg>
                    </span>
                    <input
                      id="authUsername"
                      disabled={isVerifying}
                      type="text"
                      required
                      autoComplete="username"
                      placeholder={labels.auth_username_placeholder}
                      value={selectedUsername}
                      onChange={(event) => {
                        setSelectedUsername(event.target.value);
                      }}
                    />
                  </div>
                </label>

                <label className="auth-field" htmlFor="authPassword">
                  <span>{labels.auth_password_label}</span>
                  <div className="auth-input-wrap">
                    <span className="auth-input-icon" aria-hidden="true">
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="11" width="18" height="11" rx="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                    </span>
                    <input
                      id="authPassword"
                      disabled={isVerifying}
                      type={isPasswordVisible ? "text" : "password"}
                      required
                      autoComplete="current-password"
                      placeholder={labels.auth_password_placeholder}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                    <button
                      type="button"
                      className="auth-eye-toggle"
                      onClick={() => setIsPasswordVisible((current) => !current)}
                      aria-label={labels.auth_password_toggle_aria}
                    >
                      {isPasswordVisible ? (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                          <line x1="1" y1="1" x2="23" y2="23" />
                        </svg>
                      ) : (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      )}
                    </button>
                  </div>
                </label>

                <button
                  className="auth-submit"
                  type="submit"
                  disabled={isVerifying || (lockoutUntil !== null && lockoutSecondsLeft > 0)}
                >
                  <span>
                    {lockoutUntil !== null && lockoutSecondsLeft > 0
                      ? labels.auth_lockout_wait.replace("{seconds}", String(lockoutSecondsLeft))
                      : labels.auth_login_btn}
                  </span>
                  {!(lockoutUntil !== null && lockoutSecondsLeft > 0) && (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="15 18 9 12 15 6" />
                    </svg>
                  )}
                </button>

                <div
                  className={`auth-message${messageType ? ` ${messageType}` : ""}`}
                  aria-live="polite"
                >
                  {message}
                </div>
              </form>
            ) : (
              <div className="auth-form" aria-live="polite">
                <div className="auth-message bad">
                  {labels.auth_no_active_users}
                </div>
              </div>
            )}

            <footer className="auth-footer">
              <div className="auth-footer-actions">
                <button type="button" className="auth-footer-change" onClick={() => { void selectWorkspace(); }}>
                  {labels.auth_change_folder_btn}
                </button>
                <button type="button" onClick={logout}>
                  {labels.auth_clear_session_btn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearLastLoginUsername();
                    setSelectedUsername("");
                  }}
                >
                  {labels.auth_forget_user_btn}
                </button>
              </div>
            </footer>
          </div>
        </section>

      </div>

      {isAdminModalOpen ? (
        <div className="auth-modal-backdrop" role="presentation">
          <section
            className="auth-admin-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="adminPasscodeTitle"
            ref={adminModalRef}
          >
            <h2 id="adminPasscodeTitle">{labels.auth_admin_modal_title}</h2>

            <p>{labels.auth_admin_modal_desc}</p>

            <input
              type="password"
              ref={adminPasscodeInputRef}
              aria-label={labels.auth_admin_passcode_aria}
              value={adminPasscode}
              onChange={(event) => setAdminPasscode(event.target.value)}
              onKeyDown={handleAdminModalKeyDown}
              placeholder={labels.auth_admin_passcode_placeholder}
              disabled={isVerifying || (lockoutUntil !== null && lockoutSecondsLeft > 0)}
            />

            <div className="auth-modal-actions">
              <button
                type="button"
                className="secondary"
                onClick={closeAdminModal}
              >
                إلغاء
              </button>

              <button
                type="button"
                onClick={() => void loginAsBootstrapAdmin()}
                disabled={isVerifying || (lockoutUntil !== null && lockoutSecondsLeft > 0)}
              >
                {lockoutUntil !== null && lockoutSecondsLeft > 0
                  ? labels.auth_lockout_wait.replace("{seconds}", String(lockoutSecondsLeft))
                  : "دخول"}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  );
}
