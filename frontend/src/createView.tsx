// Create: mint the demo token, check collateral, and lock a new grant as a
// position NFT. Every transaction goes through the shared review dialog.

import { useState, type FormEvent } from "react";

import type { Actions } from "./actions";
import type { ProtocolAddresses } from "./chain";
import { ADA_TICKER } from "./components/PositionLine";
import { Notice } from "./components/States";
import { useTx } from "./components/TxDialog";
import { config } from "./config";
import { amount, assetLabel, date, quantity } from "./format";
import { defaultForm, grantTerms, spanLabel, type GrantError, type GrantForm } from "./grantForm";
import { t, type MessageKey } from "./i18n";
import type { Unavailable } from "./views";
import { checkCollateral, type CollateralCheck, type WalletSession } from "./wallet";

function span(ms: number, prefix: "in" | "for"): string {
  const { n, unit } = spanLabel(ms);
  return t(`span.${prefix}.${unit}${n === 1 ? "" : "s"}` as MessageKey, { n });
}

function Chips(props: { name: string; legend: string; options: number[]; value: number; label: (v: number) => string; onPick: (v: number) => void }) {
  return (
    <fieldset className="chips">
      <legend>{props.legend}</legend>
      <div className="chips-row">
        {props.options.map((v) => (
          <label key={v} className="chip">
            <input type="radio" name={props.name} checked={props.value === v} onChange={() => props.onPick(v)} />
            <span>{props.label(v)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function CreateView(props: {
  addrs: ProtocolAddresses | null;
  unavailable: Unavailable | null;
  wallet: WalletSession | null;
  actions: Actions | null;
  now: () => Promise<number>;
}) {
  const tx = useTx();
  const presets = config.grant;
  const [form, setForm] = useState<GrantForm>(() => defaultForm(presets));
  const [error, setError] = useState<GrantError | null>(null);
  const [collateral, setCollateral] = useState<CollateralCheck | "checking" | null>(null);

  let gate = null;
  if (props.unavailable || !props.addrs) gate = <Notice title={props.unavailable?.title ?? ""} body={props.unavailable?.body ?? ""} />;
  else if (!props.wallet || !props.actions) gate = <Notice title={t("create.connect.title")} body={t("create.connect.body")} />;

  const policyId = props.addrs?.policyId ?? "";
  const tokens = (props.wallet?.units ?? []).filter((u) => u !== "lovelace" && !u.startsWith(policyId));
  const isAda = form.unit === "lovelace";
  const set = (patch: Partial<GrantForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const actions = props.actions;
    if (!actions) return;
    const checked = grantTerms(form, Date.now(), presets);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    tx.run({
      title: t("create.txTitle", { amount: `${form.amount.trim()} ${assetLabel(form.unit, ADA_TICKER)}` }),
      build: async () => {
        const fresh = grantTerms(form, await props.now(), presets);
        if (!fresh.ok) throw new Error(fresh.error);
        return actions.createGrant(fresh.terms);
      },
    });
  };

  const mint = () => {
    const actions = props.actions;
    if (!actions) return;
    tx.run({
      title: t("demo.txTitle", { amount: quantity(config.demoMintAmount) }),
      build: () => actions.mintDemo(config.demoMintAmount),
    });
  };

  const check = async () => {
    if (!props.wallet) return;
    setCollateral("checking");
    setCollateral(await checkCollateral(props.wallet.api));
  };

  const preview = grantTerms({ ...form, amount: form.amount.trim() || "1" }, Date.now(), presets);

  return (
    <section className="list-section list-section--page create" aria-labelledby="create-title">
      <header className="list-head">
        <h1 id="create-title" className="page-title">
          {t("create.title")}
        </h1>
      </header>
      {gate ?? (
        <div className="create-grid">
          <form className="grant-form" onSubmit={submit} noValidate>
            <h2 className="form-title">{t("create.grant.title")}</h2>
            <p className="form-lede">{t("create.grant.body")}</p>

            <div className="field-pair">
              <label className="field-label" htmlFor="grant-asset">
                {t("create.asset")}
              </label>
              <select id="grant-asset" className="input" value={form.unit} onChange={(e) => set({ unit: e.target.value, amount: "" })}>
                <option value="lovelace">{ADA_TICKER}</option>
                {tokens.map((u) => (
                  <option key={u} value={u}>
                    {assetLabel(u, ADA_TICKER)}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-pair">
              <label className="field-label" htmlFor="grant-amount">
                {t("create.amount")}
              </label>
              <input
                id="grant-amount"
                className="input mono"
                inputMode={isAda ? "decimal" : "numeric"}
                autoComplete="off"
                placeholder={isAda ? "100" : "25000"}
                value={form.amount}
                aria-invalid={error === "amount"}
                aria-describedby={error === "amount" ? "grant-amount-error" : undefined}
                onChange={(e) => set({ amount: e.target.value })}
              />
              {error === "amount" && (
                <p id="grant-amount-error" className="field-error">
                  {t(isAda ? "create.error.ada" : "create.error.count")}
                </p>
              )}
            </div>

            <Chips
              name="grant-start"
              legend={t("create.start")}
              options={presets.starts}
              value={form.startOffsetMs}
              label={(v) => (v === 0 ? t("create.startNow") : span(v, "in"))}
              onPick={(v) => set({ startOffsetMs: v })}
            />
            <Chips
              name="grant-length"
              legend={t("create.length")}
              options={presets.durations}
              value={form.durationMs}
              label={(v) => span(v, "for")}
              onPick={(v) => set({ durationMs: v })}
            />

            <div className="field-pair">
              <label className="field-label" htmlFor="grant-recipient">
                {t("create.recipient")}
              </label>
              <input
                id="grant-recipient"
                className="input mono"
                autoComplete="off"
                spellCheck={false}
                placeholder={t("create.recipientPlaceholder")}
                value={form.recipient}
                aria-invalid={error === "recipient"}
                aria-describedby={error === "recipient" ? "grant-recipient-error" : undefined}
                onChange={(e) => set({ recipient: e.target.value })}
              />
              {error === "recipient" && (
                <p id="grant-recipient-error" className="field-error">
                  {t("create.error.recipient")}
                </p>
              )}
            </div>

            {preview.ok && (
              <p className="form-summary">
                {t("create.summary", {
                  start: date(preview.terms.startTime),
                  end: date(preview.terms.endTime),
                  recovery: date(preview.terms.recoveryTime),
                })}
              </p>
            )}

            <button type="submit" className="btn btn--primary" disabled={tx.busy}>
              {t("create.submit")}
            </button>
          </form>

          <aside className="create-side">
            <section className="side-block" aria-labelledby="demo-title">
              <h2 id="demo-title" className="form-title">
                {t("demo.title")}
              </h2>
              <p className="form-lede">{t("demo.body")}</p>
              <button type="button" className="btn btn--ghost" onClick={mint} disabled={tx.busy}>
                {t("demo.mint", { amount: quantity(config.demoMintAmount) })}
              </button>
            </section>

            <section className="side-block" aria-labelledby="collateral-title">
              <h2 id="collateral-title" className="form-title">
                {t("collateral.title")}
              </h2>
              <p className="form-lede">{t("collateral.body")}</p>
              <button type="button" className="btn btn--ghost" onClick={() => void check()} disabled={collateral === "checking"}>
                {t("collateral.check")}
              </button>
              {collateral && collateral !== "checking" && (
                <p className={`collateral-result ${collateral.state === "set" ? "" : "is-warn"}`} role="status">
                  {collateral.state === "set"
                    ? t("collateral.set", { count: collateral.count })
                    : collateral.state === "none"
                      ? t("collateral.none")
                      : t("collateral.unknown")}
                </p>
              )}
              <p className="small muted">{t("collateral.help", { amount: amount("lovelace", 5_000_000n, ADA_TICKER) })}</p>
            </section>
          </aside>
        </div>
      )}
    </section>
  );
}
