"use client";

import { COUNTRIES, TAX_ID_TYPES, getCountryPack, type TaxIdType } from "@veyra-sales/country-packs";
import { CURRENCIES } from "@veyra-sales/money";
import { Input, Select } from "@/components/ui";

/**
 * Country-aware form fields. Everything country-specific (region list and label, postal code,
 * tax ID names) comes from the country pack, so no screen assumes India.
 */

const PINNED = ["IN", "AE", "GB", "US"];

export function CountrySelect({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
}) {
  const pinned = COUNTRIES.filter((c) => PINNED.includes(c.code));
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">Choose a country</option>
      <optgroup label="Common">
        {pinned.map((c) => (
          <option key={c.code} value={c.code}>
            {c.name}
          </option>
        ))}
      </optgroup>
      <optgroup label="All countries">
        {COUNTRIES.map((c) => (
          <option key={c.code} value={c.code}>
            {c.name}
          </option>
        ))}
      </optgroup>
    </Select>
  );
}

/** Label for the region field of a country: State, Emirate, County... */
export const regionFieldLabel = (country: string) => getCountryPack(country || "IN").address.regionLabel;
export const postalFieldLabel = (country: string) => getCountryPack(country || "IN").address.postalLabel;

/**
 * True when the country's pack has a fixed region list (Indian states with GST codes, emirates,
 * US states). Regions are stored as codes, so countries without a list do not ask for one.
 */
export const hasRegionList = (country: string) => getCountryPack(country || "IN").address.regions !== null;

/** A list (Indian states with GST codes, emirates, US states) when the pack has one; otherwise text. */
export function RegionInput({
  id,
  country,
  value,
  onChange,
}: {
  id: string;
  country: string;
  value: string;
  onChange: (code: string) => void;
}) {
  const pack = getCountryPack(country || "IN");
  const regions = pack.address.regions;
  if (!regions)
    return <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={10} />;
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose {pack.address.regionLabel.toLowerCase()}</option>
      {regions.map((r) => (
        <option key={r.code} value={r.code}>
          {country === "IN" ? `${r.name} (${r.code})` : r.name}
        </option>
      ))}
    </Select>
  );
}

const CURRENCY_CODES = Object.keys(CURRENCIES).sort();

export function CurrencySelect({
  id,
  value,
  onChange,
  emptyLabel,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (code: string) => void;
  /** When set, an empty choice is offered with this label (e.g. "Organization currency"). */
  emptyLabel?: string;
  disabled?: boolean;
}) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      {emptyLabel !== undefined ? <option value="">{emptyLabel}</option> : null}
      {CURRENCY_CODES.map((code) => (
        <option key={code} value={code}>
          {code}
        </option>
      ))}
    </Select>
  );
}

/** Tax ID types offered for a customer in a country, primary first. */
export function customerTaxIdTypes(country: string): { value: TaxIdType; label: string; example: string }[] {
  return getCountryPack(country || "IN").customerTaxIdTypes.map((t) => ({
    value: t,
    label: TAX_ID_TYPES[t].label,
    example: TAX_ID_TYPES[t].example,
  }));
}

export const taxIdLabel = (type: string | null | undefined) =>
  type && type in TAX_ID_TYPES ? TAX_ID_TYPES[type as TaxIdType].label : "Tax ID";
