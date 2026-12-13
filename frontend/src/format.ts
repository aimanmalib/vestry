// Display helpers. Pure and locale-aware through Intl; no chain access.

import { locale } from "./i18n";

const LOVELACE = 1_000_000n;

/** Lovelace as ADA with up to 6 decimals, trailing zeros trimmed. */
export function ada(lovelace: bigint): string {
  const neg = lovelace < 0n;
  const abs = neg ? -lovelace : lovelace;
  const whole = new Intl.NumberFormat(locale).format(abs / LOVELACE);
  const frac = (abs % LOVELACE).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Integer quantity with digit grouping. */
export function quantity(q: bigint): string {
  return new Intl.NumberFormat(locale).format(q);
}

/** Hex asset name as text when it is printable ASCII, else a short hex. */
export function assetLabel(unit: string, adaTicker: string): string {
  if (unit === "lovelace") return adaTicker;
  const name = unit.slice(56);
  if (name.length > 0 && name.length % 2 === 0) {
    const bytes = name.match(/../g)!.map((h) => parseInt(h, 16));
    if (bytes.every((b) => b >= 0x20 && b < 0x7f)) return String.fromCharCode(...bytes);
  }
  return short(unit, 6);
}

/** An amount with its asset label; lovelace shown as ADA. */
export function amount(unit: string, q: bigint, adaTicker: string): string {
  return unit === "lovelace" ? `${ada(q)} ${adaTicker}` : `${quantity(q)} ${assetLabel(unit, adaTicker)}`;
}

/** First and last `n` characters of a long id. */
export function short(id: string, n = 6): string {
  return id.length <= n * 2 + 1 ? id : `${id.slice(0, n)}…${id.slice(-n)}`;
}

const dateFmt = new Intl.DateTimeFormat(locale, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function date(ms: number): string {
  return dateFmt.format(new Date(ms));
}

const dayFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });

/** A calendar day without the time ("Dec 31, 2026"). */
export function day(ms: number): string {
  return dayFmt.format(new Date(ms));
}

const timeFmt = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export function clock(ms: number): string {
  return timeFmt.format(new Date(ms));
}

/** Basis points as a percent string ("1", "2.5"). */
export function bpsPercent(bps: number): string {
  return (bps / 100).toFixed(2).replace(/\.?0+$/, "");
}

/** Whole percent, 0–100. */
export function percent(share: number): string {
  return String(Math.round(Math.min(1, Math.max(0, share)) * 100));
}
