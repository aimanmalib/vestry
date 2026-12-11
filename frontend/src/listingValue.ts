// The value line of a listing: how its price compares with what the grant
// holds, and how long the rest takes to unlock. Pure; the numbers come from
// the off-chain `listingValue`.

import { unlockDaysLeft, type ListingValue } from "vestry-off-chain";

import { ada, assetLabel, bpsPercent } from "./format";
import { locale, t } from "./i18n";

const perUnitFmt = new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 });

/** Basis points as a percent with at most one decimal, truncated ("33.3"). */
function pctOf(bps: number): string {
  return bpsPercent(Math.trunc(Math.abs(bps) / 10) * 10);
}

/** The price against the grant ("20% below the 1,000 tADA in the grant"), or the price per token. */
export function valueHeadline(v: ListingValue, adaTicker: string): string {
  if (v.kind === "token") {
    return t("value.perUnit", {
      price: perUnitFmt.format(v.lovelacePerUnit / 1_000_000),
      ada: adaTicker,
      token: assetLabel(v.unit, adaTicker),
    });
  }
  const value = `${ada(v.valueLovelace)} ${adaTicker}`;
  const pct = pctOf(v.discountBps);
  if (pct === "0") return t("value.at", { value });
  return t(v.discountBps > 0 ? "value.below" : "value.above", { pct, value });
}

/** "Unlocks over 30 days", "Unlocks over 1 day" or "Fully unlocked". */
export function unlockLine(v: ListingValue): string {
  const days = unlockDaysLeft(v);
  if (days === 0) return t("value.unlocked");
  return days === 1 ? t("value.unlockDay") : t("value.unlockDays", { days });
}
