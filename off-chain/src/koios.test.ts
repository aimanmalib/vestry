import { describe, expect, it } from "vitest";

import { koiosProvider } from "./koios.js";

const headersOf = (p: unknown) =>
  (p as { _axiosInstance: { defaults: { headers: Record<string, unknown>; baseURL: string } } })._axiosInstance.defaults;

describe("koiosProvider", () => {
  it("sends no Authorization header without a token", () => {
    const d = headersOf(koiosProvider("https://preprod.koios.rest/api/v1/"));
    expect(d.headers.Authorization).toBeUndefined();
    expect(d.baseURL).toBe("https://preprod.koios.rest/api/v1");
  });

  it("sends the token when given", () => {
    expect(headersOf(koiosProvider("https://k.example/api/v1", "t")).headers.Authorization).toBe("Bearer t");
  });
});
