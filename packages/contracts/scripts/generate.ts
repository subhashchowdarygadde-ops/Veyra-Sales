import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderJsonSchema, renderMarkdown } from "./render.js";

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
writeFileSync(at("../events/catalogue.schema.json"), renderJsonSchema());
writeFileSync(at("../../../docs/integration-contracts/event-catalogue.md"), renderMarkdown());
console.log("Wrote events/catalogue.schema.json and docs/integration-contracts/event-catalogue.md");
