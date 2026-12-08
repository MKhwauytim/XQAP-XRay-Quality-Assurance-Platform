import { appendWorkspaceAction } from "../../../../../../data/audit/actionLog";
import { approveReferral, approveReplacement } from "../../../../../../data/referral/approveReferral";
import type { DirectoryHandleLike } from "../../../../../../data/storage/fileSystemAccess";
import { thrownErrorText } from "../../../../../../data/storage/writeErrorText";
import { approvalErrorMsg } from "../ReferralApproval/useApprovalData";

export const DIRECT_APPROVAL_NOTE = "اعتماد مباشر — مقدّم الطلب يملك صلاحية الاعتماد";

/**
 * Approve a request the signed-in user just filed, when they may approve it
 * themselves (owner, 2026-12-08: a supervisor or admin skips the approval
 * desk). The request is still written first, so the record of who asked, when
 * and for which cases exists exactly as for any other request; this is the
 * same approval the desk would run, with the same checks. On failure the
 * request stays pending in «اعتماد الطلبات», so nothing is lost.
 */
export async function approveOwnRequest(params: {
  directoryHandle: DirectoryHandleLike;
  kind: "referral" | "replacement";
  monthFolderName: string;
  requestId: string;
  username: string;
  role: string;
  auditDetails: Record<string, string | number | boolean | null>;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { directoryHandle, kind, monthFolderName, requestId, username, role, auditDetails } = params;
  const approve = kind === "referral" ? approveReferral : approveReplacement;
  try {
    const result = await approve({
      directoryHandle, monthFolderName, requestId, reviewedBy: username, reviewedByRole: role, reviewNotes: DIRECT_APPROVAL_NOTE,
    });
    if (!result.ok) return { ok: false, error: approvalErrorMsg(result) };
    void appendWorkspaceAction(directoryHandle, {
      actor: username,
      actorRole: role,
      action: kind === "referral" ? "referral-approved" : "replacement-approved",
      monthFolderName,
      target: requestId,
      details: { ...auditDetails, direct: true },
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: thrownErrorText(error, `approveOwnRequest:${kind}`) };
  }
}

/** `approveOwnRequest` for every transfer request one confirm click filed (one per source employee and folder). */
export async function approveOwnReferrals(params: {
  directoryHandle: DirectoryHandleLike;
  requests: readonly { folder: string; requestId: string; fromEmployee: string; xrayImageIds: readonly string[] }[];
  toEmployee: string;
  username: string;
  role: string;
}): Promise<{ approvedSamples: number; firstError: string | null }> {
  let approvedSamples = 0;
  let firstError: string | null = null;
  for (const request of params.requests) {
    const outcome = await approveOwnRequest({
      directoryHandle: params.directoryHandle,
      kind: "referral",
      monthFolderName: request.folder,
      requestId: request.requestId,
      username: params.username,
      role: params.role,
      auditDetails: { samples: request.xrayImageIds.length, toEmployee: params.toEmployee },
    });
    if (outcome.ok) approvedSamples += request.xrayImageIds.length;
    else firstError ??= outcome.error;
  }
  return { approvedSamples, firstError };
}
