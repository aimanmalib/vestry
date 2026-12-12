import { KoiosProvider } from "@meshsdk/core";

/**
 * A Mesh KoiosProvider for `url`. Given a URL without a token, Mesh still
 * sends `Authorization: Bearer undefined`, which public Koios refuses (403);
 * without a token this drops the header, so the keyless public tier works.
 * Browser-safe.
 */
export function koiosProvider(url: string, token?: string): KoiosProvider {
  // A URL first selects Mesh's custom-endpoint mode (the typings only allow it alone).
  const provider = new KoiosProvider(url.replace(/\/+$/, "") as never, token ?? "");
  if (!token) {
    const axios = (provider as unknown as { _axiosInstance?: { defaults: { headers: Record<string, unknown> } } })
      ._axiosInstance;
    if (!axios) throw new Error("KoiosProvider internals changed: check koiosProvider() against the Mesh version");
    delete axios.defaults.headers.Authorization;
  }
  return provider;
}
