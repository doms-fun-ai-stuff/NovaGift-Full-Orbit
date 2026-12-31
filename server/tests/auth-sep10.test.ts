// @vitest-environment node
import { describe, it, expect, beforeAll } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

// Env vars must be set before module-level Keypair init in sep10.ts
process.env.WEB_AUTH_HOME_DOMAIN = "test.domain";
process.env.WEB_AUTH_DOMAIN = "auth.test.domain";
// A throwaway server key made for this run, so the file holds nothing shaped like a secret seed.
process.env.WEB_AUTH_SERVER_SECRET = Keypair.random().secret();
process.env.NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

describe("SEP-10 challenge shapes", () => {
  let issueChallenge: typeof import("../src/lib/sep10").issueChallenge;

  beforeAll(async () => {
    const mod = await import("../src/lib/sep10");
    issueChallenge = mod.issueChallenge;
  });

  it("issues a challenge XDR for a valid config and account", () => {
    const { xdr, serverAccountId, networkPassphrase } = issueChallenge({
      account: "GBZX4364PEPQTDICMIQDZ56K4T75QZCR4NBEYKO6PDRJAHZKGUOJPCXB",
      nonce: "abc123",
    });
    expect(xdr).toBeTypeOf("string");
    expect(xdr.length).toBeGreaterThan(10);
    expect(serverAccountId).toMatch(/^G/);
    expect(networkPassphrase).toBe("Test SDF Network ; September 2015");
  });

  it("includes homeDomain and webAuthDomain in response", () => {
    const result = issueChallenge({
      account: "GBZX4364PEPQTDICMIQDZ56K4T75QZCR4NBEYKO6PDRJAHZKGUOJPCXB",
      nonce: "def456",
    });
    expect(result.homeDomain).toBe("test.domain");
    expect(result.webAuthDomain).toBe("auth.test.domain");
  });
});