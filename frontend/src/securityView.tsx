// Security: what the contracts guarantee (I1–I9), what they assume, and the
// live admin settings with any change that is waiting out its delay.

import type { SettingsState } from "vestry-off-chain";

import { config } from "./config";
import { bpsPercent, date } from "./format";
import { spanLabel } from "./grantForm";
import { t, type MessageKey } from "./i18n";
import type { Load } from "./useLoad";
import { shown } from "./useLoad";

const INVARIANTS = ["i1", "i2", "i3", "i4", "i5", "i6", "i7", "i8", "i9"] as const;
const ASSUMPTIONS = ["trust", "delegation", "tag", "recovery", "floor", "demo"] as const;

function delayText(ms: number): string {
  const { n, unit } = spanLabel(ms);
  return t(`span.for.${unit}${n === 1 ? "" : "s"}` as MessageKey, { n });
}

export function SecurityView(props: { settings: Load<SettingsState | null>; applyDelay: number | null }) {
  const s = shown(props.settings);
  const pending = s?.pending ?? null;
  return (
    <section className="list-section list-section--page security" aria-labelledby="security-title">
      <header className="list-head">
        <h1 id="security-title" className="page-title">
          {t("security.title")}
        </h1>
      </header>
      <p className="security-lede">{t("security.lede")}</p>

      <section className="admin" aria-labelledby="admin-title">
        <h2 id="admin-title" className="form-title">
          {t("security.admin.title")}
        </h2>
        <dl className="strip strip--admin">
          <div>
            <dt>{t("strip.fee")}</dt>
            <dd className="mono">{s ? t("strip.feeValue", { fee: bpsPercent(s.params.marketFeeBps) }) : t("strip.unknown")}</dd>
          </div>
          <div>
            <dt>{t("strip.trading")}</dt>
            <dd className={s?.params.paused ? "is-paused" : undefined}>
              {s ? (s.params.paused ? t("strip.paused") : t("strip.open")) : t("strip.unknown")}
            </dd>
          </div>
          <div>
            <dt>{t("security.admin.delay")}</dt>
            <dd>{props.applyDelay === null ? t("strip.unknown") : delayText(props.applyDelay)}</dd>
          </div>
          <div>
            <dt>{t("security.admin.pending")}</dt>
            <dd>
              {!s
                ? t("strip.unknown")
                : pending
                  ? t("security.admin.pendingValue", {
                      fee: bpsPercent(pending.params.marketFeeBps),
                      state: pending.params.paused ? t("strip.paused") : t("strip.open"),
                      date: date(pending.applyAfter),
                    })
                  : t("security.admin.none")}
            </dd>
          </div>
        </dl>
        <p className="small muted">{t("security.admin.note")}</p>
      </section>

      <section aria-labelledby="inv-title">
        <h2 id="inv-title" className="form-title">
          {t("security.inv.title")}
        </h2>
        <dl className="invariants">
          {INVARIANTS.map((id) => (
            <div key={id} className="invariant">
              <dt>
                <span className="inv-id mono">{id.toUpperCase()}</span>
                {t(`security.${id}.rule` as MessageKey)}
              </dt>
              <dd>{t(`security.${id}.how` as MessageKey)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="assume-title">
        <h2 id="assume-title" className="form-title">
          {t("security.assume.title")}
        </h2>
        <ul className="assumptions">
          {ASSUMPTIONS.map((id) => (
            <li key={id}>{t(`security.assume.${id}` as MessageKey)}</li>
          ))}
        </ul>
      </section>

      <p className="security-links">
        <a href={config.specUrl}>{t("security.link.spec")}</a>
        <a href={`${config.repoUrl}/actions/workflows/ci.yml`}>{t("security.link.ci")}</a>
        <a href={`${config.repoUrl}/tree/master/on-chain`}>{t("security.link.contracts")}</a>
      </p>
    </section>
  );
}
