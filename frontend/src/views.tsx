// The two pages: Market (hero + listings) and My positions.

import { useState, type FormEvent } from "react";
import type { Params } from "vestry-off-chain";

import type { Actions } from "./actions";
import { buyBlocked, buyFee, positionButtons } from "./buy";
import type { MarketRow, PositionRow, ProtocolAddresses } from "./chain";
import { ExampleLine } from "./components/Example";
import { Builder, Limits } from "./components/About";
import { Faq, Guarantees, HowItWorks, OnChain } from "./components/Explainer";
import { ADA_TICKER, PositionLine } from "./components/PositionLine";
import { LoadError, Notice, Reading } from "./components/States";
import { useTx } from "./components/TxDialog";
import { Ramp } from "./components/Ramp";
import { Scrubber } from "./components/Scrubber";
import { VestingField } from "./components/VestingField";
import { WalletButton } from "./components/WalletButton";
import { config } from "./config";
import type { Deployment } from "./deployment";
import { featuredListing, listingAnchor } from "./featured";
import { ada, amount, bpsPercent, clock, date, percent, short } from "./format";
import { unlockLine, valueHeadline } from "./listingValue";
import { parseAda } from "./grantForm";
import { scrubGrant } from "./scrub";
import { hrefOf } from "./route";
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
        <dd className={settings ? "mono" : undefined}>{settings ? t("strip.feeValue", { fee: bpsPercent(settings.marketFeeBps) }) : t("strip.unknown")}</dd>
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
  deployment: Deployment | null;
  unavailable: Unavailable | null;
  market: Load<{ now: number; rows: MarketRow[] }>;
  settings: Params | null | undefined;
  retry: () => void;
  actions: Actions | null;
  wallet: WalletSession | null;
  onWallet: (s: WalletSession | null) => void;
}) {
  const data = shown(props.market);
  const rows = data?.rows ?? [];
  const schedules = rows.flatMap((r) => (r.schedule ? [r.schedule] : []));
  const featured = featuredListing(rows);
  const now = data?.now ?? Date.now();
  const [probe, setProbe] = useState<number | null>(null);
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <h1 className="hero-title">{t("hero.title")}</h1>
          <p className="hero-who">{t("hero.who")}</p>
          <div className="hero-actions">
            {props.wallet ? (
              <a className="btn btn--primary" href={hrefOf("positions")}>
                {t("hero.mine")}
              </a>
            ) : (
              <WalletButton session={null} onSession={props.onWallet} />
            )}
            <a className="btn btn--ghost" href={config.proofUrl}>
              {t("hero.proof")}
            </a>
          </div>
          <div className="hero-detail">
            <p className="hero-body">{t("hero.body")}</p>
            <Strip settings={props.settings} />
          </div>
        </div>
        <div className="hero-side">
          <figure className="hero-field">
            <VestingField schedules={schedules} now={now} probe={probe} label={t("hero.fieldLabel")} axis={{ today: t("hero.today"), date }} />
            <figcaption className="legend">
              <span className="legend-item">
                <svg width="22" height="10" viewBox="0 0 22 10" aria-hidden="true">
                  <path className="legend-line" d="M1 9H6L16 1H21" />
                </svg>
                {schedules.length > 0 ? t("hero.legendLine") : t("hero.legendExample")}
              </span>
              <span className="legend-item">
                <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
                  <path className="legend-fill" d="M1 9L13 1V9Z" />
                </svg>
                {t("hero.legendUnlocked")}
              </span>
              <span className="legend-item">
                <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
                  <path className="legend-now" d="M5 0V12" />
                </svg>
                {t("hero.legendToday")}
              </span>
            </figcaption>
          </figure>
          {featured && <FeaturedCard row={featured} now={now} onProbe={setProbe} />}
        </div>
      </section>

      <section className="list-section" aria-labelledby="market-title">
        <header className="list-head">
          <h2 id="market-title">{t("market.title")}</h2>
          {data && <p className="list-meta">{t("market.count", { count: rows.length })}</p>}
        </header>
        <MarketBody {...props} rows={rows} hasData={data !== undefined} paused={props.settings?.paused ?? false} feeBps={props.settings?.marketFeeBps ?? null} />
      </section>

      <HowItWorks />
      <Guarantees />
      <OnChain addrs={props.addrs} deployment={props.deployment} />
      <Faq />
      <Limits />
      <Builder />
    </>
  );
}

/** Scroll to a row without touching the hash, which carries the route. */
function jumpTo(e: { preventDefault: () => void }, id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  e.preventDefault();
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
}

/** One real listing in the first screen: price, how it compares with its grant, and a link to its row. */
function FeaturedCard({ row, now, onProbe }: { row: MarketRow; now: number; onProbe: (at: number | null) => void }) {
  const pct = row.schedule ? percent(row.schedule.vested) : "0";
  const grant = scrubGrant(row);
  return (
    <aside className="featured" aria-labelledby="featured-title">
      <p id="featured-title" className="featured-title">
        {t("hero.featured")}
      </p>
      <div className="featured-body">
        <Ramp schedule={row.schedule} label={row.schedule ? t("position.vested", { pct }) : t("position.noGrant")} />
        <p className="featured-price">
          <span className="price-value mono">{ada(row.listing.priceLovelace)}</span>
          <span className="price-unit">{ADA_TICKER}</span>
        </p>
      </div>
      {row.value && (
        <p className="featured-worth">
          <span className={row.value.kind === "ada" && row.value.discountBps >= 10 ? "price-worth price-worth--below" : "price-worth"}>{valueHeadline(row.value, ADA_TICKER)}</span>
          <span className="price-fee">{unlockLine(row.value)}</span>
        </p>
      )}
      {grant && grant.end > now && <Scrubber grant={grant} now={now} ticker={ADA_TICKER} onProbe={onProbe} />}
      <a className="featured-link" href={`#${listingAnchor(row.ref)}`} onClick={(e) => jumpTo(e, listingAnchor(row.ref))}>
        {t("hero.featuredOpen")}
      </a>
    </aside>
  );
}

function MarketBody(props: {
  addrs: ProtocolAddresses | null;
  unavailable: Unavailable | null;
  market: Load<unknown>;
  retry: () => void;
  rows: MarketRow[];
  hasData: boolean;
  paused: boolean;
  feeBps: number | null;
  actions: Actions | null;
  wallet: WalletSession | null;
}) {
  const tx = useTx();
  if (props.unavailable || !props.addrs) {
    return (
      <>
        <Notice title={props.unavailable?.title ?? ""} body={props.unavailable?.body ?? ""} />
        <ExampleLine now={Date.now()} />
      </>
    );
  }
  if (props.market.state === "error" && !props.hasData) {
    return <LoadError provider={config.provider.label} message={props.market.error} retry={props.retry} />;
  }
  if (!props.hasData) return <Reading />;
  if (props.rows.length === 0) {
    return (
      <>
        <Notice title={t("market.empty.title")} body={t("market.empty.body")} />
        <ExampleLine now={Date.now()} />
      </>
    );
  }
  const policyId = props.addrs.policyId;
  return (
    <ol className="lines">
      {props.rows.map((r) => (
        <PositionLine
          key={`${r.ref.txHash}#${r.ref.outputIndex}`}
          id={listingAnchor(r.ref)}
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
          actions={<BuyAction row={r} paused={props.paused} feeBps={props.feeBps} actions={props.actions} wallet={props.wallet} busy={tx.busy} run={tx.run} />}
          trailing={
            <p className="price">
              <span className="price-value mono">{ada(r.listing.priceLovelace)}</span>
              <span className="price-unit">{ADA_TICKER}</span>
              <span className="price-fee">{t("market.fee", { fee: bpsPercent(r.listing.maxFeeBps) })}</span>
              {r.value && (
                <span className={r.value.kind === "ada" && r.value.discountBps >= 10 ? "price-worth price-worth--below" : "price-worth"}>
                  {valueHeadline(r.value, ADA_TICKER)}
                </span>
              )}
              {r.value && <span className="price-fee">{unlockLine(r.value)}</span>}
            </p>
          }
        />
      ))}
    </ol>
  );
}

function BuyAction(props: {
  row: MarketRow;
  paused: boolean;
  feeBps: number | null;
  actions: Actions | null;
  wallet: WalletSession | null;
  busy: boolean;
  run: ReturnType<typeof useTx>["run"];
}) {
  const { row, actions, wallet } = props;
  const blocked = buyBlocked(row, { walletAddresses: wallet?.addresses ?? null, paused: props.paused });
  const why = blocked ? t(blocked) : null;
  const buy = () => {
    if (!actions) return;
    props.run({
      title: t("buy.txTitle", { id: short(row.name, 6), price: `${ada(row.listing.priceLovelace)} ${ADA_TICKER}` }),
      build: () => actions.buy({ utxo: row.utxo, listing: row.listing }),
      lead: row.value ? `${valueHeadline(row.value, ADA_TICKER)}. ${unlockLine(row.value)}.` : undefined,
      note: feeNote(row, props.feeBps),
    });
  };
  return (
    <>
      <button type="button" className="btn btn--primary btn--small" onClick={buy} disabled={why !== null || props.busy || !actions}>
        {t("buy.action")}
      </button>
      {why && <span className="action-note">{why}</span>}
    </>
  );
}

function feeNote(row: MarketRow, feeBps: number | null): string | undefined {
  if (feeBps === null) return undefined;
  const { fee, rateBps } = buyFee(row.listing.priceLovelace, row.listing.maxFeeBps, feeBps);
  return t("buy.feeNote", { fee: `${ada(fee)} ${ADA_TICKER}`, pct: bpsPercent(rateBps) });
}

function ListForm(props: { name: string; actions: Actions; busy: boolean; run: ReturnType<typeof useTx>["run"]; onClose: () => void }) {
  const [price, setPrice] = useState("");
  const [bad, setBad] = useState(false);
  const id = `price-${props.name.slice(0, 12)}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const lovelace = parseAda(price);
    if (lovelace === null) {
      setBad(true);
      return;
    }
    props.run({
      title: t("list.txTitle", { id: short(props.name, 6), price: `${ada(lovelace)} ${ADA_TICKER}` }),
      build: () => props.actions.list(props.name, lovelace),
    });
    props.onClose();
  };
  return (
    <form className="list-form" onSubmit={submit} noValidate>
      <label className="field-label" htmlFor={id}>
        {t("list.price")}
      </label>
      <div className="list-form-row">
        <input
          id={id}
          className="input mono"
          inputMode="decimal"
          autoComplete="off"
          placeholder="250"
          value={price}
          aria-invalid={bad}
          onChange={(e) => {
            setPrice(e.target.value);
            setBad(false);
          }}
        />
        <button type="submit" className="btn btn--primary btn--small" disabled={props.busy}>
          {t("list.review")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={props.onClose}>
          {t("tx.cancel")}
        </button>
      </div>
      {bad && <p className="field-error">{t("create.error.ada")}</p>}
    </form>
  );
}

function PositionActions(props: { row: PositionRow; actions: Actions | null }) {
  const tx = useTx();
  const [listing, setListing] = useState(false);
  const { row, actions } = props;
  if (!actions) return null;
  const { claimable, listed, empty, listable } = positionButtons(row);
  const id = short(row.name, 6);
  if (listing) return <ListForm name={row.name} actions={actions} busy={tx.busy} run={tx.run} onClose={() => setListing(false)} />;
  return (
    <>
      {claimable && !listed && (
        <button
          type="button"
          className="btn btn--primary btn--small"
          disabled={tx.busy}
          onClick={() => tx.run({ title: t("claim.txTitle", { id }), build: () => actions.claim(row.name) })}
        >
          {t("claim.action")}
        </button>
      )}
      {listable && (
        <button type="button" className="btn btn--ghost btn--small" disabled={tx.busy} onClick={() => setListing(true)}>
          {t("list.action")}
        </button>
      )}
      {listed && (
        <button
          type="button"
          className="btn btn--ghost btn--small"
          disabled={tx.busy}
          onClick={() =>
            tx.run({
              title: t("cancel.txTitle", { id }),
              build: () => actions.cancel({ utxo: row.listingUtxo!, listing: row.listing! }),
            })
          }
        >
          {t("cancel.action")}
        </button>
      )}
      {empty && (
        <button
          type="button"
          className="btn btn--ghost btn--small"
          disabled={tx.busy}
          onClick={() => tx.run({ title: t("close.txTitle", { id }), build: () => actions.close(row.name) })}
        >
          {t("close.action")}
        </button>
      )}
    </>
  );
}

export function PositionsView(props: {
  addrs: ProtocolAddresses | null;
  unavailable: Unavailable | null;
  wallet: WalletSession | null;
  positions: Load<{ now: number; rows: PositionRow[] }>;
  retry: () => void;
  actions: Actions | null;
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
    body = (
      <Notice
        title={t("positions.empty.title")}
        body={t("positions.empty.body")}
        action={
          <a className="btn btn--ghost" href={hrefOf("create")}>
            {t("positions.create")}
          </a>
        }
      />
    );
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
              actions={<PositionActions row={r} actions={props.actions} />}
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
