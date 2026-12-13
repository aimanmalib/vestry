// The end of the Market page: what Vestry does not do yet, and who builds it.
// Copy lives in i18n/en.json; links come from config.ts.

import { config } from "../config";
import { t, type MessageKey } from "../i18n";

const LIMITS: MessageKey[] = ["limits.audit", "limits.recovery", "limits.ada", "limits.campaign", "limits.admin", "limits.existing"];

export function Limits() {
  return (
    <section className="explain" aria-labelledby="limits-title">
      <h2 id="limits-title" className="explain-title">
        {t("limits.title")}
      </h2>
      <p className="explain-lede">{t("limits.lede")}</p>
      <ul className="limits">
        {LIMITS.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
    </section>
  );
}

export function Builder() {
  return (
    <section className="explain builder" aria-labelledby="builder-title">
      <h2 id="builder-title" className="explain-title">
        {t("builder.title")}
      </h2>
      <p className="builder-body">{t("builder.body")}</p>
      <p className="builder-links">
        <a href={config.repoUrl}>{t("builder.source")}</a>
        <a href={config.specUrl}>{t("builder.spec")}</a>
        <a href={config.proofUrl}>{t("builder.proof")}</a>
      </p>
    </section>
  );
}
