// Connect a CIP-30 wallet: one button, a native dialog listing installed
// wallets, and clear messages for no wallet / wrong network / refusal.

import { useRef, useState } from "react";

import { config } from "../config";
import { short } from "../format";
import { t } from "../i18n";
import { connectFailure, connectWallet, installedWallets, WrongNetworkError, type WalletInfo, type WalletSession } from "../wallet";

export function WalletButton({ session, onSession }: { session: WalletSession | null; onSession: (s: WalletSession | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const open = () => {
    setWallets(installedWallets());
    setError(null);
    dialog.current?.showModal();
  };

  const pick = async (w: WalletInfo) => {
    setBusy(w.id);
    setError(null);
    try {
      onSession(await connectWallet(w, config.networkId));
      dialog.current?.close();
    } catch (e) {
      if (e instanceof WrongNetworkError) setError(t("wallet.wrongNetwork", { network: config.network }));
      else {
        const why = connectFailure(e);
        setError(why.kind === "other" ? t("wallet.failed", { message: why.message }) : t(`wallet.${why.kind}`));
      }
    } finally {
      setBusy(null);
    }
  };

  if (session) {
    return (
      <button type="button" className="btn btn--ghost wallet-on" onClick={() => onSession(null)} title={t("wallet.disconnect")}>
        <span className="wallet-dot" aria-hidden="true" />
        <span className="mono">{short(session.addresses[0] ?? session.name, 5)}</span>
        <span className="sr-only">{t("wallet.disconnect")}</span>
      </button>
    );
  }

  return (
    <>
      <button type="button" className="btn btn--primary" onClick={open}>
        {t("wallet.connect")}
      </button>
      <dialog ref={dialog} className="dialog" aria-labelledby="wallet-title" onClick={(e) => e.target === dialog.current && dialog.current?.close()}>
        <div className="dialog-head">
          <h2 id="wallet-title">{t("wallet.choose")}</h2>
          <button type="button" className="icon-btn" onClick={() => dialog.current?.close()} aria-label={t("wallet.close")}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {wallets.length === 0 ? (
          <p className="dialog-text">{t("wallet.none", { network: config.network })}</p>
        ) : (
          <ul className="wallet-list">
            {wallets.map((w) => (
              <li key={w.id}>
                <button type="button" className="wallet-pick" onClick={() => void pick(w)} disabled={busy !== null}>
                  <img src={w.icon} alt="" width="28" height="28" />
                  <span>{w.name}</span>
                  {busy === w.id && <span className="reading-dot" aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
      </dialog>
    </>
  );
}
