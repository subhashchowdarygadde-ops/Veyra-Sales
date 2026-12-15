"use client";

import { fromMinor, isZero, toMinor } from "@/lib/billing";
import { countryName, regionLabel } from "@/lib/crm";
import { formatMoney } from "@/lib/format";
import {
  componentsLabel,
  formatQty,
  formatRate,
  treatmentLabel,
  type DocTotals,
  type Party,
  type SnapshotAddress,
  type TaxHeader,
  type TaxRegime,
} from "@/lib/sales";
import s from "./sales.module.css";

/** Words used on documents per tax regime (the document carries its own regime). */
export const REGIME_TAX_LABEL: Record<TaxRegime, string> = {
  in_gst: "GST",
  vat: "VAT",
  us_sales_tax: "Sales tax",
  none: "Tax",
};
const ITEM_CODE_LABEL: Record<TaxRegime, string> = {
  in_gst: "HSN/SAC",
  vat: "Item code",
  us_sales_tax: "Item code",
  none: "Item code",
};

/** Address lines; the country is shown only when it differs from the other party's. */
function addressLines(a: SnapshotAddress | null | undefined, homeCountry?: string): string[] {
  if (!a) return [];
  return [
    a.line1,
    a.line2,
    [a.city, a.region_name ?? regionLabel(a.country, a.region_code), a.postal_code]
      .filter(Boolean)
      .join(", "),
    a.country && a.country !== homeCountry ? countryName(a.country) : null,
  ].filter((l): l is string => Boolean(l));
}

function PartyBlock({
  label,
  party,
  regime,
  homeCountry,
  showContact,
}: {
  label: string;
  party: Party;
  regime: TaxRegime;
  homeCountry?: string;
  showContact?: boolean;
}) {
  return (
    <div>
      <p className={s.partyLabel}>{label}</p>
      <p className={s.partyName}>{party.legal_name ?? party.name}</p>
      {addressLines(party.address, homeCountry).map((l) => (
        <p className={s.partyLine} key={l}>
          {l}
        </p>
      ))}
      <p className={s.partyLine}>
        {party.tax_id
          ? `${party.tax_id_label ?? "Tax ID"} ${party.tax_id}`
          : party.registered === false && regime !== "none"
            ? `Not registered for ${REGIME_TAX_LABEL[regime]}`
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

/** "Karnataka (29)", "Outside India (96)", "United Kingdom". */
export function placeOfSupplyLabel(
  doc: Pick<TaxHeader, "place_of_supply_region" | "place_of_supply_country">,
) {
  const { place_of_supply_region: region, place_of_supply_country: country } = doc;
  if (region === "96") return "Outside India (96)";
  if (region && country === "IN") return `${regionLabel("IN", region)} (${region})`;
  if (region && country) return `${regionLabel(country, region)}, ${countryName(country)}`;
  return countryName(country) ?? "—";
}

/** Sum two amounts of one currency exactly. */
export function addStrings(a: string, b: string, currency: string): string {
  return fromMinor(toMinor(a, currency) + toMinor(b, currency), currency);
}

/** A quotation version or sales order exactly as stored (snapshot), with server-computed totals. */
export function DocumentView({ doc }: { doc: DocTotals }) {
  const cur = doc.currency;
  const regime = doc.tax_regime;
  const home = doc.supplier.country;
  const hasDiscount = doc.items.some((i) => !isZero(i.line_discount) || !isZero(i.document_discount));
  const hasCodes = doc.items.some((i) => i.item_code);
  return (
    <div className={s.doc}>
      <div className={s.parties}>
        <PartyBlock label="From" party={doc.supplier} regime={regime} homeCountry={home} />
        <PartyBlock label="Bill to" party={doc.customer} regime={regime} homeCountry={home} showContact />
        <div>
          <p className={s.partyLabel}>Place of supply</p>
          <p className={s.partyLine}>{placeOfSupplyLabel(doc)}</p>
          {doc.tax_treatment !== "regular" && doc.tax_treatment !== "standard" && regime !== "none" ? (
            <p className={s.partyLine}>{treatmentLabel(regime, doc.tax_treatment)}</p>
          ) : null}
          <p className={s.partyLine}>Currency: {cur}</p>
          {doc.exchange_rate && doc.supplier.base_currency ? (
            <p className={s.partyLine}>
              1 {cur} = {formatQty(doc.exchange_rate)} {doc.supplier.base_currency}
            </p>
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
              {hasCodes ? <th>{ITEM_CODE_LABEL[regime]}</th> : null}
              <th className={s.num}>Qty</th>
              <th className={s.num}>Rate</th>
              {hasDiscount ? <th className={s.num}>Discount</th> : null}
              <th className={s.num}>Taxable</th>
              <th className={s.num}>{REGIME_TAX_LABEL[regime]}</th>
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
                {hasCodes ? <td>{it.item_code ?? ""}</td> : null}
                <td className={s.num}>
                  {formatQty(it.quantity)} {it.unit}
                </td>
                <td className={s.num}>{formatMoney(it.unit_price, cur)}</td>
                {hasDiscount ? (
                  <td className={s.num}>
                    {isZero(it.line_discount) && isZero(it.document_discount)
                      ? "—"
                      : formatMoney(addStrings(it.line_discount, it.document_discount, cur), cur)}
                  </td>
                ) : null}
                <td className={s.num}>{formatMoney(it.taxable, cur)}</td>
                <td className={s.num}>{it.taxes.length ? componentsLabel(it.tax_rates) : "—"}</td>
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
      {!isZero(doc.discount_total) ? (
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
      {!isZero(doc.round_off) ? (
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

export { s as salesStyles };
