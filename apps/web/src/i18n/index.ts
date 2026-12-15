import { en, type Messages } from "./en";

/**
 * Message lookup. Keys are dot paths into the catalogue, checked at compile time, e.g.
 * t("nav.invoices") or t("taxNote.reverse_charge"). Placeholders: t("x.y", { name: "Asha" }).
 */
type Leaves<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];
export type MessageKey = Leaves<Messages>;

const catalogue: Messages = en;

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let node: unknown = catalogue;
  for (const part of key.split(".")) node = (node as Record<string, unknown>)[part];
  const text = typeof node === "string" ? node : key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, name: string) => String(vars[name] ?? m)) : text;
}

/** Lookup in one section by a runtime value (enum codes from the API); falls back to the code. */
export function tIn<S extends keyof Messages>(section: S, code: string): string {
  const table = catalogue[section] as Record<string, string>;
  return table[code] ?? code;
}
