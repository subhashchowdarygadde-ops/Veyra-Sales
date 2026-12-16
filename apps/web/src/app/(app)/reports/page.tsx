"use client";

import Link from "next/link";
import { REPORT_BLURB, type CatalogueEntry } from "@/lib/reports";
import { useResource } from "@/lib/use-resource";
import { Alert, Loading, PageHeader, Panel } from "@/components/ui";

/** Report catalogue (spec Module N): every report, grouped, with the ones the user cannot open marked. */
export default function ReportsPage() {
  const cat = useResource<CatalogueEntry[]>("/reports");
  return (
    <>
      <PageHeader
        title="Reports"
        description="Filter by date, owner or currency, open any row to see the record, and export to CSV. Amounts are never added across currencies."
      />
      {cat.error ? <Alert>{cat.error.message}</Alert> : null}
      {!cat.data ? (
        <Loading />
      ) : (
        (["Sales", "Billing"] as const).map((category) => (
          <Panel key={category} title={`${category} reports`}>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
              {cat
                .data!.filter((r) => r.category === category)
                .map((r) => (
                  <li key={r.key} data-testid={`report-${r.key}`}>
                    {r.available ? (
                      <Link href={`/reports/${r.key}`} style={{ fontWeight: 600 }}>
                        {r.title}
                      </Link>
                    ) : (
                      <span style={{ fontWeight: 600 }} className="muted">
                        {r.title} <small>(your role does not include this data)</small>
                      </span>
                    )}
                    <div className="muted" style={{ fontSize: 13 }}>
                      {REPORT_BLURB[r.key]}
                    </div>
                  </li>
                ))}
            </ul>
          </Panel>
        ))
      )}
    </>
  );
}
