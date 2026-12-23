import { test } from "node:test";
import assert from "node:assert/strict";
import {
  medicalDoctorLabel,
  slaDeadlineFor, slaApprovedAt, slaMet, slaState, transferTargets, transferTargetsForTicket, triageHolders, researchOutcome,
  identityError, normalizeDigits, parseMentions, slaDeadlineAfterTransfer, slaDeadlineAfterReceive, TEAM, EGYPTIAN, type TeamLite,
} from "./workflow.ts";

const t0 = new Date("2026-01-01T10:00:00Z");
const mins = (n: number) => new Date(t0.getTime() + n * 60_000);

test("SLA durations: new case 48h, follow up 72h, emergency 30m", () => {
  assert.deepEqual(slaDeadlineFor("new_case", t0), mins(48 * 60));
  assert.deepEqual(slaDeadlineFor("follow_up", t0), mins(72 * 60));
  assert.deepEqual(slaDeadlineFor("emergency", t0), mins(30));
});

test("SLA state for open and closed tickets", () => {
  const t = { createdAt: t0, slaDeadline: mins(30), mersalPrelimAt: null, mersalDecidedAt: null };
  assert.equal(slaState(t, mins(10)), "within");
  assert.equal(slaState(t, mins(25)), "warning");
  assert.equal(slaState(t, mins(31)), "breached");
  assert.equal(slaState({ ...t, closedAt: mins(20) }, mins(500)), "met");
  assert.equal(slaState({ ...t, closedAt: mins(40) }, mins(500)), "closed");
});

const team = (id: string, extra: Partial<TeamLite> = {}): TeamLite => ({
  id, code: id, isActive: true, isReceiver: false, transferOnlyFromId: null, ...extra,
});
const teams = [
  team("ALEX", { isReceiver: true }),
  team("EH", { isReceiver: true }),
  team("REG", { isReceiver: true }),
  team("HD", { transferOnlyFromId: "EH" }),
  team("RES", { transferOnlyFromId: "HD" }),
  team("CALL"),
  team("OLD", { isReceiver: true, isActive: false }),
];
const ids = (xs: TeamLite[]) => xs.map((x) => x.id);

test("hotline doctor is only offered to the emergency hotline team", () => {
  assert.deepEqual(ids(transferTargets(teams, ["CALL"], false)), ["ALEX", "EH", "REG"]);
  assert.deepEqual(ids(transferTargets(teams, ["EH"], false, ["EH"])), ["ALEX", "REG", "HD"]);
  assert.ok(ids(transferTargets(teams, [], true)).includes("HD"));
});

test("research team holding a ticket can send it to hotline doctor, Mersal decisions or back to the emergency hotline", () => {
  const real = [
    team("r", { code: TEAM.RESEARCH }), team("hd", { code: TEAM.HOTLINE_DOCTOR, transferOnlyFromId: "eh" }),
    team("dec", { code: TEAM.MERSAL_DECISIONS, isReceiver: true }), team("eh", { code: TEAM.EMERGENCY_HOTLINE, isReceiver: true }),
    team("reg", { code: TEAM.REGISTRATION, isReceiver: true }),
  ];
  assert.deepEqual(ids(transferTargetsForTicket(real, ["r"], false, ["r"])).sort(), ["dec", "eh", "hd"]);
  // مش من الأبحاث، أو التذكرة مش عند الأبحاث، أو مدير → القواعد العادية
  assert.deepEqual(ids(transferTargetsForTicket(real, ["reg"], false, ["r"])).sort(), ["dec", "eh", "reg"]);
  assert.deepEqual(ids(transferTargetsForTicket(real, ["r"], false, ["eh"])).sort(), ["dec", "reg"]);
  assert.ok(ids(transferTargetsForTicket(real, ["r"], true, ["r"])).includes("reg"));
  // رجعت للطوارئ من الأبحاث: الطوارئ تقدر ترجّعها للأبحاث (عدّت عليها قبل كده) — ومن غير ما تعدّي عليها لأ
  assert.ok(ids(transferTargetsForTicket(real, ["eh"], false, ["eh"], "emergency", ["r", "eh"])).includes("r"));
  assert.ok(!ids(transferTargetsForTicket(real, ["eh"], false, ["eh"], "emergency", ["eh"])).includes("r"));
});

test("triage routing", () => {
  assert.deepEqual(triageHolders("emergency"), [TEAM.RESEARCH]);
  assert.deepEqual(triageHolders("urgent").sort(), [TEAM.FOLLOWUP_DOCTOR, TEAM.RESEARCH].sort());
});

test("research decision", () => {
  assert.deepEqual(researchOutcome("rejected"), { close: true, addHolders: [], requiresComment: true });
  assert.deepEqual(researchOutcome("accepted").addHolders, [TEAM.FOLLOWUP_DOCTOR]);
});

test("emergency transferred to registration gets 48h from transfer", () => {
  assert.deepEqual(slaDeadlineAfterTransfer("emergency", TEAM.REGISTRATION, t0), mins(48 * 60));
  assert.equal(slaDeadlineAfterTransfer("emergency", TEAM.ALEXANDRIA, t0), null);
  assert.equal(slaDeadlineAfterTransfer("new_case", TEAM.REGISTRATION, t0), null);
});

test("ticket SLA stops at the preliminary approval, not at the final decision or closing", () => {
  const t = { createdAt: t0, slaDeadline: mins(30), mersalPrelimAt: null as Date | null, mersalDecidedAt: null as Date | null, closedAt: null as Date | null };
  // موافقة مبدئية في الموعد: مش «متأخر» مهما عدّى وقت، والقرار النهائي أو الإغلاق المتأخر مابيغيّرهاش
  const ok = { ...t, mersalPrelimAt: mins(20) };
  assert.equal(slaState(ok, mins(5000)), "approved");
  assert.equal(slaState({ ...ok, mersalDecidedAt: mins(4000) }, mins(5000)), "approved");
  assert.equal(slaState({ ...ok, closedAt: mins(4000) }, mins(5000)), "met");
  assert.equal(slaMet({ ...ok, closedAt: mins(4000) }), true);
  // الموافقة نفسها اتأخرت
  assert.equal(slaState({ ...t, mersalPrelimAt: mins(45) }, mins(50)), "approved_late");
  assert.equal(slaMet({ ...t, mersalPrelimAt: mins(45), closedAt: mins(60) }), false);
  // قرار نهائي على طول من غير موافقة مبدئية
  assert.equal(slaState({ ...t, mersalDecidedAt: mins(25) }, mins(500)), "approved");
  // لسه من غير موافقة: زي ما هي
  assert.equal(slaApprovedAt(t), null);
  assert.equal(slaMet(t), false);
  assert.equal(slaState(t, mins(31)), "breached");
});

test("receiving an emergency restarts its SLA; other types unchanged", () => {
  assert.deepEqual(slaDeadlineAfterReceive("emergency", [TEAM.EMERGENCY_HOTLINE], t0), mins(30));
  assert.deepEqual(slaDeadlineAfterReceive("emergency", [TEAM.REGISTRATION], t0), mins(48 * 60));
  assert.equal(slaDeadlineAfterReceive("new_case", [TEAM.EMERGENCY_HOTLINE], t0), null);
});

test("identity validation", () => {
  assert.equal(identityError(EGYPTIAN, "29001011234567", ""), null);
  assert.ok(identityError(EGYPTIAN, "123", ""));
  assert.equal(identityError(EGYPTIAN, "", ""), null);
  assert.equal(identityError("سوداني", "", ""), null);
  assert.equal(identityError("سوداني", "", "555-12C34567"), null);
  assert.equal(normalizeDigits("٢٩٠٠١٠١١٢٣٤٥٦٧"), "29001011234567");
});

test("mentions", () => {
  assert.deepEqual(parseMentions("@ahmed.atef شوف دي ومعاك @Sara_1."), ["ahmed.atef", "sara_1"]);
  assert.deepEqual(parseMentions("mail me at x@y.com"), []);
});

// ─── SLA الطوارئ بالتصنيف ───
import { planStages, stageMinutes, STAGE_SLA_MINUTES } from "./workflow.ts";

test("stage SLA totals match the document: A=8h, B=24h, C=48h, follow-up 1h", () => {
  for (const [c, total] of [["A", 8], ["B", 24], ["C", 48]] as const) {
    assert.equal((stageMinutes(c, "research") + stageMinutes(c, "decisions")) / 60, total);
  }
  assert.equal(stageMinutes("A", "followup"), 60);
  assert.equal(STAGE_SLA_MINUTES.B.research, 16 * 60);
});

test("stage plan: research → back to emergency keeps the clock → decisions → follow-up hour", () => {
  const T = (h: number) => new Date(Date.UTC(2026, 11, 9, h));
  const base = { closed: false, closedAt: null, finalDecisionAt: null, prelimPending: false };
  // وصلت الأبحاث: تبدأ مرحلة الأبحاث من وقت الوصول
  let p = planStages({ ...base, holderCodes: [TEAM.RESEARCH], visitAt: { [TEAM.RESEARCH]: T(1) }, stages: [] }, T(2));
  assert.deepEqual(p, { end: [], start: [{ stage: "research", at: T(1) }] });
  const research = { stage: "research", startedAt: T(1), endedAt: null as Date | null };
  // رجعت للطوارئ: العدّ يكمل (مفيش قفل ولا بداية جديدة)
  p = planStages({ ...base, holderCodes: [TEAM.EMERGENCY_HOTLINE], visitAt: { [TEAM.RESEARCH]: T(1) }, stages: [research] }, T(3));
  assert.deepEqual(p, { end: [], start: [] });
  // رجعت للأبحاث تاني: نفس المرحلة مكمّلة
  p = planStages({ ...base, holderCodes: [TEAM.RESEARCH], visitAt: { [TEAM.RESEARCH]: T(4) }, stages: [research] }, T(4));
  assert.deepEqual(p, { end: [], start: [] });
  // راحت القرارات: الأبحاث تتقفل والقرارات تبدأ من وصولها
  p = planStages({ ...base, holderCodes: [TEAM.MERSAL_DECISIONS], visitAt: { [TEAM.RESEARCH]: T(4), [TEAM.MERSAL_DECISIONS]: T(5) }, stages: [research] }, T(5));
  assert.deepEqual(p, { end: [{ stage: "research", at: T(5) }], start: [{ stage: "decisions", at: T(5) }] });
  const done = { ...research, endedAt: T(5) }, dec = { stage: "decisions", startedAt: T(5), endedAt: null as Date | null };
  // موافقة مبدئية والتذكرة عند طبيب المتابعة: مهلة القرارات بتتقفل وقت الموافقة المبدئية (بطلب المدير) ومفيش ساعة متابعة لسه
  p = planStages({ ...base, prelimPending: true, prelimAt: T(6), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.MERSAL_DECISIONS]: T(5) }, stages: [done, dec] }, T(6));
  assert.deepEqual(p, { end: [{ stage: "decisions", at: T(6) }], start: [] });
  const decPre = { ...dec, endedAt: T(6) };
  // رجعت للقرارات والقرار النهائي لسه: مفيش مهلة قرارات جديدة (المهلة خلصت عند الموافقة المبدئية)
  p = planStages({ ...base, prelimPending: true, prelimAt: T(6), holderCodes: [TEAM.MERSAL_DECISIONS], visitAt: { [TEAM.MERSAL_DECISIONS]: T(6.5) }, stages: [done, decPre] }, T(6.5));
  assert.deepEqual(p, { end: [], start: [] });
  // القرار النهائي اتسجل بعد الموافقة المبدئية: مهلة القرارات زي ما هي (اتقفلت عند المبدئية) وتبدأ ساعة طبيب المتابعة من القرار النهائي
  p = planStages({ ...base, prelimAt: T(6), finalDecisionAt: T(7), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.MERSAL_DECISIONS]: T(5), [TEAM.FOLLOWUP_DOCTOR]: T(6) }, stages: [done, decPre] }, T(8));
  assert.deepEqual(p, { end: [], start: [{ stage: "followup", at: T(7) }] });
  // مهلة لسه مفتوحة (تذكرة قديمة) وفيها موافقة مبدئية وقرار نهائي: بتتقفل عند الموافقة المبدئية مش القرار النهائي
  p = planStages({ ...base, prelimAt: T(6), finalDecisionAt: T(7), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.MERSAL_DECISIONS]: T(5), [TEAM.FOLLOWUP_DOCTOR]: T(6) }, stages: [done, dec] }, T(8));
  assert.deepEqual(p, { end: [{ stage: "decisions", at: T(6) }], start: [{ stage: "followup", at: T(7) }] });
  // قرار نهائي من غير موافقة مبدئية (تكفل): القرارات تتقفل وقت القرار وتبدأ ساعة طبيب المتابعة منه
  p = planStages({ ...base, finalDecisionAt: T(7), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.MERSAL_DECISIONS]: T(5) }, stages: [done, dec] }, T(8));
  assert.deepEqual(p, { end: [{ stage: "decisions", at: T(7) }], start: [{ stage: "followup", at: T(7) }] });
  // موافقة مبدئية قديمة من جولة فاتت (قبل ما المهلة دي تبدأ): ماتقفلش المهلة الجديدة
  p = planStages({ ...base, prelimAt: T(2), holderCodes: [TEAM.MERSAL_DECISIONS], visitAt: { [TEAM.MERSAL_DECISIONS]: T(5) }, stages: [done, dec] }, T(6));
  assert.deepEqual(p, { end: [], start: [] });
  // استبعاد (راحت Admin الطوارئ): القرارات تتقفل ومفيش ساعة متابعة
  p = planStages({ ...base, finalDecisionAt: T(7), holderCodes: [TEAM.EMERGENCY_ADMIN], visitAt: { [TEAM.MERSAL_DECISIONS]: T(5) }, stages: [done, dec] }, T(8));
  assert.deepEqual(p, { end: [{ stage: "decisions", at: T(7) }], start: [] });
  // إعادة مناقشة: رجعت الأبحاث بعد ما مرحلتها اتقفلت → مرحلة أبحاث جديدة
  p = planStages({ ...base, holderCodes: [TEAM.RESEARCH], visitAt: { [TEAM.RESEARCH]: T(9) }, stages: [done] }, T(9));
  assert.deepEqual(p, { end: [], start: [{ stage: "research", at: T(9) }] });
  // قفل التذكرة بيقفل أي مرحلة مفتوحة بوقت القفل
  p = planStages({ ...base, closed: true, closedAt: T(6), holderCodes: [TEAM.RESEARCH], visitAt: { [TEAM.RESEARCH]: T(1) }, stages: [research] }, T(10));
  assert.deepEqual(p, { end: [{ stage: "research", at: T(6) }], start: [] });
});

// ─── «رجوع لطبيب المتابعة» + طبيب المتابعة يحوّل للأبحاث (بطلب المدير) ───
const fuTeams = [
  team("r", { code: TEAM.RESEARCH, transferOnlyFromId: "hd" }), team("hd", { code: TEAM.HOTLINE_DOCTOR, transferOnlyFromId: "eh" }),
  team("fu", { code: TEAM.FOLLOWUP_DOCTOR, transferOnlyFromId: "hd" }), team("dec", { code: TEAM.MERSAL_DECISIONS, isReceiver: true }),
  team("eh", { code: TEAM.EMERGENCY_HOTLINE, isReceiver: true }),
];

test("research team holding a ticket can also send it back to the follow-up doctor", () => {
  assert.deepEqual(ids(transferTargetsForTicket(fuTeams, ["r"], false, ["r"])).sort(), ["dec", "eh", "fu", "hd"]);
});

test("follow-up doctor holding a ticket can send it to research — even if it never visited research", () => {
  assert.deepEqual(ids(transferTargetsForTicket(fuTeams, ["fu"], false, ["fu"], "emergency", ["dec", "fu"])).sort(), ["dec", "eh", "r"]);
  // التذكرة مش عند طبيب المتابعة → مفيش أبحاث (إلا لو عدّت عليها قبل كده)
  assert.ok(!ids(transferTargetsForTicket(fuTeams, ["fu"], false, ["eh"], "emergency", ["eh"])).includes("r"));
  // الأبحاث ماسكاها أصلًا (عاجلة: الأبحاث وطبيب المتابعة مع بعض) → مش هتظهر تاني
  assert.ok(!ids(transferTargetsForTicket(fuTeams, ["fu"], false, ["r", "fu"], "emergency", ["r", "fu"])).includes("r"));
  // فريق تاني بيتحرك على تذكرة عند طبيب المتابعة → لأ
  assert.ok(!ids(transferTargetsForTicket(fuTeams, ["eh"], false, ["fu"], "emergency", ["dec", "fu"])).includes("r"));
  // تذكرة تبرع → قواعدها بس
  assert.ok(!ids(transferTargetsForTicket(fuTeams, ["fu"], false, ["fu"], "donation", [])).includes("r"));
});

test("stage plan: research → back to the follow-up doctor keeps the research clock; acceptance ends it", () => {
  const T = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
  const base = { closed: false, closedAt: null, finalDecisionAt: null, prelimPending: false };
  const research = { stage: "research", startedAt: T(1), endedAt: null as Date | null };
  // «رجوع لطبيب المتابعة» من الأبحاث (القرار المعلّق اتلغى): العدّ يكمل — مفيش قفل ولا بداية
  let p = planStages({ ...base, researchDecision: null, holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.RESEARCH]: T(1), [TEAM.FOLLOWUP_DOCTOR]: T(3) }, stages: [research] }, T(3));
  assert.deepEqual(p, { end: [], start: [] });
  // رجعت للأبحاث من طبيب المتابعة: نفس المرحلة مكمّلة
  p = planStages({ ...base, researchDecision: "pending", holderCodes: [TEAM.RESEARCH], visitAt: { [TEAM.RESEARCH]: T(4) }, stages: [research] }, T(4));
  assert.deepEqual(p, { end: [], start: [] });
  // الأبحاث قبلت الحالة وراحت لطبيب المتابعة: مرحلة الأبحاث بتخلص
  p = planStages({ ...base, researchDecision: "accepted", holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.RESEARCH]: T(4), [TEAM.FOLLOWUP_DOCTOR]: T(5) }, stages: [research] }, T(5));
  assert.deepEqual(p, { end: [{ stage: "research", at: T(5) }], start: [] });
  // الأبحاث حوّلتها لفريق تاني خالص (مش رجوع): بتخلص زي الأول
  p = planStages({ ...base, researchDecision: null, holderCodes: [TEAM.REGISTRATION], visitAt: { [TEAM.RESEARCH]: T(1) }, stages: [research] }, T(6));
  assert.deepEqual(p, { end: [{ stage: "research", at: T(6) }], start: [] });
});

test("stage plan: follow-up hour starts only right after the final decision — not when the doctor gets the ticket days later", () => {
  const T = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
  const base = { closed: false, closedAt: null, prelimPending: false };
  const decDone = { stage: "decisions", startedAt: T(1), endedAt: T(2) };
  // قرار نهائي (استبعاد) زمان ومفيش ساعة متابعة — بعدين إعادة مناقشة ورجعت لطبيب المتابعة من الأبحاث → مفيش ساعة متابعة «متأخرة» من القرار القديم
  let p = planStages({ ...base, finalDecisionAt: T(2), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.FOLLOWUP_DOCTOR]: T(30) }, stages: [decDone] }, T(30));
  assert.deepEqual(p, { end: [], start: [] });
  // التكفل نفسه (طبيب المتابعة مسكها وقت القرار) → ساعة المتابعة من القرار
  p = planStages({ ...base, finalDecisionAt: T(2), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.FOLLOWUP_DOCTOR]: T(2) }, stages: [decDone] }, T(2));
  assert.deepEqual(p, { end: [], start: [{ stage: "followup", at: T(2) }] });
  // عاجلة: طبيب المتابعة ماسكها من الأول (قبل القرار) → ساعة المتابعة من القرار برضه
  p = planStages({ ...base, finalDecisionAt: T(2), holderCodes: [TEAM.FOLLOWUP_DOCTOR], visitAt: { [TEAM.FOLLOWUP_DOCTOR]: T(0) }, stages: [decDone] }, T(3));
  assert.deepEqual(p, { end: [], start: [{ stage: "followup", at: T(2) }] });
});

test("فريق المفوضية مابيحوّلش للأبحاث ولا للقرارات", () => {
  const mk = (id: string, code: string | null, name: string, isReceiver = true, transferOnlyFromId: string | null = null) =>
    ({ id, code, name, isActive: true, isReceiver, transferOnlyFromId });
  const teams = [
    mk("c", "COMM", "فريق المفوضية"), mk("eh", TEAM.EMERGENCY_HOTLINE, "خط طوارئ مرسال"),
    mk("d", TEAM.MERSAL_DECISIONS, "قرارات مرسال"), mk("r", TEAM.RESEARCH, "الأبحاث", false, "hd"), mk("hd", TEAM.HOTLINE_DOCTOR, "طبيب", false, "eh"),
  ];
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
  // المفوضية ماسكة التذكرة والأبحاث عدّت عليها قبل كده
  assert.deepEqual(ids(transferTargetsForTicket(teams, ["c"], false, ["c"], "emergency", ["r"])), ["eh"]);
  // المدير عادي
  assert.ok(ids(transferTargetsForTicket(teams, ["c"], true, ["c"], "emergency", ["r"])).includes("d"));
  // خط الطوارئ لسه بيحوّل للقرارات
  assert.ok(ids(transferTargetsForTicket(teams, ["eh"], false, ["eh"], "emergency")).includes("d"));
});

test("medicalDoctorLabel: طبيب المتابعة وطبيب الخط الساخن", () => {
  assert.equal(medicalDoctorLabel([TEAM.FOLLOWUP_DOCTOR]), "طبيب المتابعة");
  assert.equal(medicalDoctorLabel([TEAM.HOTLINE_DOCTOR]), "طبيب الخط الساخن");
  // اللي مش في فريق الأطباء (حتى المدير) مايتبعتش — ولو التذكرة عند الطبيب
  assert.equal(medicalDoctorLabel([]), null);
  assert.equal(medicalDoctorLabel([TEAM.RESEARCH, TEAM.MERSAL_DECISIONS, null]), null);
});
