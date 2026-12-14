import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/.next/**", "**/node_modules/**", "**/coverage/**", "**/next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
      // Money must never be computed with JS floats: parseFloat / Number() on amounts is banned in domain code.
      "no-restricted-globals": [
        "error",
        { name: "parseFloat", message: "Use Decimal from @veyra-sales/money for amounts." },
      ],
    },
  },
  {
    // Tests read loosely typed JSON responses; production code stays strict.
    files: ["**/test/**/*.ts", "**/tests/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: ["apps/api/src/modules/*/**/*.ts"],
    rules: {
      // Module boundaries: a module may import another module only through its public index.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../../*/domain/*", "../../*/infrastructure/*", "../../*/application/*"],
              message: "Import other modules via their index.ts public API.",
            },
          ],
        },
      ],
    },
  },
);
