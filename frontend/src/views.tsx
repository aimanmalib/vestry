// The two pages: Market (hero + listings) and My positions.

import type { Params } from "vestry-off-chain";

import type { MarketRow, PositionRow, ProtocolAddresses } from "./chain";
import { ADA_TICKER, PositionLine } from "./components/PositionLine";
import { LoadError, Notice, Reading } from "./components/States";
import { VestingField } from "./components/VestingField";
import { config } from "./config";
import { ada, amount, bpsPercent, clock, date } from "./format";
import { t } from "./i18n";
import { shown, type Load } from "./useLoad";
import type { WalletSession } from "./wallet";

export type Unavailable = { title: string; body: string };

function Strip({ settings }: { settings: Params | null | undefined }) {
  const trading = settings == null ? t("strip.unknown") : settings.paused ? t("strip.paused") : t("strip.open");
  return (
    <dl className="strip">
      <div>
        <dt>{t("strip.network")}</dt>
        <dd>{config.network}</dd>
      </div>
      <div>
        <dt>{t("strip.provider")}</dt>
        <dd>{config.provider.label}</dd>
      </div>
      <div>
        <dt>{t("strip.fee")}</dt>
        <dd className="mono">{settings ? t("strip.feeValue", { fee: bpsPercent(settings.marketFeeBps) }) : t("strip.unknown")}</dd>
      </div>
      <div>
        <dt>{t("strip.trading")}</dt>
        <dd className={settings?.paused ? "is-paused" : undefined}>{trading}</dd>
      </div>
    </dl>
  );
}

export function MarketView(props: {
  addrs: ProtocolAddresses | null;
  unavailable: Unavailable | null;
  market: Load<{ now: number; rows: MarketRow[] }>;
  settings: Params | null | undefined;
  retry: () => void;
}) {
  const data = shown(props.market);
  const rows = data?.rows ?? [];
  const schedules = rows.flatMap((r) => (r.schedule ? [r.schedule] : []));
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <h1 className="hero-title">{t("hero.title")}</h1>
          <p className="hero-body">{t("hero.body")}</p>
          <Strip settings={props.settings} />
        </div>
        <figure className="hero-field">
          <VestingField schedules={schedules} now={data?.now ?? Date.now()} label={t("hero.fieldLabel")} />
        </figure>
      </section>

      <section className="list-section" aria-labelledby="market-title">
        <header className="list-head">
          <h2 id="market-title">{t("market.title")}</h2>
          {data && <p className="list-meta">{t("market.count", { count: rows.length })}</p>}
        </header>
        <MarketBody {...props} rows={rows} hasData={data !== undefined} />
      </section>
    </>
  );
}

function MarketBody(props: {
  addrs: ProtocolAddresses | null;
  unavailable: Unavailable | null;
  market: Load<unknown>;
  retry: () => void;
  rows: MarketRow[];
  hasData: boolean;
}) {
  if (props.unavailable || !props.addrs) {
    return <Notice title={props.unavailable?.title ?? ""} body={props.unavailable?.body ?? ""} />;
  }
  if (props.market.state === "error" && !props.hasData) {
    return <LoadError provider={config.provider.label} message={props.market.error} retry={props.retry} />;
  }
  if (!props.hasData) return <Reading />;
  if (props.rows.length === 0) return <Notice title={t("market.empty.title")} body={t("market.empty.body")} />;
  const policyId = props.addrs.policyId;
  return (
    <ol className="lines">
      {props.rows.map((r) => (
        <PositionLine
          key={`${r.ref.txHash}#${r.ref.outputIndex}`}
          name={r.name}
          policyId={policyId}
          health={r.health}
          schedule={r.schedule}
          note={
            <p className="line-note">
              {t("market.minBacking", {
                amount: r.listing.minBacking.map((b) => amount(b.policyId + b.assetName || "lovelace", b.quantity, ADA_TICKER)).join(" + "),
              })}
              {!r.backed && <strong className="warn"> {t("market.backingShort")}</strong>}
            </p>
          }
          trailing={
            <p className="price">
              <span className="price-value mono">{ada(r.listing.priceLovelace)}</span>
              <span className="price-unit">{ADA_TICKER}</span>
              <span className="price-fee">{t("market.fee", { fee: bpsPercent(r.listing.maxFeeBps) })}</span>
            </p>
          }
        />
      ))}
    </ol>
  );
}

export function PositionsView(props: {
  addrs: ProtocolAddresses | null;
  unavailable: Unavailable | null;
  wallet: WalletSession | null;
  positions: Load<{ now: number; rows: PositionRow[] }>;
  retry: () => void;
}) {
  const data = shown(props.positions);
  let body;
  if (props.unavailable || !props.addrs) {
    body = <Notice title={props.unavailable?.title ?? ""} body={props.unavailable?.body ?? ""} />;
  } else if (!props.wallet) {
    body = <Notice title={t("positions.connect.title")} body={t("positions.connect.body")} />;
  } else if (props.positions.state === "error" && !data) {
    body = <LoadError provider={config.provider.label} message={props.positions.error} retry={props.retry} />;
  } else if (!data) {
    body = <Reading />;
  } else if (data.rows.length === 0) {
    body = <Notice title={t("positions.empty.title")} body={t("positions.empty.body")} />;
  } else {
    const policyId = props.addrs.policyId;
    body = (
      <ol className="lines">
        {data.rows.map((r) => {
          const claimable = r.health.best?.claimable.filter((c) => c.total > 0n) ?? [];
          return (
            <PositionLine
              key={r.name}
              name={r.name}
              policyId={policyId}
              health={r.health}
              schedule={r.schedule}
              note={
                r.schedule && r.health.best?.datum ? (
                  <p className="line-note">{t("position.recovery", { date: date(r.schedule.recovery) })}</p>
                ) : undefined
              }
              trailing={
                <div className="claim">
                  <span className="claim-label">{claimable.length > 0 ? t("position.claimable") : t("position.nothing")}</span>
                  {claimable.map((c) => (
                    <span key={c.policyId + c.assetName} className="claim-value mono">
                      {amount(c.policyId + c.assetName || "lovelace", c.total, ADA_TICKER)}
                    </span>
                  ))}
                  {r.listing && <span className="claim-listed">{t("position.listedFor", { price: `${ada(r.listing.priceLovelace)} ${ADA_TICKER}` })}</span>}
                </div>
              }
            />
          );
        })}
      </ol>
    );
  }
  return (
    <section className="list-section list-section--page" aria-labelledby="positions-title">
      <header className="list-head">
        <h1 id="positions-title" className="page-title">
          {t("positions.title")}
        </h1>
        {data && props.wallet && <p className="list-meta">{t("positions.count", { count: data.rows.length })}</p>}
      </header>
      {body}
      {props.positions.state === "ready" && <p className="updated small">{t("load.updated", { time: clock(props.positions.at) })}</p>}
    </section>
  );
}
