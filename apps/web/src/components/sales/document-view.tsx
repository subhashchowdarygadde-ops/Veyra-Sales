"use client";

import { formatMoney } from "@/lib/format";
import { stateName } from "@/lib/crm";
import { formatQty, formatRate, type DocTotals, type Party } from "@/lib/sales";
import s from "./sales.module.css";

function addressLines(a: Record<string, string | null> | null | undefined): string[] {
  if (!a) return [];
  return [
    a.line1,
    a.line2,
    [a.city, stateName(a.state_code), a.postal_code].filter(Boolean).join(", "),
  ].filter((l): l is string => Boolean(l));
}

function PartyBlock({ label, party, showContact }: { label: string; party: Party; showContact?: boolean }) {
  return (
    <div>
      <p className={s.partyLabel}>{label}</p>
      <p className={s.partyName}>{party.legal_name ?? party.name}</p>
      {addressLines(party.address).map((l) => (
        <p className={s.partyLine} key={l}>
          {l}
        </p>
      ))}
      <p className={s.partyLine}>
        {party.gstin
          ? `GSTIN ${party.gstin}`
          : party.registered === false
            ? "Not registered under GST"
            : null}
      </p>
      {showContact && party.contact ? (
        <p className={s.partyLine}>
          Attn: {[party.contact.name, party.contact.email, party.contact.phone].filter(Boolean).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

export const placeOfSupplyLabel = (code: string | null) =>
  code === "96" ? "Outside India (96)" : code ? `${stateName(code)} (${code})` : "—";

/** A quotation version or sales order exactly as stored (snapshot), with server-computed totals. */
export function DocumentView({ doc }: { doc: DocTotals }) {
  const cur = doc.currency;
  const hasDiscount = doc.items.some((i) => i.line_discount !== "0.00" || i.document_discount !== "0.00");
  return (
    <div className={s.doc}>
      <div className={s.parties}>
        <PartyBlock label="From" party={doc.supplier} />
        <PartyBlock label="Bill to" party={doc.customer} showContact />
        <div>
          <p className={s.partyLabel}>Place of supply</p>
          <p className={s.partyLine}>{placeOfSupplyLabel(doc.place_of_supply)}</p>
          {doc.supply_type && doc.supply_type !== "regular" ? (
            <p className={s.partyLine}>Supply: {doc.supply_type.replace(/_/g, " ")}</p>
          ) : null}
          {doc.prices_include_tax ? <p className={s.partyLine}>Prices include tax</p> : null}
        </div>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className={s.items} aria-label="Line items">
          <thead>
            <tr>
              <th>#</th>
              <th>Item</th>
              <th>HSN/SAC</th>
              <th className={s.num}>Qty</th>
              <th className={s.num}>Rate</th>
              {hasDiscount ? <th className={s.num}>Discount</th> : null}
              <th className={s.num}>Taxable</th>
              <th className={s.num}>GST</th>
              <th className={s.num}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {doc.items.map((it) => (
              <tr key={it.position}>
                <td>{it.position}</td>
                <td>
                  {it.name}
                  {it.description ? <span className={s.itemDesc}>{it.description}</span> : null}
                </td>
                <td>{it.hsn_sac ?? ""}</td>
                <td className={s.num}>
                  {formatQty(it.quantity)} {it.unit}
                </td>
                <td className={s.num}>{formatMoney(it.unit_price, cur)}</td>
                {hasDiscount ? (
                  <td className={s.num}>
                    {it.line_discount === "0.00" && it.document_discount === "0.00"
                      ? "—"
                      : formatMoney(addStrings(it.line_discount, it.document_discount), cur)}
                  </td>
                ) : null}
                <td className={s.num}>{formatMoney(it.taxable, cur)}</td>
                <td className={s.num}>{it.taxes.length ? formatRate(it.gst_rate) : "—"}</td>
                <td className={s.num}>{formatMoney(it.total, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Totals doc={doc} />
      {doc.terms ? (
        <div className={s.terms}>
          <h3>Terms and conditions</h3>
          {doc.terms}
        </div>
      ) : null}
      {doc.notes ? (
        <div className={s.terms}>
          <h3>Notes</h3>
          {doc.notes}
        </div>
      ) : null}
    </div>
  );
}

export function Totals({
  doc,
}: {
  doc: Pick<
    DocTotals,
    "currency" | "subtotal" | "discount_total" | "taxable_total" | "tax_totals" | "round_off" | "grand_total"
  >;
}) {
  const cur = doc.currency;
  return (
    <div className={s.totals} aria-label="Totals">
      <div>
        <span>Subtotal</span>
        <span>{formatMoney(doc.subtotal, cur)}</span>
      </div>
      {doc.discount_total !== "0.00" ? (
        <div>
          <span>Discount</span>
          <span>-{formatMoney(doc.discount_total, cur)}</span>
        </div>
      ) : null}
      <div>
        <span>Taxable value</span>
        <span>{formatMoney(doc.taxable_total, cur)}</span>
      </div>
      {doc.tax_totals.map((t) => (
        <div key={`${t.type}-${t.rate}`}>
          <span>
            {t.type} @ {formatRate(t.rate)}
          </span>
          <span>{formatMoney(t.amount, cur)}</span>
        </div>
      ))}
      {doc.round_off !== "0.00" ? (
        <div>
          <span>Round off</span>
          <span>{formatMoney(doc.round_off, cur)}</span>
        </div>
      ) : null}
      <div className={s.grand}>
        <span>Total</span>
        <span data-testid="grand-total">{formatMoney(doc.grand_total, cur)}</span>
      </div>
    </div>
  );
}

/** Sum two non-negative 2-decimal strings exactly (BigInt on paise). */
export function addStrings(a: string, b: string): string {
  const toPaise = (v: string) => {
    const [i, f = ""] = v.split(".");
    return BigInt(i!) * 100n + BigInt((f + "00").slice(0, 2));
  };
  const total = toPaise(a) + toPaise(b);
  return `${total / 100n}.${String(total % 100n).padStart(2, "0")}`;
}

export { s as salesStyles };
