"use client";
import { useState } from "react";
import { Input, Label, Select } from "@/components/ui/form";

export type CaseRegProps = { lookups: { governorates: string[]; religions: string[]; services: string[] } | null };

// 🗂️ تسجيل الحالة في سيستم الحالات مع التذكرة (لو مفيش كود) — الاسم والتليفون والسن والنوع والجنسية والرقم القومي والتفاصيل
// بتتاخد من «بيانات المستفيد»، والكود اللي بيطلع بيتحفظ على التذكرة. الخدمة: من خدمات الطوارئ أو فاضية.
export function CaseRegisterFields({ lookups, defaultOn, toggle = true }: CaseRegProps & { defaultOn: boolean; toggle?: boolean }) {
  const [onState, setOn] = useState(defaultOn);
  const on = toggle ? onState : true;
  const L = lookups;
  return (
    <div className="space-y-4">
      {toggle && <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-violet-200 bg-violet-50/50 p-3">
        <input type="checkbox" name="caseReg" value="1" checked={on} onChange={(e) => setOn(e.target.checked)} className="mt-1 h-4 w-4 accent-violet-600" />
        <span>
          <span className="font-semibold text-slate-900">🗂️ سجّل الحالة في سيستم الحالات وهاتلها كود</span>
          <span className="block text-xs text-slate-500">الاسم والتليفونات والسن والنوع والجنسية والرقم القومي والتفاصيل بتتاخد من «بيانات المستفيد» — والكود بيتحفظ على التذكرة لوحده.</span>
        </span>
      </label>}
      {on && (
        <div className="animate-expand grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <Label htmlFor="caseGov" required>المحافظة</Label>
            {L?.governorates.length ? (
              <Select id="caseGov" name="caseGov" required defaultValue="">
                <option value="" disabled>اختر...</option>
                {L.governorates.map((g) => <option key={g} value={g}>{g}</option>)}
              </Select>
            ) : <Input id="caseGov" name="caseGov" required />}
          </div>
          <div>
            <Label htmlFor="caseCity" required>المدينة / المركز</Label>
            <Input id="caseCity" name="caseCity" required maxLength={120} />
          </div>
          <div>
            <Label htmlFor="caseRegion">المنطقة</Label>
            <Input id="caseRegion" name="caseRegion" maxLength={120} placeholder="لو فاضية = المدينة" />
          </div>
          <div>
            <Label htmlFor="caseReligion" required>الديانة</Label>
            {L?.religions.length ? (
              <Select id="caseReligion" name="caseReligion" required defaultValue="">
                <option value="" disabled>اختر...</option>
                {L.religions.map((r) => <option key={r} value={r}>{r}</option>)}
              </Select>
            ) : <Input id="caseReligion" name="caseReligion" required />}
          </div>
          <div className="md:col-span-2">
            <Label htmlFor="caseService">الخدمة (طوارئ)</Label>
            <Select id="caseService" name="caseService" defaultValue="">
              <option value="">— من غير خدمة —</option>
              {(L?.services.length ? L.services : ["علاج طوارئ", "طوارئ حوادث"]).map((sv) => <option key={sv} value={sv}>{sv}</option>)}
            </Select>
          </div>
          {!L && <p className="md:col-span-2 text-xs text-amber-700">قوايم سيستم الحالات ماوصلتش دلوقتي — اكتب المحافظة والديانة زي ما هي هناك بالظبط.</p>}
        </div>
      )}
    </div>
  );
}
