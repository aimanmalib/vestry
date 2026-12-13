// App shell: header, the routes, footer. Wires config, the deployment
// record, the chain reader and the wallet's actions into the views.

import { useCallback, useMemo, useState } from "react";

import { createActions } from "./actions";
import { protocolAddresses, readMarket, readPositions, readSettings } from "./chain";
import { Logo } from "./components/Logo";
import { TxProvider } from "./components/TxDialog";
import { WalletButton } from "./components/WalletButton";
import { config } from "./config";
import { CampaignView, type CampaignSources } from "./campaignView";
import { CreateView } from "./createView";
import { deploymentFiles, pickDeployment } from "./deployment";
import { t, type MessageKey } from "./i18n";
import { createProvider, createReader } from "./reader";
import { hrefOf, ROUTES, useRoute } from "./route";
import { SecurityView } from "./securityView";
import { shown, useLoad } from "./useLoad";
import { MarketView, PositionsView, type Unavailable } from "./views";
import type { WalletSession } from "./wallet";

export function App() {
  const route = useRoute();
  const [wallet, setWallet] = useState<WalletSession | null>(null);

  const { addrs, unavailable, reader, provider, applyDelay, deployment } = useMemo(() => {
    const provider = createProvider(config);
    const reader = createReader(config, provider);
    const deployment = pickDeployment(deploymentFiles, config.network);
    if (!deployment) {
      const u: Unavailable = {
        title: t("notDeployed.title", { network: config.network }),
        body: t("notDeployed.body", { network: config.network }),
      };
      return { addrs: null, unavailable: u, reader, provider, applyDelay: null, deployment };
    }
    const applyDelay = deployment.settings.applyDelay;
    const addrs = protocolAddresses(deployment.settings, config.networkId, deployment.market?.buyerWindowMs);
    if (!addrs) return { addrs: null, unavailable: { title: t("noBlueprint.title"), body: t("noBlueprint.body") }, reader, provider, applyDelay, deployment };
    return { addrs, unavailable: null, reader, provider, applyDelay, deployment };
  }, []);

  const actions = useMemo(
    () => (addrs && wallet ? createActions(config, provider, addrs, wallet) : null),
    [addrs, wallet, provider],
  );

  const [market, retryMarket] = useLoad(
    addrs ? () => readMarket(reader, addrs, config.networkId, config.recoveryWarningMs) : null,
    route === "market" ? config.refreshMs : 0,
    [addrs, route],
  );
  const [settings, retrySettings] = useLoad(addrs ? () => readSettings(reader, addrs, config.networkId) : null, config.refreshMs, [addrs]);
  const [positions, retryPositions] = useLoad(
    addrs && wallet ? () => readPositions(reader, addrs, config.networkId, config.recoveryWarningMs, wallet) : null,
    route === "positions" ? config.refreshMs : 0,
    [addrs, wallet, route],
  );

  // After a transaction lands: re-read the wallet (new NFTs, tokens), then the chain.
  const onLanded = useCallback(() => {
    void (async () => {
      if (wallet) {
        try {
          setWallet(await wallet.refresh());
        } catch {
          // keep the old session; the next connect re-reads it
        }
      }
      void retryMarket();
      void retrySettings();
      void retryPositions();
    })();
  }, [wallet, retryMarket, retrySettings, retryPositions]);

  const params = shown(settings)?.params;
  const findTx = useCallback(
    (hash: string) =>
      provider.fetchTxInfo(hash).then(
        (info) => Boolean(info),
        () => false,
      ),
    [provider],
  );

  const campaignSources = useMemo<CampaignSources>(
    () => ({
      fetchAddressUTxOs: (address) => reader.fetchAddressUTxOs(address),
      listed: async () =>
        addrs ? (await readMarket(reader, addrs, config.networkId, config.recoveryWarningMs)).rows.map((r) => r.name) : [],
      now: () => reader.now(),
    }),
    [reader, addrs],
  );

  return (
    <TxProvider wallet={wallet} onLanded={onLanded} findTx={findTx}>
      <div className="app">
        <a className="skip" href="#main">
          {t("skip")}
        </a>
        <header className="top">
          <a className="top-brand" href={hrefOf("market")} aria-label={t("brand.name")}>
            <Logo />
          </a>
          <nav className="top-nav" aria-label={t("nav.label")}>
            {ROUTES.map((r) => (
              <a key={r} href={hrefOf(r)} aria-current={route === r ? "page" : undefined}>
                {t(`nav.${r}` as MessageKey)}
              </a>
            ))}
          </nav>
          <div className="top-wallet">
            <WalletButton session={wallet} onSession={setWallet} />
          </div>
        </header>

        <main id="main" className="main">
          {route === "market" && (
            <MarketView
              addrs={addrs}
              deployment={deployment}
              unavailable={unavailable}
              market={market}
              settings={params}
              retry={() => void retryMarket()}
              actions={actions}
              wallet={wallet}
              onWallet={setWallet}
            />
          )}
          {route === "positions" && (
            <PositionsView
              addrs={addrs}
              unavailable={unavailable}
              wallet={wallet}
              positions={positions}
              retry={() => void retryPositions()}
              actions={actions}
            />
          )}
          {route === "create" && (
            <CreateView addrs={addrs} unavailable={unavailable} wallet={wallet} actions={actions} now={() => reader.now()} />
          )}
          {route === "campaign" && <CampaignView sources={campaignSources} />}
          {route === "security" && <SecurityView settings={settings} applyDelay={applyDelay} />}
        </main>

        <footer className="foot">
          <span>{t("footer.network", { network: config.network })}</span>
          <a href={config.specUrl}>{t("footer.spec")}</a>
          <a href={config.repoUrl}>{t("footer.source")}</a>
          <span className="mono">{t("footer.build", { sha: __BUILD_SHA__ })}</span>
          {config.fallbackFrom && <span role="status">{t("footer.fallback", { provider: config.fallbackFrom })}</span>}
        </footer>
      </div>
    </TxProvider>
  );
}
