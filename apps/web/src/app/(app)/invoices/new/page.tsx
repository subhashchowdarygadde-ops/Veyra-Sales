"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { InvoiceBuilder } from "@/components/sales/document-builder";

export default function NewInvoicePage() {
  return (
    <Suspense fallback={<Loading />}>
      <NewInvoice />
    </Suspense>
  );
}

function NewInvoice() {
  const params = useSearchParams();
  return (
    <>
      <div className={s.crumbs}>
        <Link href="/invoices">Invoices</Link> / New
      </div>
      <PageHeader
        title="New invoice"
        description="Saved as a draft. The invoice number is given when you issue it."
      />
      <InvoiceBuilder companyId={params.get("company_id")} />
    </>
  );
}
