// Campaign report: open the file `campaign-create` wrote, read every grant
// from the chain, and show what was allocated, has vested, was claimed, is
// still locked and is listed for sale.

import { assetUnit, campaignReport, readCampaignChain, type CampaignGrantReport, type CampaignManifest } from "vestry-off-chain";
import { useCallback, useState, type ChangeEvent } from "react";

import { HealthBadge } from "./components/Health";
import { ADA_TICKER } from "./components/PositionLine";
import { LoadError, Notice, Reading } from "./components/States";
import { config } from "./config";
import { readManifest, saveManifest, savedManifest } from "./campaignFile";
import { amount, date, short } from "./format";
import { t, type MessageKey } from "./i18n";
import { shown, useLoad } from "./useLoad";

export type CampaignSources = {
  fetchAddressUTxOs: (address: string) => Promise<import("@meshsdk/core").UTxO[]>;
  /** Position names listed on the market now. */
  listed: () => Promise<string[]>;
  now: () => Promise<number>;
};

export function CampaignView({ sources }: { sources: CampaignSources }) {
  const [manifest, setManifest] = useState<CampaignManifest | null>(() => savedManifest(config.networkId));
  const [error, setError] = useState<"format" | "network" | null>(null);

  const onFile = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    const r = readManifest(text, config.networkId);
    if (!r.ok) return setError(r.error);
    setError(null);
    saveManifest(config.networkId, text);
    setManifest(r.manifest);
  }, []);

  const [report, retry] = useLoad(
    manifest
      ? async () => {
          const [listed, at] = await Promise.all([sources.listed().catch(() => []), sources.now()]);
          const chain = await readCampaignChain(sources, manifest, listed);
          return campaignReport(manifest, chain, at);
        }
      : null,
    config.refreshMs,
    [manifest],
  );
  const r = shown(report);
  const unit = manifest ? assetUnit(manifest.asset) : "lovelace";
  const q = (n: bigint) => amount(unit, n, ADA_TICKER);

  return (
    <section className="list-section list-section--page campaign" aria-labelledby="campaign-title">
      <header className="list-head">
        <h1 id="campaign-title" className="page-title">
          {t("campaign.title")}
        </h1>
      </header>
      <p className="security-lede">{t("campaign.lede")}</p>

      <div className="campaign-open">
        <label className="btn btn--ghost file-button">
          {manifest ? t("campaign.openOther") : t("campaign.open")}
          <input type="file" accept=".json,application/json" onChange={(e) => void onFile(e)} />
        </label>
        {manifest && (
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              saveManifest(config.networkId, null);
              setManifest(null);
            }}
          >
            {t("campaign.forget")}
          </button>
        )}
        {error && (
          <p className="field-error" role="alert">
            {t(`campaign.error.${error}` as MessageKey, { network: config.network })}
          </p>
        )}
      </div>

      {!manifest && <Notice title={t("campaign.empty.title")} body={t("campaign.empty.body")} />}

      {manifest && (
        <>
          <h2 className="form-title campaign-name">{manifest.name}</h2>
          <p className="muted small">
            {t("campaign.schedule", { start: date(manifest.startTime), end: date(manifest.endTime), recovery: date(manifest.recoveryTime) })}
          </p>
          {report.state === "error" && <LoadError provider={config.provider.label} message={report.error} retry={() => void retry()} />}
          {!r && report.state !== "error" && <Reading />}
          {r && (
            <>
              <dl className="strip strip--campaign">
                <div>
                  <dt>{t("campaign.total.grants")}</dt>
                  <dd className="mono">{t("campaign.total.grantsValue", { created: r.totals.created, grants: r.totals.grants })}</dd>
                </div>
                <div>
                  <dt>{t("campaign.total.allocated")}</dt>
                  <dd className="mono">{q(r.totals.allocated)}</dd>
                </div>
                <div>
                  <dt>{t("campaign.total.vested")}</dt>
                  <dd className="mono">{q(r.totals.vested)}</dd>
                </div>
                <div>
                  <dt>{t("campaign.total.claimed")}</dt>
                  <dd className="mono">{q(r.totals.claimed)}</dd>
                </div>
                <div>
                  <dt>{t("campaign.total.locked")}</dt>
                  <dd className="mono">{q(r.totals.locked)}</dd>
                </div>
                <div>
                  <dt>{t("campaign.total.listed")}</dt>
                  <dd className="mono">{r.totals.listed === 0 ? "0" : t("campaign.total.listedValue", { n: r.totals.listed, amount: q(r.totals.listedAllocated) })}</dd>
                </div>
              </dl>
              <p className="muted small">{t("campaign.at", { at: date(r.at) })}</p>
              <ul className="campaign-rows" aria-label={t("campaign.rows")}>
                {r.rows.map((row, i) => (
                  <CampaignLine key={`${row.recipient}-${i}`} row={row} q={q} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

function CampaignLine({ row, q }: { row: CampaignGrantReport; q: (n: bigint) => string }) {
  const status =
    row.status === "pending" || row.status === "closed" ? (
      <span className={`badge badge--${row.status}`}>{t(`campaign.status.${row.status}` as MessageKey)}</span>
    ) : (
      <HealthBadge status={row.status} />
    );
  return (
    <li className="campaign-row">
      <div className="campaign-who">
        <span className="mono">{short(row.recipient, 10)}</span>
        <span className="muted small mono">{row.position ? t("campaign.position", { id: short(row.position) }) : t("campaign.noPosition")}</span>
      </div>
      <div className="campaign-status">
        {status}
        {row.listed && <span className="small">{t("campaign.listed")}</span>}
      </div>
      <dl className="campaign-figures">
        <div>
          <dt>{t("campaign.total.allocated")}</dt>
          <dd className="mono">{q(row.allocated)}</dd>
        </div>
        <div>
          <dt>{t("campaign.total.vested")}</dt>
          <dd className="mono">{q(row.vested)}</dd>
        </div>
        <div>
          <dt>{t("campaign.total.claimed")}</dt>
          <dd className="mono">{q(row.claimed)}</dd>
        </div>
        <div>
          <dt>{t("campaign.total.locked")}</dt>
          <dd className="mono">{q(row.locked)}</dd>
        </div>
      </dl>
    </li>
  );
}
