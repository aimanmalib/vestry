// Builds the Mesh provider and the ChainReader for the configured endpoint. Browser-only (Mesh
// providers use fetch); the pure reads live in ./chain.ts.

import { BlockfrostProvider, type KoiosProvider, YaciProvider } from "@meshsdk/core";
import { koiosProvider } from "vestry-off-chain";

import type { ChainReader } from "./chain";
import type { AppConfig } from "./config";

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
export function createProvider(config: AppConfig): MeshProvider {
  const p = config.provider;
  // Not `new KoiosProvider(url)`: without a token it sends "Bearer undefined",
  // which public Koios refuses.
  if (p.kind === "koios") return koiosProvider(absoluteUrl(p.url, globalThis.location?.origin));
  if (p.kind === "yaci") return new YaciProvider(p.url);
  if (!p.projectId) return new BlockfrostProvider(p.url);
  // Mesh derives the host from the id's prefix; the app's network and an
  // explicit VITE_BLOCKFROST_URL decide it instead, the id stays a header.
  const provider = new BlockfrostProvider(p.projectId);
  (provider as unknown as { _axiosInstance: { defaults: { baseURL?: string } } })._axiosInstance.defaults.baseURL = p.url;
  return provider;
}

type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number }>;

/**
 * One read from a keyed provider before the app starts. "refused" on 401/403,
 * a network or CORS failure, or no answer within `timeoutMs`; the app then
 * reads public Koios instead. Keyless providers are not probed.
 */
export async function probeProvider(config: AppConfig, fetchFn: Fetch = fetch, timeoutMs = config.providerProbeMs): Promise<"ok" | "refused"> {
  const p = config.provider;
  if (p.kind !== "blockfrost") return "ok";
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => (abort.abort(), reject(new Error("timeout"))), timeoutMs);
  });
  try {
    const res = await Promise.race([
      fetchFn(`${p.url}/blocks/latest`, { headers: p.projectId ? { project_id: p.projectId } : {}, signal: abort.signal }),
      late,
    ]);
    return res.status === 401 || res.status === 403 ? "refused" : "ok";
  } catch {
    return "refused";
  } finally {
    clearTimeout(timer);
  }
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
