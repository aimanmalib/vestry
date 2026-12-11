// The illustrative listing shown while nothing is on sale: the same row as a
// real listing, marked "Example", with no Buy. Figures come from config.

import { config } from "../config";
import { exampleListing } from "../example";
import { ada, amount, bpsPercent, date, percent } from "../format";
import { t } from "../i18n";
import { unlockLine, valueHeadline } from "../listingValue";
import { ADA_TICKER } from "./PositionLine";
import { Ramp } from "./Ramp";

export function ExampleLine({ now }: { now: number }) {
  const e = exampleListing(config.exampleListing, now);
  const pct = percent(e.schedule.vested);
  return (
    <ol className="lines lines--example" aria-label={t("example.title")}>
      <li className="line line--example">
        <div className="line-ramp">
          <Ramp schedule={e.schedule} label={t("position.vested", { pct })} />
          <span className="line-pct">{t("position.vested", { pct })}</span>
        </div>
        <div className="line-main">
          <span className="line-id">{t("example.id")}</span>
          <p className="line-holds">{amount("lovelace", e.holdsLovelace, ADA_TICKER)}</p>
          <p className="line-dates">
            <span>{t("position.starts", { date: date(e.schedule.start) })}</span>
            <span>{t("position.ends", { date: date(e.schedule.end) })}</span>
          </p>
          <p className="line-note">{t("example.note")}</p>
        </div>
        <div className="line-trail">
          <p className="price">
            <span className="price-value mono">{ada(e.priceLovelace)}</span>
            <span className="price-unit">{ADA_TICKER}</span>
            <span className="price-fee">{t("market.fee", { fee: bpsPercent(e.maxFeeBps) })}</span>
            <span className="price-worth price-worth--below">{valueHeadline(e.value, ADA_TICKER)}</span>
            <span className="price-fee">{unlockLine(e.value)}</span>
          </p>
          <span className="badge badge--example">{t("example.tag")}</span>
        </div>
      </li>
    </ol>
  );
}
