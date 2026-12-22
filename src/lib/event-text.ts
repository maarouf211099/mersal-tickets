// نصوص الأحداث بالعربي — مشتركة بين سجل التذكرة والسجل العام للنظام

type Meta = Record<string, unknown>;
const list = (v: unknown) => (Array.isArray(v) ? v.join(" + ") : String(v ?? ""));
const withNote = (s: string, note: unknown) => (note ? `${s} — "${note}"` : s);
const clip = (v: unknown, n = 300) => { const t = String(v ?? ""); return t.length > n ? t.slice(0, n) + "…" : t; };

export function describeEvent(action: string, metadata: unknown): string {
  const m = (metadata ?? {}) as Meta;
  switch (action) {
    case "created": return `أُنشئت التذكرة وحُوِّلت إلى ${m.to}`;
    case "transferred": return withNote(
      `حُوِّلت من ${list(m.from) || "—"} إلى ${m.to}${m.researchType ? ` (${m.researchType})` : ""}${m.slaHours ? ` — مهلة الإنجاز أصبحت ${m.slaHours} ساعة من وقت التحويل` : ""}`, m.note);
    case "triaged": return withNote(`صنّفها طبيب الخط الساخن حالةً ${m.level === "urgent" ? "عاجلة" : "طارئة"}${m.slaClass ? ` — تصنيف ${m.slaClass}` : ""} ← ${list(m.to)}`, m.note);
    case "research_accepted": return withNote(`قبلت الأبحاث الحالة ← ${list(m.to)}`, m.comment);
    case "mersal_decision": return withNote(`${m.source === "cases" ? `🗂️ من سيستم الحالات${m.by ? ` (${m.by})` : ""} — ` : ""}قرار مرسال: ${m.label ?? ""}${m.amount ? ` (المساهمة: ${m.amount} — المعدل: ${m.rate ?? "—"}${m.rate && m.duration ? ` — مدة القرار: ${m.duration}` : ""})` : ""} ← ${m.to ?? ""}`, m.comment);
    case "mersal_preliminary": return withNote(`${m.source === "cases" ? `🗂️ من سيستم الحالات${m.by ? ` (${m.by})` : ""} — ` : ""}✅ موافقة مبدئية من قرارات مرسال ← ${m.to ?? ""} (القرار النهائي لسه)`, m.comment);
    case "case_decision_synced": return m.skipped ? "القرار متسجل على التذكرة فقط — لا يُسجَّل في سيستم الحالات" : `القرار اتسجل في قرارات الحالة ${m.code ?? ""} في سيستم الحالات${m.retry ? " (بعد إعادة المحاولة)" : ""}${m.duplicate ? " — كان متسجل هناك قبل كده" : ""}`;
    case "case_decision_sync_failed": return m.final
      ? `⚠️ القرار ماتسجلش في سيستم الحالات نهائيًا (${m.code ?? ""}): ${m.error ?? ""} — سجّله يدوي في ملف الحالة`
      : `القرار ماتسجلش في سيستم الحالات (${m.code ?? ""}): ${m.error ?? ""}${m.queued ? " — هيتعاد لوحده" : ""}`;
    case "case_medical_synced": return `🩺 التحديث اتسجل في الجزء الطبي للحالة ${m.code ?? ""} في سيستم الحالات${m.retry ? " (بعد إعادة المحاولة)" : ""}${m.duplicate ? " — كان متسجل هناك قبل كده" : ""}`;
    case "case_medical_sync_failed": return m.final
      ? `⚠️ تحديث طبيب المتابعة ماتسجلش في سيستم الحالات نهائيًا (${m.code ?? ""}): ${m.error ?? ""} — سجّله يدوي في ملف الحالة`
      : `تحديث طبيب المتابعة ماتسجلش في سيستم الحالات (${m.code ?? ""}): ${m.error ?? ""}${m.queued ? " — هيتعاد لوحده" : ""}`;
    case "case_registered": return m.existing
      ? `🗂️ الحالة موجودة في سيستم الحالات بكود ${m.code ?? ""}${m.why === "nationalId" ? " (نفس الرقم القومي)" : ""} — اتربطت بالتذكرة`
      : `🗂️ اتسجلت حالة جديدة في سيستم الحالات بكود ${m.code ?? ""}${m.service ? ` — الخدمة: ${m.service}` : ""}`;
    case "case_register_failed": return `⚠️ الحالة ماتسجلتش في سيستم الحالات: ${m.error ?? ""} — سجّلها من هناك واكتب الكود في التذكرة`;
    case "bulk_assigned": return `أُسندت إلى ${m.to ?? "—"} (توزيع جماعي)`;
    case "stage_sla_breached": return `⏰ عدّت مهلة ${m.label ?? ""} (تصنيف ${m.slaClass ?? ""})`;
    case "sla_class_changed": return `تصنيف الـSLA اتغيّر من ${m.from ?? "—"} إلى ${m.to ?? "—"}`;
    case "research_rejected": return withNote("رفضت الأبحاث الحالة وأُغلقت التذكرة", m.comment);
    case "closed": return withNote(`${m.source === "cases" ? `🗂️ من سيستم الحالات${m.by ? ` (${m.by})` : ""} — ` : ""}أُغلقت التذكرة${m.category ? ` — ${m.category}` : ""}`, m.reason);
    case "received": {
      const mins = Number(m.slaMinutes ?? 0);
      return `📥 استلم التذكرة${mins ? ` — بدأت مهلة الإنجاز من جديد (${mins >= 60 ? `${Math.round(mins / 60)} ساعة` : `${mins} دقيقة`})` : ""}`;
    }
    case "reopened": return withNote("أُعيد فتح التذكرة", m.note);
    case "assigned": return m.to ? `أُسندت إلى ${m.to}` : "أُلغي الإسناد";
    case "attachment_added": return `أُضيف مرفق: ${list(m.files)}`;
    case "sla_breached": return "⛔ تجاوزت التذكرة مهلة الإنجاز";
    case "device_stage": {
      const ST: Record<string, string> = {
        doctor_review: "طبيب المتابعة", research_review: "الأبحاث", decisions_review: "قرارات مرسال",
        awaiting_stock: "المشتريات (الجهاز غير متوفر)", awaiting_delivery: "المخزن للصرف", cancelled: "إلغاء الطلب",
      };
      const verb = m.decision === "reject" ? "❌ رفض" : m.decision === "approve" ? "✅ موافقة" : "📦 الجهاز اتوفر";
      return withNote(`${verb} — الطلب انتقل إلى ${ST[String(m.to)] ?? m.to}`, m.note);
    }
    case "device_delivered": return `🩺 اتصرف الجهاز للمريض: ${m.type} — سيريال ${m.serial}${m.packing ? ` — Internal Packing ${m.packing}` : ""}`;
    case "device_returned": return withNote(`↩ الجهاز رجع من المريض (${m.type} — ${m.serial}) واتحوّل للهندسية للفحص`, m.note);
    case "ambulance_sent": return `🚑 أُرسل طلب إسعاف لنظام إسعاف مرسال — بلاغ رقم ${m.remoteId} (${m.service}) بتاريخ ${m.serviceDate}`;
    case "comment_edited":
      return `✏️ عدّل ${m.kind === "note" ? "ملاحظة" : "تحديثًا"}: "${clip(m.from)}" ← "${clip(m.to)}"`;
    case "comment_deleted":
      return `🗑️ حذف ${m.kind === "note" ? "ملاحظة" : "تحديثًا"}: "${clip(m.body)}"`;
    case "details_updated": {
      const changes = (m.changes as { label: string; from: string | null; to: string | null }[]) ?? [];
      return "تعديل البيانات: " + changes.map((c) => `${c.label} (${c.from ?? "—"} ← ${c.to ?? "—"})`).join("، ");
    }
    default: return action;
  }
}

const ROLE_LABELS: Record<string, string> = { manager: "مدير", supervisor: "مشرف", agent: "موظف", viewer: "مشاهد" };

export function describeSystemEvent(action: string, metadata: unknown): string {
  const m = (metadata ?? {}) as Meta;
  const changes = (m.changes as { label: string; from: unknown; to: unknown }[] | undefined) ?? [];
  const changeText = changes.map((c) => `${c.label} (${c.from ?? "—"} ← ${c.to ?? "—"})`).join("، ");
  switch (action) {
    case "login": return "تسجيل دخول";
    case "login_failed": return `محاولة دخول فاشلة باسم المستخدم «${m.username}»`;
    case "password_changed": return "غيّر كلمة المرور الخاصة به";
    case "name_changed": return `غيّر اسمه (${m.from} ← ${m.to})`;
    case "user_created": return `أنشأ المستخدم ${m.name} (@${m.username}) بدور ${ROLE_LABELS[String(m.role)] ?? m.role}`;
    case "user_updated": return `عدّل المستخدم ${m.name} (@${m.username})${changeText ? `: ${changeText}` : ""}`;
    case "password_reset": return `أعاد تعيين كلمة مرور ${m.name} (@${m.username})`;
    case "settings_updated": return "عدّل إعدادات النظام (مهلة الإنجاز / أسباب الإغلاق / الإعلان)";
    case "users_bulk": return `إجراء جماعي على ${m.count} مستخدم: ${m.op}`;
    case "comment_removed": return `حذف تحديثًا كتبه ${m.author} في ${m.ticketNumber}`;
    case "device_added": return `أضاف جهاز ${m.type} — سيريال ${m.serial}`;
    case "device_deleted": return `حذف جهاز ${m.type} — سيريال ${m.serial}`;
    case "users_imported": return `أضاف ${m.created} مستخدمًا دفعة واحدة`;
    case "team_created": return `أنشأ الفريق «${m.name}»`;
    case "team_updated": return `عدّل الفريق «${m.name}»${changeText ? `: ${changeText}` : ""}`;
    case "ticket_deleted": return `حذف التذكرة ${m.ticketNumber} (${m.beneficiaryName}) نهائيًا`;
    case "approval_created": return `أنشأ الموافقة ${m.number} — ${m.patientName}`;
    case "approval_reviewed": return `راجع الموافقة ${m.number}: ${m.status}`;
    case "approval_receipt": return `حدّث بيانات استلام الموافقة ${m.number}`;
    case "approval_deleted": return `حذف الموافقة ${m.number}`;
    case "approval_perms_updated": return `عدّل صلاحيات الموافقات للمستخدم ${m.name}`;
    default: return action;
  }
}
