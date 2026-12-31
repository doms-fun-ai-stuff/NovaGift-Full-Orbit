/// <reference types="vite/client" />

declare module 'vite/client' {
  interface ImportMetaEnv {
    readonly VITE_API_BASE: string;
    /** Local dev only: 'true' replaces the browser wallet with a throwaway testnet wallet. */
    readonly VITE_DEV_WALLET?: string;
    /** Local dev only, with the dev wallet: exactly 'true' makes it show a simulated wallet prompt (Approve or Decline) before it signs. */
    readonly VITE_DEV_WALLET_PROMPT?: string;
  }
}

declare global {
  interface ImportMetaEnv {
    /** Horizon the browser submits to; the local rig points it at a loopback simulator. */
    readonly VITE_HORIZON_URL?: string;
    /** Friendbot used to fund dev wallets; same loopback rule as VITE_HORIZON_URL. */
    readonly VITE_FRIENDBOT_URL?: string;
    /** Origin that ticket QR codes and copied ticket links point at (e.g. a LAN address a phone can reach). */
    readonly VITE_PUBLIC_ORIGIN?: string;
    /** Development server only, off unless exactly 'true': funding from USDC may also be approved on Stellar Testnet, by the rig's test wallet (config/studioUsdcTestnet.ts). */
    readonly VITE_STUDIO_USDC_TESTNET_ROUTE?: string;
    /** The one USDC issuer Studio funding accepts in this build (config/studioUsdc.ts); a simulated copy names the simulator's. */
    readonly VITE_STUDIO_USDC_ISSUER?: string;
    /** 'true' shows the one-click Volunteer Night demo in Studio. */
    readonly VITE_DEMO_SHORTCUT?: string;
    /** 'true' adds the Swap page (Soroswap on Testnet) and its menu entry. */
    readonly VITE_SOROSWAP_SWAP?: string;
    /** Soroswap router contract; defaults to the Testnet router Soroswap publishes. */
    readonly VITE_SOROSWAP_ROUTER_ID?: string;
  }

  interface Window {
    nova?: {
      pubkey: string;
      signAndSubmit(xdr: string): Promise<{ hash: string }>;
    };
    freighterApi?: {
      getPublicKey(): Promise<string>;
      signTransaction(xdr: string): Promise<{ signedTxXdr: string }>;
    };
  }
}

export {};
