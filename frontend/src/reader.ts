// Builds the Mesh provider and the ChainReader for the configured endpoint. Browser-only (Mesh
// providers use fetch); the pure reads live in ./chain.ts.

import { BlockfrostProvider, type KoiosProvider, YaciProvider } from "@meshsdk/core";
import { koiosProvider } from "vestry-off-chain";

import type { ChainReader } from "./chain";
import { blockfrostProjectId, type AppConfig, type EnvInput } from "./config";

type Getter = { get(path: string): Promise<unknown> };

/** Chain time from a Blockfrost-style `blocks/latest` (seconds) or a Koios `tip`. */
export function tipTime(kind: AppConfig["provider"]["kind"], body: unknown): number | null {
  if (kind === "koios") {
    const tip = Array.isArray(body) ? (body[0] as { block_time?: number } | undefined) : undefined;
    return typeof tip?.block_time === "number" ? tip.block_time * 1000 : null;
  }
  const time = (body as { time?: number } | null)?.time;
  return typeof time === "number" ? time * 1000 : null;
}

/** `url` made absolute against `origin` (Mesh needs a full URL). */
export function absoluteUrl(url: string, origin: string | undefined): string {
  return /^https?:\/\//.test(url) || !origin ? url : new URL(url, origin).href.replace(/\/+$/, "");
}

export type MeshProvider = KoiosProvider | YaciProvider | BlockfrostProvider;

/** The Mesh provider for the configured endpoint: reads, and submits transactions. */
export function createProvider(config: AppConfig, env: EnvInput): MeshProvider {
  const p = config.provider;
  const projectId = blockfrostProjectId(env);
  // Not `new KoiosProvider(url)`: without a token it sends "Bearer undefined",
  // which public Koios refuses.
  if (p.kind === "koios") return koiosProvider(absoluteUrl(p.url, globalThis.location?.origin));
  if (p.kind === "yaci") return new YaciProvider(p.url);
  return projectId ? new BlockfrostProvider(projectId) : new BlockfrostProvider(p.url);
}

export function createReader(config: AppConfig, provider: MeshProvider): ChainReader {
  const p = config.provider;
  const getter = provider as unknown as Getter;
  return {
    fetchAddressUTxOs: (address, asset) => provider.fetchAddressUTxOs(address, asset),
    now: async () => {
      try {
        return tipTime(p.kind, await getter.get(p.kind === "koios" ? "tip" : "blocks/latest")) ?? Date.now();
      } catch {
        return Date.now();
      }
    },
  };
}
