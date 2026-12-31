import { Router } from "express";
import { Horizon, StrKey } from "@stellar/stellar-sdk";

const r = Router();
const horizon = new Horizon.Server(process.env.HORIZON_URL!);

r.get("/balances/:account", async (req, res, next) => {
  const { account } = req.params;

  if (!StrKey.isValidEd25519PublicKey(account)) {
    return res.status(400).json({
      ok: false,
      error: { code: "INVALID_PUBLIC_KEY", message: "Invalid Stellar public key" },
    });
  }

  try {
    const acc = await horizon.loadAccount(account);
    const balances = acc.balances.map((b: any) => {
      if (b.asset_type === "native") return { code: "XLM", issuer: null, balance: b.balance };
      return { code: b.asset_code || "UNKNOWN", issuer: b.asset_issuer || null, balance: b.balance };
    });
    const xlm = balances.find(b => b.code === "XLM")?.balance ?? "0";
    res.json({ ok: true, account, xlm, balances });
  } catch (e: any) {
    const status = e?.response?.status;
    if (status === 404) {
      return res.status(404).json({
        ok: false,
        error: { code: "ACCOUNT_NOT_FOUND", message: "Account not found on the network" },
      });
    }
    if (status && status >= 500) {
      return res.status(502).json({
        ok: false,
        error: { code: "UPSTREAM_ERROR", message: "Horizon upstream error" },
      });
    }
    if (e?.code === "ECONNREFUSED" || e?.code === "ENOTFOUND" || e?.cause?.code === "ECONNREFUSED") {
      return res.status(503).json({
        ok: false,
        error: { code: "UPSTREAM_UNAVAILABLE", message: "Horizon server unreachable" },
      });
    }
    next(e);
  }
});

export default r;