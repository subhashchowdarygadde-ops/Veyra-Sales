"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { setFormatLocale } from "@/lib/format";
import type { PortalMe } from "@/lib/portal";
import { Button, Loading } from "@/components/ui";
import { MeContext, portalSessionEnded } from "./portal-context";
import s from "./portal.module.css";

const NAV = [
  { href: "/portal", label: "Overview" },
  { href: "/portal/invoices", label: "Invoices" },
  { href: "/portal/quotations", label: "Quotations" },
  { href: "/portal/payments", label: "Payments and receipts" },
  { href: "/portal/statement", label: "Statement" },
  { href: "/portal/profile", label: "My details" },
];

/** The signed-in customer portal: the seller's name, the customer's company, navigation. */
export default function PortalLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [me, setMe] = useState<PortalMe | null>(null);
  const load = useCallback(async () => {
    try {
      const m = await apiGet<PortalMe>("/portal/me");
      setFormatLocale(m.locale ?? "en");
      setMe(m);
    } catch (e) {
      if (!portalSessionEnded(e)) throw e;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function signOut() {
    await apiPost("/portal/sign-out").catch(() => undefined);
    window.location.assign("/portal/sign-in");
  }

  if (!me)
    return (
      <div className={s.main}>
        <Loading />
      </div>
    );
  const active = (href: string) => (href === "/portal" ? path === "/portal" : path.startsWith(href));
  return (
    <MeContext.Provider value={{ me, reload: load }}>
      <div className={s.shell}>
        <header className={s.top}>
          <div className={s.topInner}>
            <span className={s.seller}>{me.organization}</span>
            <span className="muted">Customer portal · {me.company_legal_name ?? me.company_name}</span>
            <span className={s.who}>
              {[me.first_name, me.last_name].filter(Boolean).join(" ")} ({me.email})
            </span>
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
          <nav className={s.nav} aria-label="Portal">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} aria-current={active(n.href) ? "page" : undefined}>
                {n.label}
              </Link>
            ))}
          </nav>
        </header>
        <main className={s.main}>{children}</main>
        <p className={s.foot}>Provided by {me.organization} using VEYRA Sales.</p>
      </div>
    </MeContext.Provider>
  );
}
