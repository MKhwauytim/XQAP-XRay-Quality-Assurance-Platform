/* eslint-disable react-refresh/only-export-components */
import { useCallback, useEffect, useState } from "react";
import { tabAllowedRoles } from "../../../../auth/tabCatalog";
import type { ReactNode } from "react";
import {
  AlertTriangle,
  BarChart2,
  Check,
  ChevronRight,
  Columns,
  FileText,
  History,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  PieChart,
  RotateCcw,
  Scan,
  Settings,
  Table,
  Tag,
  TrendingUp,
} from "lucide-react";
import {
  DEFAULT_LABELS,
  getCustomLabelOverrides,
  getLabels,
  isCustomized,
  resetAllLabels,
  resetLabel,
  setLabel,
  type LabelKey,
} from "../../../../data/labels/labelsStore";
import { useIsCustomized, useLabels } from "../../../../data/labels/useLabels";
import { readSession } from "../../../../auth/authSession";
import { recordAction } from "../../../../data/audit/actionLog";
import { useWorkspace } from "../../../../data/workspace/useWorkspace";
import {
  exportLabelsSnapshot,
  importLabelsSnapshot,
  readLabelsSnapshotOverrideCount,
  shouldOfferLabelRestore,
} from "../../../../data/workspace/labelsSnapshot";
import type { SidebarTabModule } from "../tabTypes";
import "./Settings.css";
import { PageHeader } from "../../../../components/PageHeader/PageHeader";
import { AdminAccountSection } from "./AdminAccountSection";
import { SyncIntervalSection } from "./SyncIntervalSection";
import { UiScaleSection } from "./UiScaleSection";
import { ErrorLogSection } from "./ErrorLogSection";
import { StorageSection } from "./StorageSection";
import { DecisionRepairSection } from "./DecisionRepairSection";
import { AnswerRelinkSection } from "./AnswerRelinkSection";
import { BlankAnswerSection } from "./BlankAnswerSection";
import { TemplateRepairSection } from "./TemplateRepairSection";
import { PopulationRecoverySection } from "./PopulationRecoverySection";
import { DeleteMonthSection } from "./DeleteMonthSection";
import { MergeMonthSection } from "./MergeMonthSection";
import { ExcelRowsIntoMonthSection } from "./ExcelRowsIntoMonthSection";
import { SplitMonthSection } from "./SplitMonthSection";
import { AboutSection } from "./AboutSection";
import { MinAppVersionSection } from "./MinAppVersionSection";
import { usePermissions } from "../../../../auth/usePermissions";

export const tabConfig: SidebarTabModule["tabConfig"] = {
  id:           "settings",
  label:        "إدارة الإعدادات",
  order:        95,
  allowedRoles: tabAllowedRoles("settings"),
  icon:         <Settings size={20} strokeWidth={1.8} aria-hidden />,
};

// ── label groups ──────────────────────────────────────────────────────────────

type LabelGroup = {
  icon:  ReactNode;
  title: string;
  keys:  { key: LabelKey; desc: string }[];
};

export const LABEL_GROUPS: LabelGroup[] = [
  {
    icon:  <PanelLeft size={18} />,
    title: "القائمة الجانبية",
    keys: [
      { key: "sidebar_title",    desc: "عنوان القائمة الجانبية" },
      { key: "sidebar_subtitle", desc: "العنوان الفرعي للقائمة" },
    ],
  },
  {
    icon:  <FileText size={18} />,
    title: "عناوين الصفحات",
    keys: [
      { key: "page_settings_eyebrow",         desc: "النص العلوي لصفحة الإعدادات" },
      { key: "page_settings_title",           desc: "عنوان صفحة الإعدادات" },
      { key: "page_settings_subtitle",        desc: "وصف صفحة الإعدادات" },
      { key: "page_xray_referrals_eyebrow",   desc: "النص العلوي لصفحة صور الأشعة المحالة" },
      { key: "page_xray_referrals_title",     desc: "عنوان صفحة صور الأشعة المحالة" },
      { key: "page_xray_referrals_subtitle_own", desc: "وصف صور الأشعة المحالة للموظف" },
      { key: "page_xray_referrals_subtitle_all", desc: "وصف صور الأشعة المحالة للمشرف أو المدير" },
      { key: "page_xray_results_eyebrow",     desc: "النص العلوي لصفحة نتائج فحص الأشعة" },
      { key: "page_xray_results_title",       desc: "عنوان صفحة نتائج فحص الأشعة" },
      { key: "page_xray_results_subtitle",    desc: "وصف صفحة نتائج فحص الأشعة" },
    ],
  },
  {
    icon:  <Table size={18} />,
    title: "أدوات الجداول",
    keys: [
      { key: "dt_search_placeholder",  desc: "نص البحث في الجداول" },
      { key: "dt_clear_filters",       desc: "زر مسح التصفية" },
      { key: "dt_export_xlsx",         desc: "زر تصدير Excel" },
      { key: "dt_columns_button",      desc: "زر الأعمدة" },
      { key: "dt_columns_title",       desc: "عنوان قائمة الأعمدة" },
      { key: "dt_columns_hint",        desc: "تعليمات قائمة الأعمدة" },
      { key: "dt_reset_default",       desc: "زر إعادة الافتراضي للأعمدة" },
      { key: "dt_done",                desc: "زر تم" },
      { key: "dt_row_suffix",          desc: "لاحقة عدد الصفوف" },
      { key: "dt_filter_clear",        desc: "مسح فلتر العمود" },
      { key: "dt_filter_empty",        desc: "رسالة عدم وجود قيم في الفلتر" },
      { key: "dt_filter_search",       desc: "نص البحث داخل الفلتر" },
      { key: "dt_filter_apply",        desc: "زر تطبيق الفلتر" },
      { key: "dt_filter_specific_day", desc: "خيار يوم محدد" },
      { key: "dt_filter_range",        desc: "خيار نطاق تاريخ" },
      { key: "dt_filter_from",         desc: "حقل من" },
      { key: "dt_filter_to",           desc: "حقل إلى" },
      { key: "dt_date_badge",          desc: "شارة التاريخ في قائمة الأعمدة" },
      { key: "dt_show_column",         desc: "تلميح إظهار العمود" },
      { key: "dt_hide_column",         desc: "تلميح إخفاء العمود" },
    ],
  },
  {
    icon:  <Columns size={18} />,
    title: "أعمدة جداول الأشعة",
    keys: [
      { key: "col_xray_image_id",             desc: "عمود معرف الأشعة" },
      { key: "col_stage",                     desc: "عمود المستوى" },
      { key: "col_xray_quality_expert",       desc: "عمود خبير جودة الأشعة" },
      { key: "col_port_name",                 desc: "عمود المنفذ" },
      { key: "col_xray_entry_date",           desc: "عمود تاريخ دخول صورة الأشعة" },
      { key: "col_distribution_date",         desc: "عمود تاريخ التوزيع" },
      { key: "col_plate_or_container_number", desc: "عمود لوحة / حاوية" },
      { key: "col_expert_observation_date",   desc: "عمود تاريخ رصد الخبير" },
      { key: "col_answer_status",             desc: "عمود الحالة" },
      { key: "col_xray_l1_result",            desc: "عمود نتيجة L1" },
      { key: "col_xray_l2_result",            desc: "عمود نتيجة L2" },
      { key: "col_certscan_status",           desc: "عمود CertScan" },
      { key: "col_declaration_number",        desc: "عمود رقم البيان" },
      { key: "col_declaration_date",          desc: "عمود تاريخ البيان" },
      { key: "col_chassis_number",            desc: "عمود رقم الهيكل" },
      { key: "col_movement_type",             desc: "عمود نوع الحركة" },
      { key: "col_port_code",                 desc: "عمود كود المنفذ" },
      { key: "col_port_type",                 desc: "عمود نوع المنفذ" },
      { key: "col_targeted_by_risk",          desc: "عمود مستهدف بالمخاطر" },
      { key: "col_risk_message",              desc: "عمود رسالة المخاطر" },
      { key: "col_bi_enrichment_status",      desc: "عمود حالة BI" },
      { key: "col_report_number",             desc: "عمود رقم التقرير" },
    ],
  },
  {
    icon:  <MessageSquare size={18} />,
    title: "الحالات والرسائل",
    keys: [
      { key: "status_all",             desc: "خيار كل الحالات" },
      { key: "status_completed",       desc: "حالة مكتملة" },
      { key: "status_submitted",       desc: "حالة مقدمة" },
      { key: "status_draft",           desc: "حالة مسودة" },
      { key: "status_pending",         desc: "حالة لم تبدأ" },
      { key: "status_on_hold",         desc: "حالة معلّقة (تمّت الإجابة بلا صورة)" },
      { key: "status_replaced",        desc: "حالة مستبدلة" },
      { key: "value_empty",            desc: "قيمة فارغة" },
      { key: "label_month",            desc: "تسمية حقل الشهر" },
      { key: "gm_label",               desc: "تسمية الشهر في الشريط العلوي" },
      { key: "gm_new_month_btn",       desc: "زر شهر جديد" },
      { key: "gm_month_switch_confirm", desc: "رسالة تأكيد تغيير الشهر مع بيانات غير محفوظة" },
      { key: "gm_all_months",          desc: "تسمية عرض كل الأشهر" },
      { key: "label_template",         desc: "تسمية حقل النموذج" },
      { key: "xray_results_loading",   desc: "رسالة تحميل نتائج الفحص" },
      { key: "xray_results_error",     desc: "رسالة خطأ نتائج الفحص" },
      { key: "xray_results_no_months", desc: "رسالة عدم وجود أشهر" },
      { key: "xray_results_no_rows",   desc: "رسالة عدم وجود نتائج" },
    ],
  },
  {
    icon:  <BarChart2 size={18} />,
    title: "مؤشرات الأداء (KPIs)",
    keys: [
      { key: "kpi_population",      desc: "إجمالي المجتمع" },
      { key: "kpi_sample",          desc: "إجمالي العينة" },
      { key: "kpi_completed",       desc: "المعالجة / المدروسة" },
      { key: "kpi_completion_rate", desc: "نسبة الإنجاز" },
      { key: "kpi_pending",         desc: "قيد الانتظار" },
      { key: "kpi_months",          desc: "عدد الأشهر المعالجة" },
    ],
  },
  {
    icon:  <Tag size={18} />,
    title: "أسماء المستويات",
    keys: [
      { key: "stage_first",   desc: "المستوى الأول" },
      { key: "stage_second",  desc: "المستوى الثاني" },
      { key: "stage_third",   desc: "المستوى الثالث" },
      { key: "stage_fourth",  desc: "المستوى الرابع" },
      { key: "stage_unknown", desc: "المستوى غير المحدد" },
    ],
  },
  {
    icon:  <Scan size={18} />,
    title: "نظام الأشعة (CertScan)",
    keys: [
      { key: "certscan_name",    desc: "اسم نظام الأشعة المركزية" },
      { key: "noncertscan_name", desc: "اسم الأشعة غير المركزية" },
    ],
  },
  {
    icon:  <PieChart size={18} />,
    title: "رسوم التقرير التنفيذي",
    keys: [
      { key: "exec_report_title",        desc: "عنوان التقرير التنفيذي" },
      { key: "exec_chart_port",          desc: "رسم توزيع المجتمع حسب المنفذ" },
      { key: "exec_chart_daily",         desc: "رسم التوزيع اليومي للصور" },
      { key: "exec_chart_stage",         desc: "رسم توزيع المستويات" },
      { key: "exec_chart_stage_summary", desc: "جدول ملخص المستويات" },
      { key: "exec_deck_fullscreen_enter", desc: "زر فتح العرض بملء الشاشة" },
      { key: "exec_deck_fullscreen_exit",  desc: "زر إنهاء عرض ملء الشاشة" },
      { key: "exec_deck_slideshow_prev",   desc: "زر الشريحة السابقة في العرض التقديمي" },
      { key: "exec_deck_slideshow_next",   desc: "زر الشريحة التالية في العرض التقديمي" },
    ],
  },
  {
    icon:  <TrendingUp size={18} />,
    title: "رسوم النظرة العامة",
    keys: [
      { key: "ov_chart_trend",         desc: "رسم اتجاه المجتمع والعينة والإنجاز" },
      { key: "ov_chart_certscan",      desc: "رسم توزيع نظام الأشعة المركزية" },
      { key: "ov_chart_dist_status",   desc: "رسم حالة التوزيع" },
      { key: "ov_chart_stage_month",   desc: "رسم المستويات حسب الشهر" },
      { key: "ov_chart_rates",         desc: "رسم نسب العينة والإنجاز" },
      { key: "ov_chart_top_ports",     desc: "رسم أعلى المنافذ" },
      { key: "ov_chart_month_summary", desc: "جدول ملخص الأشهر" },
    ],
  },
  {
    icon:  <History size={18} />,
    title: "النشاط والإجراءات (إدارة المستخدمين)",
    keys: [
      { key: "um_activity_tab_label",  desc: "تسمية عرض متابعة الأنشطة" },
      { key: "um_actions_tab_label",   desc: "تسمية عرض سجل الإجراءات" },
      { key: "um_actions_desc",        desc: "وصف صفحة سجل الإجراءات" },
      { key: "um_actions_refresh_btn", desc: "زر تحديث سجل الإجراءات" },
      { key: "um_audit_export_btn",     desc: "زر تصدير سجلات النشاط والإجراءات إلى Excel" },
      { key: "um_audit_exporting",      desc: "رسالة جارٍ تصدير السجلات" },
      { key: "um_audit_export_failed",  desc: "رسالة فشل تصدير السجلات" },
      { key: "um_audit_export_empty",   desc: "رسالة عدم وجود سجلات للتصدير" },
      { key: "um_actions_loading",     desc: "رسالة تحميل سجل الإجراءات" },
      { key: "um_actions_empty",       desc: "رسالة عدم وجود إجراءات مسجلة" },
      { key: "um_actions_count_suffix", desc: "لاحقة عدد السجلات" },
      { key: "um_actions_count_filtered", desc: "عدد السجلات المعروضة من الإجمالي" },
      { key: "um_actions_no_match",      desc: "رسالة عدم تطابق التصفية" },
      { key: "um_actions_filter_types",  desc: "عنوان تصفية نوع الإجراء" },
      { key: "um_actions_filter_actor",  desc: "عنوان تصفية المستخدم" },
      { key: "um_actions_filter_from",   desc: "عنوان تصفية «من تاريخ»" },
      { key: "um_actions_filter_to",     desc: "عنوان تصفية «إلى تاريخ»" },
      { key: "um_actions_filter_search", desc: "عنوان البحث الحر في السجل" },
      { key: "um_actions_filter_reset",  desc: "زر إعادة ضبط التصفية" },
      { key: "um_actions_filter_active", desc: "شارة «التصفية مُفعّلة»" },
      { key: "um_actions_filter_high_volume_hint", desc: "تنبيه الأنواع عالية العدد" },
      { key: "um_actions_col_time",    desc: "عمود الوقت في سجل الإجراءات" },
      { key: "um_actions_col_actor",   desc: "عمود المستخدم في سجل الإجراءات" },
      { key: "um_actions_col_role",    desc: "عمود الدور في سجل الإجراءات" },
      { key: "um_actions_col_action",  desc: "عمود الإجراء في سجل الإجراءات" },
      { key: "um_actions_col_target",  desc: "عمود الهدف في سجل الإجراءات" },
      { key: "um_actions_col_month",   desc: "عمود الشهر في سجل الإجراءات" },
      { key: "um_actions_col_details", desc: "عمود التفاصيل في سجل الإجراءات" },
      { key: "um_action_type_user_deleted",               desc: "تسمية إجراء: حذف مستخدم" },
      { key: "um_action_type_user_created",               desc: "تسمية إجراء: إنشاء مستخدم" },
      { key: "um_action_type_permission_changed",         desc: "تسمية إجراء: تغيير صلاحية صفحة" },
      { key: "um_action_type_feature_permission_changed", desc: "تسمية إجراء: تغيير صلاحية ميزة" },
      { key: "um_action_type_sample_drawn",                desc: "تسمية إجراء: سحب عينة" },
      { key: "um_action_type_distribution_bulk_assigned", desc: "تسمية إجراء: توزيع جماعي" },
      { key: "um_action_type_referral_approved",          desc: "تسمية إجراء: اعتماد إحالة" },
      { key: "um_action_type_referral_denied",            desc: "تسمية إجراء: رفض إحالة" },
      { key: "um_action_type_replacement_approved",       desc: "تسمية إجراء: اعتماد استبدال" },
      { key: "um_action_type_replacement_denied",         desc: "تسمية إجراء: رفض استبدال" },
      { key: "um_action_type_reopen_approved",            desc: "تسمية إجراء: اعتماد إعادة فتح" },
      { key: "um_action_type_reopen_denied",              desc: "تسمية إجراء: رفض إعادة فتح" },
      { key: "um_action_type_answer_reopened",            desc: "تسمية إجراء: إعادة فتح إجابة" },
      { key: "um_action_type_month_closed",               desc: "تسمية إجراء: إقفال شهر" },
      { key: "um_action_type_month_reopened",             desc: "تسمية إجراء: إعادة فتح شهر" },
      { key: "um_action_type_backup_restored",            desc: "تسمية إجراء: استرجاع نسخة احتياطية" },
    ],
  },
];

// ── generated fallback group ──────────────────────────────────────────────────
// LABEL_GROUPS above is hand-curated, so any key added to DEFAULT_LABELS without
// also adding a row here would silently be unreachable from the editor. Close
// that gap for good: claim every remaining DEFAULT_LABELS key into one "أخرى"
// (Other) group, generated rather than hand-described, so it can never miss a
// future key. Covered by index.test.tsx asserting the two sets are exhaustive.

const CLAIMED_LABEL_KEYS = new Set<LabelKey>(
  LABEL_GROUPS.flatMap((group) => group.keys.map((k) => k.key))
);

/** "sample_approval_intro" → "sample approval intro" — mechanical, invents no copy. */
function humanizeLabelKey(key: string): string {
  return key.replace(/_/g, " ");
}

export const OTHER_LABEL_KEYS: LabelKey[] = (
  Object.keys(DEFAULT_LABELS) as LabelKey[]
).filter((key) => !CLAIMED_LABEL_KEYS.has(key));

const OTHER_LABEL_GROUP: LabelGroup = {
  icon:  <MoreHorizontal size={18} />,
  title: "أخرى",
  keys:  OTHER_LABEL_KEYS.map((key) => ({ key, desc: humanizeLabelKey(key) })),
};

// Rendered list: the curated groups, plus the generated catch-all only when it
// actually has something to show (keeps a future 100%-covered state from
// rendering an empty "أخرى" section).
const ALL_LABEL_GROUPS: LabelGroup[] =
  OTHER_LABEL_GROUP.keys.length > 0 ? [...LABEL_GROUPS, OTHER_LABEL_GROUP] : LABEL_GROUPS;

// ── row component ─────────────────────────────────────────────────────────────

function LabelRow({
  labelKey,
  desc,
  canEdit,
}: {
  labelKey: LabelKey;
  desc: string;
  canEdit: boolean;
}) {
  // Both reads are SUBSCRIBED (`useLabels` / `useIsCustomized`), and that is
  // the whole point: this row writes the label store on save and reset, so a
  // row that read it with a bare `getLabels()` / `isCustomized()` call could
  // not see its own change — the reset button stayed disabled and the
  // `is-custom` / «الافتراضي:» markers never appeared until the page was
  // remounted. (Nothing forced a re-render either: the React Compiler is free
  // to hoist a call whose only argument is a constant prop.)
  const current = useLabels()[labelKey];
  const custom  = useIsCustomized(labelKey);
  const [val, setVal] = useState<string>(current);
  const [saved, setSaved] = useState(false);
  const { directoryHandle } = useWorkspace();
  const session = readSession();
  const actor = session?.username ?? "unknown";
  const actorRole = session?.role ?? "unknown";

  // Resync the visible input when the label changes externally (e.g. "استعادة
  // الكل" while this row's section stays open) — otherwise the input keeps
  // showing stale text even though isCustomized()/DEFAULT_LABELS already updated.
  // Adjusted during render (not in an effect) per React's "you might not need
  // an effect" pattern, so it can't trigger a second, avoidable render pass.
  const [prevCurrent, setPrevCurrent] = useState(current);
  if (prevCurrent !== current) {
    setPrevCurrent(current);
    setVal(current);
  }

  const save = useCallback(() => {
    if (!canEdit) return;
    // No-op blur (focus in/out without an actual edit, or retyping the same
    // text): skip the localStorage write, the exportLabelsSnapshot disk
    // round-trip, and the "saved" badge flash — nothing changed.
    if (val === getLabels()[labelKey]) return;
    setLabel(labelKey, val);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
    if (directoryHandle) void exportLabelsSnapshot(directoryHandle);
    // The VALUE is not recorded — a label override can be an arbitrarily long
    // paragraph of Arabic and there can be hundreds of them, and the auditable
    // fact is which key an admin changed, not what they changed it to (the
    // snapshot on disk holds that).
    recordAction(directoryHandle, actor, actorRole, "label-override-changed", { target: labelKey, details: { mode: "set" } });
  }, [canEdit, labelKey, val, directoryHandle, actor, actorRole]);

  const reset = useCallback(() => {
    if (!canEdit) return;
    resetLabel(labelKey);
    setVal(DEFAULT_LABELS[labelKey]);
    if (directoryHandle) void exportLabelsSnapshot(directoryHandle);
    recordAction(directoryHandle, actor, actorRole, "label-override-changed", { target: labelKey, details: { mode: "reset" } });
  }, [canEdit, labelKey, directoryHandle, actor, actorRole]);

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") save();
    if (e.key === "Escape") { setVal(getLabels()[labelKey]); }
  };

  return (
    <div className={`settings-label-row${custom ? " is-custom" : ""}`}>
      {/* Column 1: description + key + default */}
      <div className="settings-label-meta">
        <label
          className="settings-label-desc"
          htmlFor={`label-setting-${labelKey}`}
        >
          {desc}
        </label>
        <span className="settings-label-key">{labelKey}</span>
        {custom && (
          <span className="settings-label-default">
            الافتراضي: {DEFAULT_LABELS[labelKey]}
          </span>
        )}
      </div>
      {/* Column 2: input + saved badge + reset */}
      <div className="settings-label-control">
        <input
          id={`label-setting-${labelKey}`}
          type="text"
          className={`settings-label-input${custom ? " is-custom" : ""}`}
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={save}
          onKeyDown={handleKey}
          disabled={!canEdit}
          title={!canEdit ? "هذه الصفحة متاحة للعرض فقط" : undefined}
          dir="rtl"
        />
        {saved && <span className="settings-saved-badge"><Check size={12} style={{ verticalAlign: "middle", marginInlineEnd: 3 }} /> تم</span>}
        <button
          type="button"
          className="settings-reset-btn"
          onClick={reset}
          disabled={!canEdit || !custom}
          title="استعادة القيمة الافتراضية"
          aria-label={`استعادة القيمة الافتراضية للحقل: ${desc}`}
        >
          <RotateCcw size={13} aria-hidden />
        </button>
      </div>
    </div>
  );
}

// ── settings page ─────────────────────────────────────────────────────────────

function SettingsPage() {
  const labels = useLabels(); // re-render when any label changes
  const [confirmReset, setConfirmReset] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(() => new Set());
  const { directoryHandle } = useWorkspace();
  const { canMutate } = usePermissions();
  const canEditLabels = canMutate("edit-interface-labels");

  // Label overrides live only in localStorage, which a neighbouring app on
  // the shared file:// origin can wipe. Detect that loss (as opposed to a
  // first run, or a deliberate reset) by comparing what is left locally
  // against the workspace's own snapshot, and — only on an explicit click,
  // never automatically — offer to restore from it.
  const [restoreOffer, setRestoreOffer] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);

  useEffect(() => {
    if (!directoryHandle || !canEditLabels) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRestoreOffer(false);
      return;
    }
    let cancelled = false;
    void readLabelsSnapshotOverrideCount(directoryHandle).then((snapshotOverrideCount) => {
      if (cancelled) return;
      const localOverrideCount = Object.keys(getCustomLabelOverrides()).length;
      setRestoreOffer(shouldOfferLabelRestore({ localOverrideCount, snapshotOverrideCount }));
    });
    return () => {
      cancelled = true;
    };
  }, [directoryHandle, canEditLabels]);

  async function handleRestoreLabels() {
    if (!directoryHandle || restoring) return;
    setRestoring(true);
    setRestoreFailed(false);
    try {
      // Finding 4: importLabelsSnapshot never throws -- it catches internally
      // and returns 0 on a missing/unreadable snapshot. Unconditionally
      // clearing the offer here would make a failed read look identical to
      // success: the offer just vanishes with nothing restored. Only treat a
      // positive applied-count as success (consistent with the reset flow's
      // storage_reset_partial_failure handling one file over).
      const applied = await importLabelsSnapshot(directoryHandle);
      if (applied > 0) {
        setRestoreOffer(false);
      } else {
        setRestoreFailed(true);
      }
    } finally {
      setRestoring(false);
    }
  }

  function handleResetAll() {
    if (!canEditLabels) return;
    if (!confirmReset) { setConfirmReset(true); return; }
    resetAllLabels();
    setConfirmReset(false);
    if (directoryHandle) void exportLabelsSnapshot(directoryHandle);
    const session = readSession();
    recordAction(directoryHandle, session?.username ?? "unknown", session?.role ?? "unknown",
      "label-override-changed", { details: { mode: "reset-all" } });
  }

  function toggleSection(title: string) {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });
  }

  const customCount = (Object.keys(DEFAULT_LABELS) as LabelKey[]).filter(isCustomized).length;

  return (
    <div className="settings-root">
      <div className="settings-root-inner">
        <PageHeader
          eyebrow={getLabels().page_settings_eyebrow}
          title={getLabels().page_settings_title}
          subtitle={getLabels().page_settings_subtitle}
        >
          {customCount > 0 && (
            <button
              type="button"
              className="settings-reset-all-btn"
              onClick={handleResetAll}
              disabled={!canEditLabels}
            >
              {confirmReset ? <><AlertTriangle size={14} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} /> تأكيد الاستعادة؟</> : <><RotateCcw size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} /> استعادة الكل ({customCount} تعديل)</>}
            </button>
          )}
        </PageHeader>
      </div>

      <div className="settings-category">
        <div className="settings-category-header">
          <span className="settings-category-icon"><Tag size={20} /></span>
          <div>
            <h2 className="settings-category-title">التسميات والعناوين</h2>
            <p className="settings-category-desc">تعديل نصوص الواجهة وعناوين الصفحات والأعمدة والأزرار</p>
          </div>
          {customCount > 0 && (
            <span className="settings-category-badge">{customCount} معدّل</span>
          )}
        </div>

        <div className="settings-category-body">
          {ALL_LABEL_GROUPS.map((group) => {
            const isOpen = openSections.has(group.title);
            const groupCustomCount = group.keys.filter((k) => isCustomized(k.key)).length;
            return (
              <div key={group.title} className={`settings-section${isOpen ? " is-open" : ""}`}>
                <button
                  type="button"
                  className="settings-section-header"
                  onClick={() => toggleSection(group.title)}
                  aria-expanded={isOpen}
                >
                  <span className="settings-section-icon">{group.icon}</span>
                  <h3 className="settings-section-title">{group.title}</h3>
                  <span className="settings-section-meta">
                    <span className="settings-section-count-items">{group.keys.length} حقل</span>
                    {groupCustomCount > 0 && (
                      <span className="settings-section-count">{groupCustomCount} معدّل</span>
                    )}
                  </span>
                  <span className={`settings-section-chevron${isOpen ? " open" : ""}`}><ChevronRight size={14} /></span>
                </button>
                {isOpen && (
                  <div className="settings-section-body">
                    {group.keys.map(({ key, desc }) => (
                      <LabelRow key={key} labelKey={key} desc={desc} canEdit={canEditLabels} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {restoreOffer && (
        <div className="settings-restore-section">
          <div className="settings-restore-notice">
            <div className="settings-restore-notice-header">
              <AlertTriangle size={20} />
              <h2>{labels.storage_labels_lost_title}</h2>
            </div>
            <p className="settings-restore-notice-body" dir="rtl">
              {labels.storage_labels_lost_body}
            </p>
            {restoreFailed && (
              <p className="settings-restore-notice-error" role="alert" dir="rtl">
                {labels.storage_labels_restore_failed}
              </p>
            )}
            <button
              type="button"
              className="settings-restore-btn"
              onClick={handleRestoreLabels}
              disabled={restoring}
            >
              {labels.storage_labels_restore_button}
            </button>
          </div>
        </div>
      )}

      <AdminAccountSection />
      <UiScaleSection />
      <SyncIntervalSection />
      <ErrorLogSection />
      <StorageSection />
      <DecisionRepairSection />
      <AnswerRelinkSection />
      <BlankAnswerSection />
      <TemplateRepairSection />
      <PopulationRecoverySection />
      <MergeMonthSection />
      <ExcelRowsIntoMonthSection />
      <SplitMonthSection />
      <DeleteMonthSection />
      <MinAppVersionSection />
      <AboutSection />
    </div>
  );
}

export default SettingsPage;
