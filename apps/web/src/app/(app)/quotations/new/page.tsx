"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/ui";
import { crmStyles as s } from "@/components/crm/common";
import { QuotationBuilder } from "@/components/sales/quotation-builder";

export default function NewQuotationPage() {
  return (
    <Suspense fallback={<Loading />}>
      <NewQuotation />
    </Suspense>
  );
}

function NewQuotation() {
  const params = useSearchParams();
  const dealId = params.get("deal_id");
  return (
    <>
      <div className={s.crumbs}>
        <Link href="/quotations">Quotations</Link> / New
      </div>
      <PageHeader
        title="New quotation"
        description={dealId ? "Prepared from the deal's products. Adjust lines before saving." : undefined}
      />
      <QuotationBuilder dealId={dealId} companyId={params.get("company_id")} />
    </>
  );
}
