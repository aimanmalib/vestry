// The Market page's explainer: how a position moves from grant to sale, the
// on-chain rules a buyer can rely on, the deployment the page reads, and
// common questions. Copy lives in i18n/en.json; which rules are shown and the
// explorer links live in config.ts.

import type { ProtocolAddresses, Schedule } from "../chain";
import { addressUrl, config, policyUrl, txUrl } from "../config";
import type { Deployment } from "../deployment";
import { short } from "../format";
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

function Ref({ value, href, keep = 10 }: { value: string; href: string | null; keep?: number }) {
  const text = short(value, keep);
  return href ? (
    <a className="mono" href={href} target="_blank" rel="noreferrer" title={value}>
      {text}
    </a>
  ) : (
    <span className="mono" title={value}>
      {text}
    </span>
  );
}

/** The deployment this build reads; rendered only when one is bundled. */
export function OnChain({ addrs, deployment }: { addrs: ProtocolAddresses | null; deployment: Deployment | null }) {
  if (!addrs || !deployment) return null;
  const seed = deployment.settings.seedUtxo;
  return (
    <section className="explain" aria-labelledby="onchain-title">
      <h2 id="onchain-title" className="explain-title">
        {t("onchain.title", { network: deployment.network })}
      </h2>
      <p className="explain-lede">{t("onchain.lede")}</p>
      <dl className="onchain">
        <div>
          <dt>{t("onchain.market")}</dt>
          <dd>
            <Ref value={addrs.marketAddress} href={addressUrl(config, addrs.marketAddress)} keep={14} />
          </dd>
        </div>
        <div>
          <dt>{t("onchain.policy")}</dt>
          <dd>
            <Ref value={addrs.policyId} href={policyUrl(config, addrs.policyId)} />
          </dd>
        </div>
        <div>
          <dt>{t("onchain.settings")}</dt>
          <dd>
            <Ref value={`${seed.txHash}#${seed.outputIndex}`} href={txUrl(config, seed.txHash)} />
          </dd>
        </div>
        {deployment.txs.length > 0 && (
          <div>
            <dt>{t("onchain.txs")}</dt>
            <dd>
              <ul className="onchain-txs">
                {deployment.txs.map((x) => (
                  <li key={x.label}>
                    <span className="onchain-label">{x.label}</span>
                    <Ref value={x.hash} href={txUrl(config, x.hash)} keep={8} />
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}

const DAY_MS = 86_400_000;

export function Faq() {
  const items: [MessageKey, string][] = [
    ["faq.recovery.q", t("faq.recovery.a", { days: Math.round(config.recoveryWarningMs / DAY_MS) })],
    ["faq.fee.q", t("faq.fee.a")],
    ["faq.existing.q", t("faq.existing.a")],
  ];
  return (
    <section className="explain" aria-labelledby="faq-title">
      <h2 id="faq-title" className="explain-title">
        {t("faq.title")}
      </h2>
      <div className="faq">
        {items.map(([q, a]) => (
          <details key={q}>
            <summary>
              <span>{t(q)}</span>
              <svg className="faq-mark" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
                <path d="M3 9h12M9 3v12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
