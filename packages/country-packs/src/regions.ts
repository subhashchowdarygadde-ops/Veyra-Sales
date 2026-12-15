import { GST_STATES } from "@veyra-sales/money";

export interface Region {
  /** Pack-defined code: the GST state code in India, the ISO 3166-2 subdivision suffix elsewhere. */
  code: string;
  name: string;
}

/** India: states and union territories keyed by GST state code (needed for place of supply). */
export const IN_REGIONS: readonly Region[] = Object.freeze(
  Object.entries(GST_STATES)
    .filter(([code]) => code !== "97")
    .map(([code, s]) => ({ code, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name)),
);

/** United Arab Emirates: the seven emirates (ISO 3166-2:AE). */
export const AE_REGIONS: readonly Region[] = Object.freeze([
  { code: "AZ", name: "Abu Dhabi" },
  { code: "AJ", name: "Ajman" },
  { code: "DU", name: "Dubai" },
  { code: "FU", name: "Fujairah" },
  { code: "RK", name: "Ras Al Khaimah" },
  { code: "SH", name: "Sharjah" },
  { code: "UQ", name: "Umm Al Quwain" },
]);

/** United States: states, the District of Columbia and inhabited territories (ISO 3166-2:US / USPS). */
export const US_REGIONS: readonly Region[] = Object.freeze(
  (
    [
      ["AL", "Alabama"],
      ["AK", "Alaska"],
      ["AZ", "Arizona"],
      ["AR", "Arkansas"],
      ["CA", "California"],
      ["CO", "Colorado"],
      ["CT", "Connecticut"],
      ["DE", "Delaware"],
      ["DC", "District of Columbia"],
      ["FL", "Florida"],
      ["GA", "Georgia"],
      ["HI", "Hawaii"],
      ["ID", "Idaho"],
      ["IL", "Illinois"],
      ["IN", "Indiana"],
      ["IA", "Iowa"],
      ["KS", "Kansas"],
      ["KY", "Kentucky"],
      ["LA", "Louisiana"],
      ["ME", "Maine"],
      ["MD", "Maryland"],
      ["MA", "Massachusetts"],
      ["MI", "Michigan"],
      ["MN", "Minnesota"],
      ["MS", "Mississippi"],
      ["MO", "Missouri"],
      ["MT", "Montana"],
      ["NE", "Nebraska"],
      ["NV", "Nevada"],
      ["NH", "New Hampshire"],
      ["NJ", "New Jersey"],
      ["NM", "New Mexico"],
      ["NY", "New York"],
      ["NC", "North Carolina"],
      ["ND", "North Dakota"],
      ["OH", "Ohio"],
      ["OK", "Oklahoma"],
      ["OR", "Oregon"],
      ["PA", "Pennsylvania"],
      ["RI", "Rhode Island"],
      ["SC", "South Carolina"],
      ["SD", "South Dakota"],
      ["TN", "Tennessee"],
      ["TX", "Texas"],
      ["UT", "Utah"],
      ["VT", "Vermont"],
      ["VA", "Virginia"],
      ["WA", "Washington"],
      ["WV", "West Virginia"],
      ["WI", "Wisconsin"],
      ["WY", "Wyoming"],
      ["AS", "American Samoa"],
      ["GU", "Guam"],
      ["MP", "Northern Mariana Islands"],
      ["PR", "Puerto Rico"],
      ["VI", "U.S. Virgin Islands"],
    ] as const
  ).map(([code, name]) => ({ code, name })),
);
