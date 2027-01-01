# Attributions

What NovaGift uses that came from somewhere else, with its source and licence where we could check it in this tree (versions as installed on 2026-12-19).

## Network identifiers and public data

| What | Where it is used | Source |
| --- | --- | --- |
| Soroswap's Testnet router id `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` | `src/lib/soroswap.ts` (the Swap page) | Published by Soroswap in the file public/testnet.contracts.json of [soroswap/core](https://github.com/soroswap/core) |
| Dogstar (XTAR) Testnet token `CCZGLAUBDKJSQK72QOZHVU7CUWKW45OZWYWCLL27AEK74U2OIBK6LXF2` | `src/lib/soroswap.ts` | Soroswap's published Testnet token list |
| Reflector's Testnet "External CEXs & DEXs" price feed `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (and the Mainnet id, unused) | `server/src/lib/reflector-feeds.ts` (reference prices) | Stellar's [oracle providers](https://developers.stellar.org/docs/data/oracles/oracle-providers) documentation |
| Circle's Testnet USDC issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` | `server/src/config/env.ts`, `src/lib/soroswap.ts`, the rig's Testnet USDC step | Circle's published Stellar Testnet USDC asset |
| The native XLM Stellar Asset Contract on Testnet | `contracts/README.md` examples | Derived from the Testnet network passphrase (the same id `Asset.native().contractId()` returns) |

These are public identifiers, not code. Testnet can be reset, which can change or remove them.

## Fonts

| Font | Package | Licence |
| --- | --- | --- |
| Inter (variable, including the italic on Welcome and Home) | `@fontsource-variable/inter` 5.3.2 | SIL Open Font License 1.1 |
| Antonio (700) | `@fontsource/antonio` 5.3.1 | SIL Open Font License 1.1 |
| DejaVu Serif (lettering in the gift models) | lettering outlined in the models; the font file is not included | Bitstream Vera terms, notice in [art/gifts/DejaVu-LICENSE.txt](../art/gifts/DejaVu-LICENSE.txt) |

## Code that follows another project

The UI primitives in `src/components/ui/` (`alert`, `badge`, `button`, `card`, `input`, `label`, `slider`, `switch`, `tabs`, `textarea` and `utils.ts`) follow the [shadcn/ui](https://ui.shadcn.com/) component pattern (Radix primitives, `class-variance-authority` and a `cn` helper). The project's first frontend came from a Figma Make export that credited shadcn/ui under the [MIT licence](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md); we have not traced each file to its upstream version.

The Studio form controls in `src/components/untitled-ui/` and the dialog frame in `src/components/ui/` (`Modal.tsx`, `modal.css`) are adapted from Untitled UI React under the MIT licence. Its notice is in [src/components/untitled-ui/LICENSE](../src/components/untitled-ui/LICENSE).

Apart from these, we found no third-party source code copied into the tree: other dependencies come through npm and, for the Rust contracts, through Cargo.

## Main packages

Installed through npm under their own licences: React 19.3.1 (MIT), Vite 6.4.6 (MIT), Tailwind CSS 4.3.5 (MIT), three 0.180.0 and @react-three/fiber 9.8.2 (MIT), Radix UI (MIT), lucide-react icons 0.540.0 (ISC), Zustand 5.1.0 (MIT), TanStack Query 5.108.7 (MIT), Express 4.22.3 (MIT), Prisma client 6.15.0 (Apache-2.0), Resend 4.8.0 (MIT), @stellar/stellar-sdk 14.6.1 (Apache-2.0), @stellar/freighter-api 5.0.0 (Apache-2.0), @creit.tech/stellar-wallets-kit 0.9.2 (MIT), qrcode 1.5.4 (MIT), jsQR 1.4.0 (Apache-2.0, used by the browser tests) and pngjs 5.0.0 (MIT, used by the browser tests). `package-lock.json` lists every package and version. The new look uses the same packages.

Two wallet connectors that the wallets kit brings in have stricter licences: `@lobstrco/signer-extension-api` 1.0.0-beta.0 (GPL-3.0) and `@creit-tech/xbull-wallet-connect` 0.2.0 (AGPL-3.0). This repository contains none of their code; `npm ci` downloads them, and a built copy of the app includes them. Read their terms before you distribute or host a build.

`passkey-kit` 0.3.0 (MIT) brings in `passkey-kit-sdk` and `passkey-factory-sdk` 0.1.0, which state no licence. Only the passkey code uses them, which is switched off, and a built copy of the app does not contain them.

## Images and 3D models

| What | Origin |
| --- | --- |
| Gift models (`public/gifts/*.glb`) and the entrance pendant (`src/arrival/charm.glb`) | Built for NovaGift in Blender by the project's own scripts. The scripts of the first two editions are in `art/gifts/`, and [its README](../art/gifts/README.md) records their origin. The scripts of the later models are not in this repository |
| The printed pictures inside `toronto.glb` and `make-a-wish.glb` | Generated with OpenAI's image tool from two NovaGift reference images supplied by the project owner and used with the owner's permission. The frame, the relief and the back were added in Blender |
| Pictures of the gifts (`public/gifts/editions/`, `heirloom-v1*.webp`, `signature-v1*.webp`) | Renders of NovaGift's own designs |
| Display stands and party popper (`src/components/gift/collection/`) | Blender renders by the project's own scripts |
| `public/nova-gift-clawmachine.png` | Generated with ChatGPT, as the content credentials inside the file state |
| Banners for Activity, Contacts, Open gift, Skin Studio and Studio (`public/gifts/{activity,contacts,open,skin-studio,studio}-banner.webp`) and the signature logo (`src/brand/NovaGift-Signature.svg`, also `public/NovaGift-Signature.svg` on Welcome) | Generated with ChatGPT by the project owner |
| The former Create banner and the Guide banner (`public/gifts/{create,guide}-banner.webp`), the sky pictures (`src/arrival/deep-field*.webp`), the clover and the wave of the Aura Points (`src/components/ui/header/aura-clover.png`, `aura-wave.svg`) and the logos (`public/nova-gift-logo.png`, `public/assets/images/novagift-logo.jpg`, `src/brand/nova-gift-logo.png`) | Made with AI tools by the project owner |
| The header logo (`public/novagift-compact.svg`) | A compact version of the signature logo above, made for the header with an AI tool. It keeps the curves of the clover and the signature and the lettering of the slogan, with a larger slogan and a simpler rim, as comments in the file say |
| The skyline on Welcome (`src/pages/welcome/skyline.webp`) | A waterfront skyline of six cities in one colour, supplied by the project owner, who states that it is the owner's own. We have no record of the tool it was made with |
| The envelope with the seal on Create (`public/gifts/atelier-seal.webp`) | Generated with OpenAI's image tool and converted to WebP for this repository |
| Blend Collection, still pictures (`src/pages/blends/art/{green,glow,lava}.webp` and the `-open` ones beside them) | Pictures of the 3D bottles below, captured in a browser from the three.js drawing |
| Blend Collection, heart charm (`src/pages/blends/art/Heart.glb`) | NovaGift's own enamel charm, built in Blender by a script and exported with Blender's glTF exporter (Khronos glTF Blender I/O 4.3.47, as the file says) |
| Blend Collection, bottles in 3D (`src/pages/blends/models/*.js`) | Drawn by the code in that folder with three.js, listed above. The designs come from the project's own study of the bottles, made from picture and motion references supplied by the project owner. Lava Pop adapts the green flask to the owner's reference picture of a red bottle |
| Menu pictures (`src/components/layout/rail-cover.webp`, `rail-sky.webp`) | Cut from the Studio banner and from the portrait sky picture above |
| Still picture of the entrance pendant (`src/arrival/afterglow.webp`) | Rendered by the project from its own model |

The earlier Figma Make export also credited photos from [Unsplash](https://unsplash.com) under the [Unsplash licence](https://unsplash.com/license); we found no Unsplash images or references in the current tree.
