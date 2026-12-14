import type { ReactNode } from "react";
import s from "./auth.module.css";

export function AuthCard({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className={s.page}>
      <div className={s.card}>
        <div className={s.brand}>
          VEYRA <span>Sales</span>
        </div>
        <h1>{title}</h1>
        <p className={s.sub}>{subtitle}</p>
        {children}
        {footer ? <div className={s.foot}>{footer}</div> : null}
      </div>
    </div>
  );
}
