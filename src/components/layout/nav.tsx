"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { logout } from "@/actions/auth";
import { cn, displayName } from "@/lib/utils";
import { Logo } from "./logo";
import { QuickSearch, openQuickSearch } from "./quick-search";

type NavUser = { name: string; role: string; teams: string[]; donations?: boolean };

export function Nav({ user, initialUnread }: { user: NavUser; initialUnread: number }) {
  const pathname = usePathname();
  const router = useRouter();
  const [unread, setUnread] = useState(initialUnread);
  const [toast, setToast] = useState<{ title: string; body?: string; ticketId?: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const ctx = () => new (window.AudioContext || (window as any).webkitAudioContext)();
    (window as any).__playSound = (type: "default" | "emergency" = "default") => {
      try {
        const audioCtx = ctx();
        const beeps = type === "emergency" ? 3 : 1;
        const freq = type === "emergency" ? 880 : 660;
        for (let i = 0; i < beeps; i++) {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.connect(gain); gain.connect(audioCtx.destination);
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.001, audioCtx.currentTime + i * 0.25);
          gain.gain.exponentialRampToValueAtTime(0.2, audioCtx.currentTime + i * 0.25 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + i * 0.25 + 0.18);
          osc.start(audioCtx.currentTime + i * 0.25);
          osc.stop(audioCtx.currentTime + i * 0.25 + 0.2);
        }
      } catch {}
    };
  }, []);

  // إشعارات: سؤال خفيف كل 20 ثانية (بيكمل يشتغل عادي بعد أي restart للسيرفر)
  useEffect(() => {
    let since = new Date().toISOString();
    let stopped = false;
    async function poll() {
      try {
        const res = await fetch(`/api/notifications?since=${encodeURIComponent(since)}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        since = data.now;
        setUnread(data.unread);
        if (data.fresh?.length) {
          const first = data.fresh[0];
          setToast({ title: first.title, body: first.body ?? undefined, ticketId: first.ticketId ?? undefined });
          setTimeout(() => setToast(null), 6000);
          const urgent = data.fresh.some((n: { type: string }) => n.type === "emergency" || n.type === "sla_breached");
          (window as any).__playSound?.(urgent ? "emergency" : "default");
          if ("Notification" in window && Notification.permission === "granted") {
            for (const n of data.fresh) new Notification(n.title, { body: n.body ?? "" });
          }
          router.refresh();
        }
      } catch {}
    }
    const t = setInterval(() => { if (!stopped) poll(); }, 20_000);
    return () => { stopped = true; clearInterval(t); };
  }, [router]);

  useEffect(() => {
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  // مجموعات التنقل - كل مجموعة بينها فاصل
  const primaryNav = [
    { href: "/dashboard", label: "الرئيسية", icon: HomeIcon },
    { href: "/tickets",   label: "التذاكر",  icon: TicketIcon },
    { href: "/approvals", label: "الموافقات", icon: DocIcon },
    { href: "/devices",   label: "الأجهزة",  icon: HeartIcon },
    // التبرعات العينية: لفرق التبرعات والمدير بس
    ...(user.donations ? [{ href: "/donations", label: "التبرعات", icon: GiftIcon }] : []),
  ];
  const utilityNav = [
    { href: "/notifications", label: "الإشعارات", icon: BellIcon, badge: unread },
  ];
  const adminNav = user.role === "manager" ? [
    { href: "/admin/teams", label: "الفرق", icon: UsersIcon },
    { href: "/admin/users", label: "المستخدمون", icon: UserIcon },
    { href: "/admin/reports", label: "التقارير", icon: ChartIcon },
    { href: "/admin/audit", label: "السجل", icon: LogIcon },
    { href: "/admin/settings", label: "الإعدادات", icon: GearIcon },
  ] : [];
  const roleAr = user.role === "manager" ? "المدير" : user.role === "supervisor" ? "المشرف" : user.role === "agent" ? "الموظف" : "المشاهد";

  const isActive = (href: string) =>
    pathname === href || (href !== "/dashboard" && pathname.startsWith(href));

  return (
    <>
      <nav className="sticky top-0 z-40 px-2 pt-2 no-print sm:px-4 sm:pt-3">
        <div className={cn("nav-ink mx-auto flex h-[62px] max-w-[1400px] items-center gap-2 rounded-2xl px-3 transition-all duration-300 sm:px-4", scrolled && "nav-ink-scrolled")}>
          {/* Logo */}
          <Link href="/dashboard" className="shrink-0 group">
            <div className="transition-transform duration-200 group-hover:scale-105">
              <Logo size={38} onDark />
            </div>
          </Link>

          {/* Primary Navigation */}
          <div className="mr-2 hidden items-center gap-0.5 rounded-xl bg-white/[0.06] p-1 ring-1 ring-white/10 lg:flex">
            {primaryNav.map((it) => (
              <NavLink key={it.href} {...it} active={isActive(it.href)} />
            ))}
          </div>

          {/* Divider */}
          <div className="hidden lg:block h-6 w-px bg-white/15" />

          {/* Utility Navigation */}
          <div className="hidden lg:flex items-center gap-1">
            {utilityNav.map((it) => (
              <NavLink key={it.href} {...it} active={isActive(it.href)} />
            ))}
          </div>

          {/* Admin Section — قائمة واحدة «الإدارة» بدل أيقونات كتير */}
          {adminNav.length > 0 && (
            <div className="relative hidden lg:block">
              <button type="button" onClick={() => setAdminOpen(!adminOpen)} aria-expanded={adminOpen}
                className={cn("flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-all duration-200",
                  adminNav.some((it) => isActive(it.href)) ? "bg-white text-ink-900 shadow-sm" : "text-white/75 hover:bg-white/10 hover:text-white")}>
                <GearIcon className="h-4 w-4" />
                <span className="hidden xl:inline">الإدارة</span>
                <svg viewBox="0 0 24 24" className={cn("h-3.5 w-3.5 opacity-70 transition-transform", adminOpen && "rotate-180")} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
              </button>
              {adminOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setAdminOpen(false)} />
                  <div className="absolute right-0 top-12 z-50 w-52 animate-fade-in-up rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xl shadow-ink-950/20">
                    {adminNav.map((it) => (
                      <Link key={it.href} href={it.href} onClick={() => setAdminOpen(false)}
                        className={cn("flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm transition-colors",
                          isActive(it.href) ? "bg-brand-50 font-semibold text-brand-800" : "text-slate-700 hover:bg-slate-100")}>
                        <it.icon className={cn("h-4 w-4", isActive(it.href) ? "text-brand-600" : "text-slate-400")} />{it.label}
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Spacer */}
          <div className="flex-1" />

          {/* Quick Action Buttons - "جديد" */}
          <div className="hidden lg:flex items-center gap-2">
            {user.role !== "viewer" && <QuickAdd href="/tickets/new" label="تذكرة جديدة" color="teal" />}
          </div>

          {/* Search — بيفتح البحث السريع (Ctrl+K) */}
          <button type="button" onClick={openQuickSearch} title="بحث (Ctrl+K)" aria-label="بحث"
            className="group flex h-9 shrink-0 items-center gap-2 rounded-full bg-white/10 px-3 text-sm text-white/70 ring-1 ring-white/15 transition-all hover:bg-white/15 hover:text-white min-[1560px]:w-56">
            <SearchIcon className="h-4 w-4 shrink-0" />
            <span className="hidden min-[1560px]:inline">بحث عن تذكرة…</span>
            <kbd className="mr-auto hidden rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-white/60 min-[1560px]:inline" dir="ltr">Ctrl K</kbd>
          </button>

          {/* User Menu */}
          <div className="relative">
            <button
              onClick={() => setMenuOpen(!menuOpen)}
              className="flex items-center gap-2 rounded-full p-1 pl-3 transition-all hover:bg-white/10"
            >
              <span className="hidden text-right leading-tight sm:block">
                <span className="block text-sm font-semibold text-white">{displayName(user.name)}</span>
                <span className="block text-[10.5px] text-white/55">{roleAr}</span>
              </span>
              <span className="relative flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-accent-300 to-accent-500 text-sm font-bold text-ink-950 shadow-sm ring-2 ring-white/30 transition-transform hover:scale-105">
                {user.name.charAt(0)}
                <span className="absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-ink-900" />
              </span>
            </button>

            {menuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                <div className="absolute left-0 top-12 z-50 w-56 origin-top-left animate-fade-in-up rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                  <div className="px-3 py-2 border-b border-slate-100">
                    <div className="text-sm font-semibold text-slate-900">{user.name}</div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {user.role === "manager" ? "المدير" : user.role === "supervisor" ? "المشرف" : user.role === "agent" ? "الموظف" : "المشاهد"}
                      {user.teams.length > 0 && <> — {user.teams.join("، ")}</>}
                    </div>
                  </div>
                  {/* على الشاشات الصغيرة: روابط التنقل داخل القائمة */}
                  <div className="border-b border-slate-100 py-1 lg:hidden">
                    {[...primaryNav, ...utilityNav, ...adminNav].map((it) => (
                      <Link key={it.href} href={it.href} onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100">
                        <it.icon className="h-4 w-4 text-slate-400" />{it.label}
                      </Link>
                    ))}
                    {user.role !== "viewer" && (
                      <Link href="/tickets/new" onClick={() => setMenuOpen(false)}
                        className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                        <PlusIcon className="h-4 w-4" />تذكرة جديدة
                      </Link>
                    )}
                  </div>
                  <Link
                    href="/account"
                    onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-700 transition-colors hover:bg-slate-100"
                  >
                    <UserIcon className="h-4 w-4 text-slate-400" />
                    الحساب
                  </Link>
                  <button
                    onClick={() => logout()}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-red-600 transition-colors hover:bg-red-50"
                  >
                    <LogoutIcon className="h-4 w-4" />
                    تسجيل الخروج
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </nav>

      <QuickSearch canCreate={user.role !== "viewer"} />

      {/* شريط التنقل السفلي — الموبايل والتابلت */}
      <div className="fixed inset-x-0 bottom-0 z-40 px-2 pb-2 lg:hidden no-print">
        <div className="nav-ink nav-ink-scrolled pb-safe mx-auto grid max-w-md grid-cols-5 items-end rounded-2xl px-2 pt-1.5">
          <TabLink href="/dashboard" label="الرئيسية" icon={HomeIcon} active={isActive("/dashboard")} />
          <TabLink href="/tickets" label="التذاكر" icon={TicketIcon} active={isActive("/tickets") && pathname !== "/tickets/new"} />
          {user.role !== "viewer" ? (
            <Link href="/tickets/new" aria-label="تذكرة جديدة" className="-mt-6 flex flex-col items-center gap-0.5">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-lg shadow-black/30 ring-4 ring-ink-900 transition active:scale-95">
                <PlusIcon className="h-6 w-6" />
              </span>
              <span className="text-[10px] font-medium text-white/60">جديدة</span>
            </Link>
          ) : <span />}
          <TabLink href="/notifications" label="الإشعارات" icon={BellIcon} active={isActive("/notifications")} badge={unread} />
          <button type="button" onClick={openQuickSearch} className="flex flex-col items-center gap-0.5 py-1 text-slate-500">
            <SearchIcon className="h-5 w-5" /><span className="text-[10px] font-medium">بحث</span>
          </button>
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div className="fixed top-20 left-4 z-50 max-w-sm animate-slide-in rounded-xl border border-slate-200 bg-white p-4 shadow-2xl">
          <div className="flex items-start gap-2">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-100 text-brand-600">
              <BellIcon className="h-4 w-4" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-slate-900">{toast.title}</div>
              {toast.body && <div className="mt-0.5 text-xs text-slate-600 line-clamp-2">{toast.body}</div>}
              {toast.ticketId && (
                <Link href={`/tickets/${toast.ticketId}`}
                  className="mt-2 inline-block text-xs font-semibold text-brand-600 hover:underline"
                  onClick={() => setToast(null)}>
                  فتح التذكرة ←
                </Link>
              )}
            </div>
            <button onClick={() => setToast(null)} className="shrink-0 text-slate-400 hover:text-slate-600">
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ────────────────────────────────────────────────
// مكوّن رابط الـ Nav — مع hover animation
// ────────────────────────────────────────────────
function NavLink({ href, label, icon: Icon, active, badge }: {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  badge?: number;
}) {
  return (
    <Link
      href={href}
      title={label}
      aria-label={label}
      className={cn(
        "group relative flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-all duration-200",
        active
          ? "bg-white text-ink-900 shadow-sm shadow-black/20"
          : "text-white/75 hover:bg-white/10 hover:text-white"
      )}
    >
      <Icon className={cn("h-4 w-4 transition-transform duration-200", active ? "" : "group-hover:scale-110")} />
      {/* على الشاشات المتوسطة الأيقونة بس — الاسم بيظهر في التلميح */}
      <span className="hidden xl:inline">{label}</span>
      {typeof badge === "number" && badge > 0 && (
        <span className="ml-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white ring-2 ring-ink-900 animate-pulse-scale">
          {badge > 99 ? "99+" : badge}
        </span>
      )}
      {/* underline animation */}
      {!active && (
        <span className="hidden" />
      )}
      {active && (
        <span className="absolute -bottom-[5px] left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-full bg-accent-400" />
      )}
    </Link>
  );
}

function TabLink({ href, label, icon: Icon, active, badge }: {
  href: string; label: string; icon: React.ComponentType<{ className?: string }>; active: boolean; badge?: number;
}) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined}
      className={cn("relative flex flex-col items-center gap-0.5 py-1 transition-colors", active ? "text-white" : "text-white/60")}>
      <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-white/15 text-accent-300")}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="text-[10px] font-medium">{label}</span>
      {typeof badge === "number" && badge > 0 && (
        <span className="absolute right-1/2 top-0 -mr-5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{badge > 99 ? "99+" : badge}</span>
      )}
    </Link>
  );
}

// ────────────────────────────────────────────────
// أزرار الإضافة السريعة — "تذكرة جديدة" و"موافقة جديدة"
// ────────────────────────────────────────────────
function QuickAdd({ href, label, color }: { href: string; label: string; color: "teal" | "gold" }) {
  const styles = color === "teal"
    ? "bg-accent-400 text-ink-950 hover:bg-accent-300 ring-1 ring-accent-300"
    : "bg-accent-50 text-accent-700 hover:bg-accent-500 hover:text-white ring-1 ring-accent-200 hover:ring-accent-500";
  return (
    <Link
      href={href}
      className={cn(
        "group inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-bold shadow-sm shadow-black/20 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md",
        styles
      )}
    >
      <PlusIcon className="h-4 w-4 transition-transform duration-200 group-hover:rotate-90" />
      <span className="hidden xl:inline">{label}</span>
    </Link>
  );
}

// ────────────────────────────────────────────────
// الأيقونات — SVG inline خفيفة الوزن
// ────────────────────────────────────────────────
function HomeIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>;
}
function TicketIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/><path d="M13 5v2M13 17v2M13 11v2"/></svg>;
}
function DocIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15l2 2 4-4"/></svg>;
}
function BellIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>;
}
function UsersIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>;
}
function ChartIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>;
}
function GearIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>;
}
function LogIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/></svg>;
}
function UserIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>;
}
function LogoutIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>;
}
function SearchIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>;
}
function PlusIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" {...p}><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>;
}
function HeartIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/><path d="M8 12h2l1.5-3 2 5 1.5-2h1.5"/></svg>;
}
function GiftIcon(p: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>;
}
