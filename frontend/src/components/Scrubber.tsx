// The hero's date slider: pick a day and read what the featured listing's
// grant lets its buyer claim by then, against the price. The maths is in
// `scrub.ts`; the picked day is also drawn on the hero field.

import { useEffect, useId, useState } from "react";

import { ada, bpsPercent, day, percent } from "../format";
import { t } from "../i18n";
import { breakEven, scrubAt, scrubDays, scrubTime, type ScrubGrant } from "../scrub";

const DAY_MS = 24 * 60 * 60 * 1000;

function verdict(discountBps: number | null): string {
  if (discountBps === null) return t("scrub.none");
  const pct = bpsPercent(Math.trunc(Math.abs(discountBps) / 10) * 10);
  if (pct === "0") return t("scrub.at");
  return t(discountBps > 0 ? "scrub.below" : "scrub.above", { pct });
}

export function Scrubber(props: { grant: ScrubGrant; now: number; ticker: string; onProbe: (at: number | null) => void }) {
  const { grant, now, ticker, onProbe } = props;
  const id = useId();
  const max = scrubDays(grant, now);
  const even = breakEven(grant, now);
  // Start on the day the claim covers the price, the question a buyer asks first.
  const [days, setDays] = useState(() => (even === null ? max : Math.min(max, Math.ceil((even - now) / DAY_MS))));
  const at = scrubTime(grant, now, days);
  const point = scrubAt(grant, at);

  useEffect(() => {
    onProbe(at);
  }, [at, onProbe]);
  useEffect(() => () => onProbe(null), [onProbe]);

  return (
    <div className="scrub">
      <label className="scrub-label" htmlFor={id}>
        <span>{t("scrub.label")}</span>
        <output className="scrub-date" htmlFor={id}>
          {day(at)}
        </output>
      </label>
      <input
        id={id}
        className="scrub-range"
        type="range"
        min={0}
        max={max}
        step={1}
        value={days}
        aria-valuetext={day(at)}
        onChange={(e) => setDays(Number(e.target.value))}
      />
      <p className="scrub-read">
        <span className="scrub-amount mono">
          {ada(point.claimable)} {ticker}
        </span>
        <span className="scrub-share">{t("scrub.claimable", { pct: percent(point.vested) })}</span>
      </p>
      <p className={point.discountBps !== null && point.discountBps > 0 ? "scrub-verdict scrub-verdict--below" : "scrub-verdict"}>{verdict(point.discountBps)}</p>
      {even !== null && <p className="scrub-even">{even <= now ? t("scrub.covered") : t("scrub.even", { date: day(even) })}</p>}
    </div>
  );
}
