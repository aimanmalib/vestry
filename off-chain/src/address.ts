import type { TxWallet } from "@meshsdk/core";

// A wallet's change address in bech32. Mesh wallets answer `getChangeAddress`
// in bech32; CIP-30 browser wallets answer in hex (the raw address bytes).
// Every place that reads a key hash or pays the wallet goes through here.
// Browser-safe, no dependencies.

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function toWords(bytes: number[]): number[] {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >>> bits) & 31);
    }
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
}

function bech32(prefix: string, bytes: number[]): string {
  const words = toWords(bytes);
  const expand = [...prefix].map((c) => c.charCodeAt(0) >> 5);
  expand.push(0, ...[...prefix].map((c) => c.charCodeAt(0) & 31));
  const mod = polymod([...expand, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${prefix}1${[...words, ...checksum].map((w) => CHARSET[w]).join("")}`;
}

/** A Shelley address as bech32, from bech32 (returned as is) or hex bytes. */
export function addressBech32(address: string): string {
  if (!/^[0-9a-fA-F]+$/.test(address) || address.length % 2 !== 0) return address;
  const bytes = address.match(/../g)!.map((h) => parseInt(h, 16));
  const header = bytes[0];
  const kind = header >> 4;
  const mainnet = (header & 0x0f) === 1;
  if (kind > 7 && kind !== 14 && kind !== 15) throw new Error(`Not a Shelley address: ${address.slice(0, 16)}…`);
  const prefix = kind >= 14 ? (mainnet ? "stake" : "stake_test") : mainnet ? "addr" : "addr_test";
  return bech32(prefix, bytes);
}

/** The wallet's change address in bech32, whatever form the wallet answers in. */
export async function walletChangeAddress(wallet: TxWallet): Promise<string> {
  return addressBech32(await wallet.getChangeAddress());
}
