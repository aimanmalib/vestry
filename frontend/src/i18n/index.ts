// UI text lives in en.json; components look strings up by key. Missing keys
// fall back to the key itself so a gap shows instead of crashing.

import en from "./en.json";

export type MessageKey = keyof typeof en;

const messages: Record<string, string> = en;

export function t(key: MessageKey, vars: Record<string, string | number> = {}): string {
  const text = messages[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

export const locale = "en";
