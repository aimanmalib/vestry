import { describe, expect, it } from "vitest";

import { failKind } from "./components/TxDialog";
import { cborUint, checkCollateral, connectFailure } from "./wallet";

describe("collateral check", () => {
  it("encodes the CIP-30 amount as a CBOR unsigned integer", () => {
    expect(cborUint(5n)).toBe("05");
    expect(cborUint(200n)).toBe("18c8");
    expect(cborUint(5_000_000n)).toBe("1a004c4b40");
    expect(cborUint(2n ** 40n)).toBe("1b0000010000000000");
  });

  it("reports set, none, or unknown from what the wallet answers", async () => {
    expect(await checkCollateral({ getCollateral: async () => ["84a3"] })).toEqual({ state: "set", count: 1 });
    expect(await checkCollateral({ getCollateral: async () => [] })).toEqual({ state: "none" });
    expect(await checkCollateral({ getCollateral: async () => undefined })).toEqual({ state: "none" });
    expect(await checkCollateral({ experimental: { getCollateral: async () => ["a", "b"] } })).toEqual({ state: "set", count: 2 });
    expect((await checkCollateral({})).state).toBe("unknown");
    expect(
      (
        await checkCollateral({
          getCollateral: async () => {
            throw new Error("refused");
          },
        })
      ).state,
    ).toBe("unknown");
  });

  it("passes the amount to the wallet as CBOR", async () => {
    let asked: unknown;
    await checkCollateral({
      getCollateral: async (p?: { amount: string }) => {
        asked = p;
        return ["x"];
      },
    });
    expect(asked).toEqual({ amount: "1a004c4b40" });
  });
});

describe("transaction failures", () => {
  it("sorts errors into what the holder can do", () => {
    expect(failKind("TxPlanError: SIGN_DECLINED")).toBe("declined");
    expect(failKind('{"code": 2, "info": "user declined sign tx"}')).toBe("declined");
    expect(failKind("No collateral UTxO found")).toBe("collateral");
    // Lace on preprod: a buy right after cancel offered a UTxO the list had spent.
    // The ledger lists collateral complaints too; the spent input is the cause.
    expect(
      failKind(
        'TxSubmitFail ConwayUtxowFailure (UtxoFailure (CollateralContainsNonADA (MaryValue (Coin 17001998) ...))) ConwayUtxowFailure (UtxoFailure NoCollateralInputs) ConwayUtxowFailure (UtxoFailure (BadInputsUTxO (NonEmptySet (fromList [TxIn (TxId {unTxId = SafeHash \\"5dbedbb3\\"}) (TxIx {unTxIx = 1})]))))',
      ),
    ).toBe("behind");
    expect(failKind("Insufficient funds: need 12 ADA")).toBe("funds");
    expect(failKind("Settings: protocol is paused")).toBe("paused");
    expect(failKind("script failed: i9")).toBe("other");
  });
});

describe("connect failures", () => {
  // What Mesh throws when Lace 2.5 refuses enable() before its dApp connector is ready.
  const lace =
    '[BrowserWallet] An error occurred during enable: {"code":-2,"info":"Cardano wallet API is not available. The DApp connector functionality may be disabled.","name":"APIError"}.';

  it("reads the CIP-30 code out of Mesh's wrapped message", () => {
    expect(connectFailure(new Error(lace))).toEqual({
      kind: "notReady",
      message: "Cardano wallet API is not available. The DApp connector functionality may be disabled.",
    });
  });

  it("sorts a refusal, an account change and anything else", () => {
    expect(connectFailure({ code: -3, info: "user declined" }).kind).toBe("refused");
    expect(connectFailure(new Error('enable: {"code":-3,"info":"Access to wallet API denied"}')).kind).toBe("refused");
    expect(connectFailure({ code: -4, info: "account changed" }).kind).toBe("accountChanged");
    expect(connectFailure(new Error("network down"))).toEqual({ kind: "other", message: "network down" });
  });
});
