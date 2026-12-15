"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import type { Quotation } from "@/lib/sales";
import { useResource } from "@/lib/use-resource";
import { Alert, Loading, PageHeader } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { QuotationBuilder } from "@/components/sales/quotation-builder";

export default function EditQuotationPage() {
  const { id } = useParams<{ id: string }>();
  const q = useResource<Quotation>(`/quotations/${id}`);
  if (q.loading && !q.data) return <Loading />;
  if (q.error || !q.data) return <Alert>{q.error?.message ?? "Quotation not found"}</Alert>;
  if (q.data.status !== "draft")
    return <Alert>Only a draft can be edited. Revise the quotation to change it.</Alert>;
  return (
    <>
      <div className={s.crumbs}>
        <Link href="/quotations">Quotations</Link> / <Link href={`/quotations/${id}`}>{q.data.number}</Link> /
        Edit
      </div>
      <PageHeader title={`Edit ${q.data.number}`} description={`Version ${q.data.version} (draft)`} />
      <QuotationBuilder quotation={q.data} />
    </>
  );
}
