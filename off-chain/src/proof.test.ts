import { describe, expect, it } from "vitest";

import { explainReason, proofReadmeTable, type ProofRecord, proofMarkdown, shortReason, txMetrics } from "./proof.js";

const H = (c: string) => c.repeat(64);

const record: ProofRecord = {
  network: "preprod",
  wallets: { seller: "addr_test1seller", buyer: "addr_test1buyer" },
  state: {},
  steps: [
    { kind: "tx", label: "grant", what: "Mint the NFT and lock 60 ADA", hash: H("a"), fee: "412345", sizeBytes: 1234, mem: "0", steps: "0" },
    { kind: "refused", label: "i2", invariant: "I2", what: "Old owner claims | after sale", refusedBy: "script", reason: "holder failed" },
    { kind: "tx", label: "buy", what: "Buy", hash: H("b"), fee: "1000000", sizeBytes: 9000, mem: "1234567", steps: "987654321" },
  ],
};

describe("proofMarkdown", () => {
  const md = proofMarkdown(record, "https://preprod.cardanoscan.io");

  it("links every transaction to the explorer and sums the fees", () => {
    expect(md).toContain(`[aaaaaaaaaa…](https://preprod.cardanoscan.io/transaction/${H("a")})`);
    expect(md).toContain("## Transactions (2)");
    expect(md).toContain("Total fees: 1.412345 ADA over 2 transactions.");
  });

  it("groups large numbers and formats ADA with six decimals", () => {
    expect(md).toContain("| 0.412345 | 1 234 | 0 | 0 |");
    expect(md).toContain("| 1.000000 | 9 000 | 1 234 567 | 987 654 321 |");
  });

  it("lists refusals with what refused them and escapes table pipes", () => {
    expect(md).toContain("## Refused attacks (1)");
    expect(md).toContain("| 1 | I2 | Old owner claims \\| after sale | script | holder failed |");
  });

  it("links the wallet addresses", () => {
    expect(md).toContain("| buyer | [`addr_test1buyer`](https://preprod.cardanoscan.io/address/addr_test1buyer) |");
  });
});

describe("txMetrics", () => {
  it("prefers the signed transaction for the size", () => {
    const m = txMetrics({ fee: 5n, exUnits: { mem: 1n, steps: 2n }, tx: "aa", signedTx: "aabbcc" });
    expect(m).toEqual({ fee: "5", sizeBytes: 3, mem: "1", steps: "2" });
  });
});

describe("shortReason", () => {
  it("shortens hex blobs and long messages to one line", () => {
    const r = shortReason(new Error(`failed\n  at ${"f".repeat(80)} trace`), 40);
    expect(r).toBe("failed at ffffffff… trace");
    expect(shortReason("x".repeat(100), 10)).toBe("xxxxxxxxx…");
  });
});

describe("explainReason", () => {
  const market = "af6276de9851d29b8c2f95893b6eb886512408981c99a2ab0cecee4f";
  it("names the validator and redeemer of a script failure", () => {
    const r = `script spend: script evaluation failed: Spend[2] failed: Error evaluated script: ${market} spent budget`;
    expect(explainReason(r, { [market]: "market" })).toBe("`market` failed (redeemer Spend[2])");
    expect(explainReason(r)).toBe("`script af6276de…` failed (redeemer Spend[2])");
  });
  it("names the ledger rule of a node rejection", () => {
    const r = '{"error":["ConwayUtxowFailure (MissingVKeyWitnessesUTXOW (NonEmptySet';
    expect(explainReason(r)).toBe("ledger rule `MissingVKeyWitnessesUTXOW`");
  });
  it("keeps anything else as recorded", () => {
    expect(explainReason("Position x is Unbacked")).toBe("Position x is Unbacked");
  });
});

describe("proofReadmeTable", () => {
  it("links the key steps it has and ends with the totals", () => {
    const table = proofReadmeTable(record, "https://x.io").split("\n");
    expect(table).toHaveLength(5);
    expect(table[2]).toBe(`| Mint the NFT and lock 60 ADA | [aaaaaaaaaa…](https://x.io/transaction/${H("a")}) | 0.412345 | 1 234 |`);
    expect(table[4]).toBe("| All: 2 transactions, 1 refused attacks | [docs/preprod-proof.md](docs/preprod-proof.md) | 1.412345 | |");
  });
});
