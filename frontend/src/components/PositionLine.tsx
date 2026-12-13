// One position as a row: its schedule ramp, what its grant holds, dates,
// health, and a trailing slot (price on the market, status in My positions).

import type { ReactNode } from "react";
import type { PositionReport } from "vestry-off-chain";

import { grantHoldings, type Schedule } from "../chain";
import { config, tokenUrl } from "../config";
import { amount, date, percent, short } from "../format";
import { t } from "../i18n";
import { HealthBadge, HealthReasons } from "./Health";
import { Ramp } from "./Ramp";

export const ADA_TICKER = "tADA";

export function PositionLine(props: {
  /** DOM id, so a link can jump to this row. */
  id?: string;
  name: string;
  policyId: string;
  health: PositionReport;
  schedule: Schedule | null;
  trailing: ReactNode;
  note?: ReactNode;
  /** Buttons for what the reader can do with this position. */
  actions?: ReactNode;
}) {
  const { name, policyId, health, schedule } = props;
  const holds = grantHoldings(health.best);
  const href = tokenUrl(config, policyId + name);
  const pct = schedule ? percent(schedule.vested) : "0";
  return (
    <li className="line" id={props.id}>
      <div className="line-ramp">
        <Ramp schedule={schedule} label={schedule ? t("position.vested", { pct }) : t("position.noGrant")} />
        {schedule && <span className="line-pct">{t("position.vested", { pct })}</span>}
      </div>
      <div className="line-main">
        {href ? (
          <a className="line-id mono" href={href} target="_blank" rel="noreferrer" title={t("position.explorer")}>
            {short(name, 8)}
          </a>
        ) : (
          <span className="line-id mono">{short(name, 8)}</span>
        )}
        <p className="line-holds">
          {holds.length > 0 ? holds.map((h) => amount(h.unit, h.quantity, ADA_TICKER)).join(" + ") : t("position.noGrant")}
        </p>
        {schedule && (
          <p className="line-dates">
            <span>{t("position.starts", { date: date(schedule.start) })}</span>
            <span>{t("position.ends", { date: date(schedule.end) })}</span>
          </p>
        )}
        {props.note}
      </div>
      <div className="line-trail">
        {props.trailing}
        <HealthBadge status={health.status} />
      </div>
      {props.actions && <div className="line-actions">{props.actions}</div>}
      {health.status !== "Healthy" && (
        <div className="line-reasons">
          <HealthReasons reasons={health.reasons} />
        </div>
      )}
    </li>
  );
}
