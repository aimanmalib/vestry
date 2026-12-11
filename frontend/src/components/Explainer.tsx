// The Market page's explainer: how a position moves from grant to sale, and
// the on-chain rules a buyer can rely on. Copy lives in i18n/en.json; which
// rules are shown lives in config.ts.

import type { Schedule } from "../chain";
import { config } from "../config";
import { t, type MessageKey } from "../i18n";
import { Ramp } from "./Ramp";

/** One illustrative grant at three moments; only `vested` is drawn. */
const moment = (vested: number): Schedule => ({ start: 0, end: 1, recovery: 2, vested });

const STEPS = [
  { title: t("how.create.title"), body: t("how.create.body"), at: moment(0) },
  { title: t("how.claim.title"), body: t("how.claim.body"), at: moment(0.45) },
  { title: t("how.sell.title"), body: t("how.sell.body"), at: moment(0.7) },
];

export function HowItWorks() {
  return (
    <section className="explain" aria-labelledby="how-title">
      <h2 id="how-title" className="explain-title">
        {t("how.title")}
      </h2>
      <ol className="steps">
        {STEPS.map((s) => (
          <li key={s.title} className="step">
            <Ramp schedule={s.at} label={t("how.rampLabel", { pct: Math.round(s.at.vested * 100) })} />
            <h3>{s.title}</h3>
            <p>{s.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Guarantees() {
  return (
    <section className="explain" aria-labelledby="guarantee-title">
      <h2 id="guarantee-title" className="explain-title">
        {t("guarantee.title")}
      </h2>
      <p className="explain-lede">{t("guarantee.lede")}</p>
      <ul className="guarantees">
        {config.marketGuarantees.map((id) => (
          <li key={id}>
            <span className="inv-id mono">{id.toUpperCase()}</span>
            <span>{t(`security.${id}.rule` as MessageKey)}</span>
          </li>
        ))}
      </ul>
      <p className="explain-more">
        <a href={config.specUrl}>{t("guarantee.spec")}</a>
      </p>
    </section>
  );
}
