import { customNetwork, type NetworkInput } from "@meshsdk/core";

// The network a local devnet runs, as Mesh needs it to turn POSIX times into
// slots. Browser-safe: the frontend and the Node helpers both use it.

/** Anything that answers Blockfrost-style GET paths (every Mesh provider does). */
export type ChainGetter = { get(path: string): Promise<any> };

/**
 * A devnet described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start
 * from the latest block's time and slot.
 */
export async function devnetNetwork(provider: ChainGetter): Promise<NetworkInput> {
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}
