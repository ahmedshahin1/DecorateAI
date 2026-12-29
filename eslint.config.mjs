import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

export default [
  { ignores: ["public/view3d/vendor/**", ".next/**", "node_modules/**", ".data/**", "storage/**", "playwright-report/**", "test-results/**", "next-env.d.ts", "dist/**", "dist-zip/**", "desktop/stage/**", "desktop/shell-stage/**", "desktop/release/**", "data/**"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  // Electron entry is CommonJS by design.
  { files: ["**/*.cjs"], rules: { "@typescript-eslint/no-require-imports": "off" } },
];
