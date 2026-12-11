import { describe, expect, it } from "vitest";

import { APP_DEFAULTS } from "./config";
import { defaultForm, grantTerms, parseAda, parseCount, spanLabel } from "./grantForm";

const P = APP_DEFAULTS.grant;
const NOW = 1_765_400_000_000;
const TOKEN = "11".repeat(28) + "74564553" ;

describe("grant form", () => {
  it("parses ADA with up to 6 decimals, positive only", () => {
    expect(parseAda("12")).toBe(12_000_000n);
    expect(parseAda(" 0.5 ")).toBe(500_000n);
    expect(parseAda("1.000001")).toBe(1_000_001n);
    for (const bad of ["", "0", "0.0", "-1", "1.2345678", "1e3", "1,5", "abc"]) expect(parseAda(bad)).toBeNull();
  });

  it("parses whole token counts only", () => {
    expect(parseCount("25000")).toBe(25_000n);
    for (const bad of ["", "0", "1.5", "-3"]) expect(parseCount(bad)).toBeNull();
  });

  it("starts the default form on the first presets", () => {
    const f = defaultForm(P);
    expect(f.unit).toBe("lovelace");
    expect(f.startOffsetMs).toBe(P.starts[0]);
    expect(f.durationMs).toBe(P.durations[0]);
  });

  it("builds ADA terms: start backdated a minute when 'now', recovery after end", () => {
    const r = grantTerms({ ...defaultForm(P), amount: "100", durationMs: 3_600_000 }, NOW, P);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.terms.vesting).toEqual([{ policyId: "", assetName: "", total: 100_000_000n }]);
    expect(r.terms.startTime).toBe(NOW - 60_000);
    expect(r.terms.endTime).toBe(NOW - 60_000 + 3_600_000);
    expect(r.terms.recoveryTime).toBe(r.terms.endTime + P.recoveryAfterEndMs);
    expect(r.terms.recipient).toBeUndefined();
  });

  it("splits a token unit into policy and name, and starts later when asked", () => {
    const r = grantTerms({ unit: TOKEN, amount: "250000", startOffsetMs: 600_000, durationMs: 600_000, recipient: "" }, NOW, P);
    expect(r.ok && r.terms.vesting[0]).toEqual({ policyId: "11".repeat(28), assetName: "74564553", total: 250_000n });
    expect(r.ok && r.terms.startTime).toBe(NOW + 600_000);
  });

  it("names the field that is wrong", () => {
    expect(grantTerms({ ...defaultForm(P), amount: "" }, NOW, P)).toEqual({ ok: false, error: "amount" });
    expect(grantTerms({ ...defaultForm(P), unit: TOKEN, amount: "1.5" }, NOW, P)).toEqual({ ok: false, error: "amount" });
    expect(grantTerms({ ...defaultForm(P), amount: "5", recipient: "not-an-address" }, NOW, P)).toEqual({ ok: false, error: "recipient" });
    const ok = grantTerms({ ...defaultForm(P), amount: "5", recipient: "addr_test1qrkzy8cujd6dzjjr5232ajxt3sj0jarllfkrlmz9tcjmyp" }, NOW, P);
    expect(ok.ok && ok.terms.recipient).toMatch(/^addr_test1/);
  });

  it("names preset lengths in the largest whole unit", () => {
    expect(spanLabel(600_000)).toEqual({ n: 10, unit: "minute" });
    expect(spanLabel(3_600_000)).toEqual({ n: 1, unit: "hour" });
    expect(spanLabel(30 * 86_400_000)).toEqual({ n: 30, unit: "day" });
  });
});
