"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import type { InvoiceDetail } from "@/lib/billing";
import { useResource } from "@/lib/use-resource";
import { Alert, Loading, PageHeader } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { InvoiceBuilder } from "@/components/sales/document-builder";

export default function EditInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const inv = useResource<InvoiceDetail>(`/invoices/${id}`);
  if (inv.loading && !inv.data) return <Loading />;
  if (inv.error || !inv.data) return <Alert>{inv.error?.message ?? "Invoice not found"}</Alert>;
  if (inv.data.status !== "draft")
    return (
      <Alert>
        An issued invoice cannot be changed. Raise a credit note, or void it and issue a replacement.
      </Alert>
    );
  return (
    <>
      <div className={s.crumbs}>
        <Link href="/invoices">Invoices</Link> / <Link href={`/invoices/${id}`}>Draft</Link> / Edit
      </div>
      <PageHeader title="Edit draft invoice" description={inv.data.company_name} />
      <InvoiceBuilder invoice={inv.data} />
    </>
  );
}
