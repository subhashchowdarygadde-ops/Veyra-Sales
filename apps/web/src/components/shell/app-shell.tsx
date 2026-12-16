"use client";

import { LogOut } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useSession } from "@/lib/session";
import { NAVIGATION } from "@/lib/navigation";
import { useResource } from "@/lib/use-resource";
import s from "./shell.module.css";

export function BrandMark() {
  return (
    <div className={s.brand}>
      <span className={s.mark} aria-hidden>
        V
      </span>
      <span className={s.brandName}>
        VEYRA <span className={s.brandProduct}>Sales</span>
      </span>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { me, can, switchOrganization, signOut } = useSession();
  const pathname = usePathname();
  // Unread notifications: refreshed on every page change and once a minute.
  const unread = useResource<{ unread: number }>("/notifications/unread-count");
  const reloadUnread = unread.reload;
  useEffect(() => {
    void reloadUnread();
    const t = setInterval(() => void reloadUnread(), 60_000);
    return () => clearInterval(t);
  }, [pathname, reloadUnread]);
  const unreadCount = unread.data?.unread ?? 0;

  return (
    <div className={s.layout}>
      <aside className={s.sidebar} aria-label="Main navigation">
        <BrandMark />
        <div className={s.org}>
          <label className="sr-only" htmlFor="org-switcher">
            Organization
          </label>
          <select
            id="org-switcher"
            value={me.active_organization_id ?? ""}
            onChange={(e) =>
              e.target.value === "__new"
                ? window.location.assign("/onboarding")
                : void switchOrganization(e.target.value)
            }
          >
            {me.organizations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.display_name}
              </option>
            ))}
            <option value="__new">+ New organization</option>
          </select>
        </div>
        <nav className={s.nav}>
          {NAVIGATION.map((section) => {
            const items = section.items.filter((i) => !i.permission || can(i.permission));
            if (!items.length) return null;
            return (
              <div key={section.title}>
                <div className={s.sectionTitle}>{section.title}</div>
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`${s.link} ${active ? s.active : ""}`}
                      aria-current={active ? "page" : undefined}
                    >
                      <Icon size={16} strokeWidth={1.75} aria-hidden />
                      {item.label}
                      {item.href === "/notifications" && unreadCount > 0 ? (
                        <span
                          className={s.badge}
                          data-testid="unread-badge"
                          aria-label={`${unreadCount} unread`}
                        >
                          {unreadCount > 99 ? "99+" : unreadCount}
                        </span>
                      ) : null}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className={s.footer}>
          <div className={s.user}>
            <Link href="/account" className={s.userName} title={`${me.user.email}: your account`}>
              {me.user.name}
            </Link>
            <button
              type="button"
              onClick={() => void signOut()}
              aria-label="Sign out"
              style={{ background: "none", border: 0, cursor: "pointer", color: "var(--text-muted)" }}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <main className={s.main}>{children}</main>
    </div>
  );
}
