// App shell: header, the two routes, footer. Wires config, the deployment
// record and the chain reader into the views.

import { useMemo, useState } from "react";

import { protocolAddresses, readMarket, readPositions, readSettings } from "./chain";
import { Logo } from "./components/Logo";
import { WalletButton } from "./components/WalletButton";
import { config, type EnvInput } from "./config";
import { deploymentFiles, pickDeployment } from "./deployment";
import { t } from "./i18n";
import { createReader } from "./reader";
import { hrefOf, useRoute, type Route } from "./route";
import { shown, useLoad } from "./useLoad";
import { MarketView, PositionsView, type Unavailable } from "./views";
import type { WalletSession } from "./wallet";

const NAV: Route[] = ["market", "positions"];

export function App() {
  const route = useRoute();
  const [wallet, setWallet] = useState<WalletSession | null>(null);

  const { addrs, unavailable, reader } = useMemo(() => {
    const reader = createReader(config, import.meta.env as EnvInput);
    const deployment = pickDeployment(deploymentFiles, config.network);
    if (!deployment) {
      const u: Unavailable = {
        title: t("notDeployed.title", { network: config.network }),
        body: t("notDeployed.body", { network: config.network }),
      };
      return { addrs: null, unavailable: u, reader };
    }
    const addrs = protocolAddresses(deployment.settings, config.networkId);
    if (!addrs) return { addrs: null, unavailable: { title: t("noBlueprint.title"), body: t("noBlueprint.body") }, reader };
    return { addrs, unavailable: null, reader };
  }, []);

  const [market, retryMarket] = useLoad(
    addrs ? () => readMarket(reader, addrs, config.networkId, config.recoveryWarningMs) : null,
    route === "market" ? config.refreshMs : 0,
    [addrs, route],
  );
  const [settings] = useLoad(addrs ? () => readSettings(reader, addrs, config.networkId) : null, config.refreshMs, [addrs]);
  const [positions, retryPositions] = useLoad(
    addrs && wallet ? () => readPositions(reader, addrs, config.networkId, config.recoveryWarningMs, wallet) : null,
    route === "positions" ? config.refreshMs : 0,
    [addrs, wallet, route],
  );

  return (
    <div className="app">
      <a className="skip" href="#main">
        {t("skip")}
      </a>
      <header className="top">
        <a className="top-brand" href={hrefOf("market")} aria-label={t("brand.name")}>
          <Logo />
        </a>
        <nav className="top-nav" aria-label={t("nav.label")}>
          {NAV.map((r) => (
            <a key={r} href={hrefOf(r)} aria-current={route === r ? "page" : undefined}>
              {t(r === "market" ? "nav.market" : "nav.positions")}
            </a>
          ))}
        </nav>
        <div className="top-wallet">
          <WalletButton session={wallet} onSession={setWallet} />
        </div>
      </header>

      <main id="main" className="main">
        {route === "market" ? (
          <MarketView addrs={addrs} unavailable={unavailable} market={market} settings={shown(settings)} retry={() => void retryMarket()} />
        ) : (
          <PositionsView
            addrs={addrs}
            unavailable={unavailable}
            wallet={wallet}
            positions={positions}
            retry={() => void retryPositions()}
          />
        )}
      </main>

      <footer className="foot">
        <span>{t("footer.network", { network: config.network })}</span>
        <a href={config.specUrl}>{t("footer.spec")}</a>
        <a href={config.repoUrl}>{t("footer.source")}</a>
        <span className="mono">{t("footer.build", { sha: __BUILD_SHA__ })}</span>
      </footer>
    </div>
  );
}
