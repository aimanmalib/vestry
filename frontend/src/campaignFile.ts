// The campaign file the `campaign-create` CLI writes (<name>.campaign.json):
// read it, check it belongs to this network, and keep it across reloads.

import { parseCampaignManifest, type CampaignManifest } from "vestry-off-chain";

export type ManifestResult = { ok: true; manifest: CampaignManifest } | { ok: false; error: "format" | "network" };

export function readManifest(text: string, networkId: number): ManifestResult {
  let manifest: CampaignManifest;
  try {
    manifest = parseCampaignManifest(text);
  } catch {
    return { ok: false, error: "format" };
  }
  if (manifest.networkId !== networkId) return { ok: false, error: "network" };
  return { ok: true, manifest };
}

const KEY = "vestry.campaign";

/** The campaign file opened last on this network, if any. */
export function savedManifest(networkId: number, store: Pick<Storage, "getItem"> | null = safeStorage()): CampaignManifest | null {
  const text = store?.getItem(`${KEY}.${networkId}`);
  if (!text) return null;
  const r = readManifest(text, networkId);
  return r.ok ? r.manifest : null;
}

export function saveManifest(networkId: number, text: string | null, store: Pick<Storage, "setItem" | "removeItem"> | null = safeStorage()) {
  try {
    if (text === null) store?.removeItem(`${KEY}.${networkId}`);
    else store?.setItem(`${KEY}.${networkId}`, text);
  } catch {
    // storage full or blocked: the page still works for this visit
  }
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
