/** Types for entry-report.mjs, for the build configs that use it. */
import type { Plugin } from "vite";

/** The report's file name, at the root of the app it describes. */
export const REPORT: string;
export function moduleName(id: string, root?: string): string;
export function entryReport(options: {
  file: string;
  revision: string;
  minify: (file: string, code: string, options: object) => { code: string };
}): Plugin;
