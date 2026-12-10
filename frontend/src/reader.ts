// Builds the ChainReader for the configured provider. Browser-only (Mesh
// providers use fetch); the pure reads live in ./chain.ts.

import { BlockfrostProvider, KoiosProvider, YaciProvider } from "@meshsdk/core";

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

export function createReader(config: AppConfig, env: EnvInput): ChainReader {
  const p = config.provider;
  const projectId = blockfrostProjectId(env);
  const provider =
    p.kind === "koios"
      ? new KoiosProvider(p.url)
      : p.kind === "yaci"
        ? new YaciProvider(p.url)
        : projectId
          ? new BlockfrostProvider(projectId)
          : new BlockfrostProvider(p.url);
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
