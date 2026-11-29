// A supervisor whose approval buttons failed only ever saw «لا تملك صلاحية …،
// أو أن مساحة العمل للقراءة فقط», which cannot tell a page set to «عرض» from a
// disabled feature from read-only mode. The admin, who bypasses every check,
// never saw it at all. The message must name the actual cause.
import { describe, expect, it } from "vitest";
import { approvalDeniedMessage } from "./approvalDenial";

describe("approvalDeniedMessage", () => {
  it("names the page permission when the page is not editable", () => {
    const text = approvalDeniedMessage("اعتماد الإحالات", { allowed: false, reason: "page-not-editable" });
    expect(text).toContain("اعتماد الإحالات");
    expect(text).toContain("صلاحيات الصفحات");
  });

  it("names the feature permission when the feature is disabled", () => {
    expect(approvalDeniedMessage("اعتماد الإحالات", { allowed: false, reason: "feature-disabled" })).toContain("صلاحيات الميزات");
  });

  it("says read-only when the session is read-only", () => {
    expect(approvalDeniedMessage("رفض الاستبدالات", { allowed: false, reason: "read-only-mode" })).toContain("للقراءة فقط");
  });
});
