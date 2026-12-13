// One dialog for every transaction: build it, show what it does, sign it in
// the wallet, submit it, then wait for it to land in a block. Rows and forms
// call `useTx().run(...)`; nothing is signed before the holder reads the preview.

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import type { BuiltTx } from "@meshsdk/core";

import { config, txUrl } from "../config";
import { amount, short } from "../format";
import { t, type MessageKey } from "../i18n";
import { txPreview, type TxPreview } from "../txPreview";
import type { WalletSession } from "../wallet";
import { ADA_TICKER } from "./PositionLine";

export type TxRequest = {
  /** What the holder is doing, as a sentence: "Claim from 3f2a…c901". */
  title: string;
  build: () => Promise<BuiltTx>;
  /** A sentence shown above the preview: what the holder gets for it. */
  lead?: string;
  /** A sentence shown under the preview, for what the outputs alone do not say. */
  note?: string;
};

type Phase =
  | { at: "building" }
  | { at: "review"; built: BuiltTx; preview: TxPreview }
  | { at: "signing"; preview: TxPreview }
  | { at: "waiting"; preview: TxPreview }
  | { at: "landed"; preview: TxPreview }
  | { at: "unconfirmed"; preview: TxPreview }
  | { at: "failed"; stage: "build" | "sign" | "submit"; kind: FailKind; message: string };

export type FailKind = "declined" | "behind" | "collateral" | "funds" | "paused" | "other";

/** Sort a wallet, ledger or builder error into what the holder can do about it. */
export function failKind(message: string): FailKind {
  const m = message.toLowerCase();
  if (/declin|reject(ed)? by user|user (canceled|cancelled|rejected)|sign_declined|code":\s*2\b/.test(m)) return "declined";
  // BadInputsUTxO: an input was already spent. The wallet offered a UTxO that
  // a recent transaction spent; it has not seen that block yet.
  if (m.includes("wallet_behind") || m.includes("badinputsutxo")) return "behind";
  if (/collateral/.test(m)) return "collateral";
  if (/insufficient|not enough|no utxos|balance/.test(m)) return "funds";
  if (/paused/.test(m)) return "paused";
  return "other";
}

/** An error's message with its causes (the ledger's reason sits in the cause of a refusal). */
export function errorText(e: unknown, depth = 0): string {
  let text: string;
  if (e instanceof Error) text = e.message;
  else if (typeof e === "object" && e !== null && "info" in e) text = String((e as { info: unknown }).info);
  else if (typeof e === "object" && e !== null) {
    try {
      text = JSON.stringify(e);
    } catch {
      text = String(e);
    }
  } else text = String(e);
  const cause = e instanceof Error ? e.cause : undefined;
  return cause !== undefined && depth < 3 ? `${text} — ${errorText(cause, depth + 1)}` : text;
}

const TxContext = createContext<{ run(r: TxRequest): void; busy: boolean }>({ run: () => {}, busy: false });

export const useTx = () => useContext(TxContext);

const PAYEE_LABEL: Record<string, MessageKey> = {
  grant: "tx.payee.grant",
  listing: "tx.payee.listing",
  seller: "tx.payee.seller",
  treasury: "tx.payee.treasury",
  position: "tx.payee.position",
};

/**
 * Wait until the transaction is in a block. Mesh's awaitInclusion also checks
 * that its scripts passed; a provider that does not report that (Yaci Store)
 * answers CANNOT_OBSERVE, and then `findTx` is polled instead (Mesh evaluated
 * the scripts before signing).
 */
export async function waitLanded(
  built: Pick<BuiltTx, "awaitInclusion" | "txHash">,
  findTx: (hash: string) => Promise<boolean>,
  timeoutMs = config.inclusionTimeoutMs,
  pollMs = 3000,
): Promise<boolean> {
  const started = Date.now();
  try {
    await built.awaitInclusion({ timeoutMs, pollMs });
    return true;
  } catch (e) {
    if ((e as { code?: string }).code !== "CANNOT_OBSERVE") return false;
  }
  while (Date.now() - started < timeoutMs) {
    if (await findTx(built.txHash).catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return false;
}

export function TxProvider(props: {
  wallet: WalletSession | null;
  onLanded: () => void;
  /** Is this transaction in a block? */
  findTx: (hash: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [request, setRequest] = useState<TxRequest | null>(null);
  const [phase, setPhase] = useState<Phase>({ at: "building" });
  const live = useRef(0);

  const run = useCallback((r: TxRequest) => {
    const id = ++live.current;
    setRequest(r);
    setPhase({ at: "building" });
    dialog.current?.showModal();
    r.build().then(
      (built) => {
        if (live.current !== id) return;
        setPhase({ at: "review", built, preview: txPreview(built, props.wallet?.addresses ?? []) });
      },
      (e) => {
        if (live.current !== id) return;
        const message = errorText(e);
        setPhase({ at: "failed", stage: "build", kind: failKind(message), message });
      },
    );
  }, [props.wallet]);

  const sign = async (built: BuiltTx, preview: TxPreview) => {
    const id = live.current;
    setPhase({ at: "signing", preview });
    try {
      await built.sign();
    } catch (e) {
      const message = errorText(e);
      if (live.current === id) setPhase({ at: "failed", stage: "sign", kind: failKind(message), message });
      return;
    }
    try {
      // Through the wallet (CIP-30 submitTx), so it marks the spent inputs
      // as pending and the next build does not pick them again.
      const api = props.wallet?.api as { submitTx?: unknown } | undefined;
      await (typeof api?.submitTx === "function" ? built.submit({ submitter: api as never }) : built.submit());
    } catch (e) {
      const message = errorText(e);
      if (live.current === id) setPhase({ at: "failed", stage: "submit", kind: failKind(message), message });
      return;
    }
    if (live.current === id) setPhase({ at: "waiting", preview });
    const landed = await waitLanded(built, props.findTx);
    if (live.current === id) setPhase({ at: landed ? "landed" : "unconfirmed", preview });
    props.onLanded();
  };

  const close = () => {
    live.current++;
    dialog.current?.close();
    setRequest(null);
  };

  const inFlight = phase.at === "signing" || phase.at === "waiting";
  const preview = "preview" in phase ? phase.preview : null;
  const link = preview ? txUrl(config, preview.txHash) : null;

  return (
    <TxContext.Provider value={{ run, busy: request !== null }}>
      {props.children}
      <dialog
        ref={dialog}
        className="dialog dialog--tx"
        aria-labelledby="tx-title"
        onCancel={(e) => {
          if (inFlight) e.preventDefault();
          else close();
        }}
      >
        <div className="dialog-head">
          <h2 id="tx-title">{request?.title ?? ""}</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label={t("wallet.close")} disabled={inFlight}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <TxSteps phase={phase.at} />

        {phase.at === "building" && (
          <p className="reading" role="status">
            <span className="reading-dot" aria-hidden="true" />
            {t("tx.building")}
          </p>
        )}

        {preview && request?.lead && <p className="tx-lead">{request.lead}</p>}
        {preview && <PreviewBody preview={preview} />}
        {preview && request?.note && <p className="tx-facts small">{request.note}</p>}

        {phase.at === "review" && (
          <div className="tx-actions">
            <button type="button" className="btn btn--primary" onClick={() => void sign(phase.built, phase.preview)}>
              {t("tx.sign")}
            </button>
            <button type="button" className="btn btn--ghost" onClick={close}>
              {t("tx.cancel")}
            </button>
          </div>
        )}

        {phase.at === "signing" && (
          <p className="reading" role="status">
            <span className="reading-dot" aria-hidden="true" />
            {t("tx.signing")}
          </p>
        )}

        {(phase.at === "waiting" || phase.at === "landed" || phase.at === "unconfirmed") && (
          <div className="tx-done" role="status">
            <p className="tx-done-state">
              {phase.at === "waiting" && <span className="reading-dot" aria-hidden="true" />}
              {t(phase.at === "waiting" ? "tx.waiting" : phase.at === "landed" ? "tx.landed" : "tx.unconfirmed")}
            </p>
            <p className="tx-hash" data-hash={preview!.txHash}>
              <span className="small">{t("tx.hash")}</span>
              {link ? (
                <a className="mono" href={link} target="_blank" rel="noreferrer">
                  {short(preview!.txHash, 10)}
                </a>
              ) : (
                <span className="mono">{short(preview!.txHash, 10)}</span>
              )}
            </p>
            {phase.at !== "waiting" && (
              <button type="button" className="btn btn--ghost" onClick={close}>
                {t("tx.done")}
              </button>
            )}
          </div>
        )}

        {phase.at === "failed" && (
          <div className="tx-failed" role="alert">
            <h3>{t(`tx.fail.${phase.stage}` as MessageKey)}</h3>
            <p>{t(`tx.kind.${phase.kind}` as MessageKey)}</p>
            <details className="tx-detail">
              <summary>{t("tx.detail")}</summary>
              <p className="mono small">{phase.message}</p>
            </details>
            <button type="button" className="btn btn--ghost" onClick={close}>
              {t("tx.done")}
            </button>
          </div>
        )}
      </dialog>
    </TxContext.Provider>
  );
}

const STEPS = ["review", "sign", "chain"] as const;

function TxSteps({ phase }: { phase: Phase["at"] }) {
  const reached =
    phase === "building" || phase === "review" || phase === "failed" ? 0 : phase === "signing" ? 1 : 2;
  return (
    <ol className="tx-steps" aria-label={t("tx.steps")}>
      {STEPS.map((s, i) => (
        <li key={s} className={i < reached ? "is-done" : i === reached ? "is-now" : undefined} aria-current={i === reached ? "step" : undefined}>
          {t(`tx.step.${s}` as MessageKey)}
        </li>
      ))}
    </ol>
  );
}

function PreviewBody({ preview }: { preview: TxPreview }) {
  return (
    <div className="tx-preview">
      <section aria-labelledby="tx-net">
        <h3 id="tx-net" className="tx-sub">
          {t("tx.net")}
        </h3>
        <ul className="tx-rows">
          {preview.net.length === 0 && <li className="tx-row">{t("tx.netNone")}</li>}
          {preview.net.map((a) => (
            <li key={a.unit} className="tx-row">
              <span>{a.quantity > 0n ? t("tx.receive") : t("tx.send")}</span>
              <span className={`mono ${a.quantity > 0n ? "tx-plus" : ""}`}>
                {a.quantity > 0n ? "+" : "−"}
                {amount(a.unit, a.quantity < 0n ? -a.quantity : a.quantity, ADA_TICKER)}
              </span>
            </li>
          ))}
          <li className="tx-row tx-row--fee">
            <span>{t("tx.fee")}</span>
            <span className="mono">{amount("lovelace", preview.fee, ADA_TICKER)}</span>
          </li>
        </ul>
      </section>
      {preview.payees.length > 0 && (
        <section aria-labelledby="tx-payees">
          <h3 id="tx-payees" className="tx-sub">
            {t("tx.payees")}
          </h3>
          <ul className="tx-rows">
            {preview.payees.map((p, i) => (
              <li key={`${p.address}-${i}`} className="tx-row">
                <span>
                  <span>{p.label && PAYEE_LABEL[p.label] ? t(PAYEE_LABEL[p.label]) : t("tx.payee.other")}</span>
                  <span className="tx-addr mono">{short(p.address, 8)}</span>
                </span>
                <span className="mono">{p.amounts.map((a) => amount(a.unit, a.quantity, ADA_TICKER)).join(" + ")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="tx-facts small">
        {t("tx.facts", { scripts: preview.scriptRuns, refs: preview.references })}
      </p>
    </div>
  );
}
