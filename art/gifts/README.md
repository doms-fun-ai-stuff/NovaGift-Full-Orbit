# NovaGift packaging source

## Origin and rights

The original and second edition meshes, folded profiles, ornamental paths, colours, animation curves, charm silhouettes, paper grain and softbox lighting were authored for NovaGift. The editable Blender files that `build.py` writes (`*.blend`) contain the original mesh, editable lettering, curves, materials, pivots and keyframes; they are not included in this repository, so run the build below with Blender to make them. The runtime models and images in `public/gifts/` are included. No commercial model, photograph, HDRI, template or downloaded texture was used for these two editions. For the later models and the page pictures, see [Attributions](../../docs/Attributions.md#images-and-3d-models). The outlined DejaVu Serif lettering uses the [included Bitstream Vera terms](DejaVu-LICENSE.txt); the font file is not included. Preserve that notice with redistributions. Project branding remains with NovaGift.

A decorative jewellery reference suggested the ovoid case; no external geometry or shaders were imported. The Studio controls around the gifts are adapted from Untitled UI ([notice](../../src/components/untitled-ui/LICENSE)). Native details, the existing buttons and Lucide icons cover these interactions.

## Build the four families

These steps build asset version 2. Use Blender 4.3.2 and the root Node installation with the local gateway running. Rebuilding replaces the corresponding editable master and export. Preserve manual edits first.

```sh
blender -b --factory-startup -t 4 --python-exit-code 1 -P art/gifts/build.py -- editions
blender -b --factory-startup -t 4 --python-exit-code 1 -P art/gifts/build.py -- editions card
node --import tsx art/gifts/posters.mjs --editions
npm run build
npm run measure:studio -- --assets-only
```

- `editions.py` exports `wax-v2.blend` and `public/gifts/wax-v2.glb`. Preserve the pressed type, rolled hinge, cut stock and inset lining. The note rises after the seal and flap release. `postcard.py` reuses the press and frame geometry for `card-v2.blend` and `public/gifts/card-v2.glb`. Its relief, star stamp, postmark and turning motion are original. Both masters use the existing font licence and material workflow.
- Keep `heirloom-v1.glb` unchanged. `src/components/gift/editionMaterials.ts` tints named slots per instance. Present retains the existing procedural box, lid and ribbon with local `boxPaper.ts` designs. No remote artwork or new texture licence is involved.
- `posters.mjs --editions` reads the shared allowed pairs and renders four poses per finish to `public/gifts/editions`. Append `--family=wax`, `--family=heirloom`, `--family=present` or `--family=card` for one set. The page is read from port 5182 unless the shell sets `NOVA_PREVIEW_PORT`. Inspect alpha, orientation, lettering, seams and framing at thumbnail and full size. Default lining is used for static images. Keep private fields outside the artwork.
- Freeze sent editions. Changed geometry or artwork needs a new version. Keep the readers, GLBs and posters for both releases. The original build commands below regenerate only the earlier artwork.

## Original assets

Use Blender 4.3.2 and the repository's installed Playwright. Run from the NovaGift root in a working copy. Rebuilding writes both source and output, so keep any hand edits separately or move them into the generators first. The committed exports are sufficient for ordinary development.

```sh
blender -b --factory-startup -t 4 --python-exit-code 1 -P art/gifts/build.py --
blender -b --factory-startup -t 4 --python-exit-code 1 -P art/gifts/build.py -- heirloom
# With the Vite gateway running on http://localhost:5182
node art/gifts/posters.mjs
node art/gifts/posters.mjs --heirloom
npm run build
npm run measure:studio
```

The script uses DejaVuSerif.ttf from the system DejaVu directory. If needed set the shell-only NOVA_FONT path to the same font for the Blender invocation. PLAYWRIGHT_CHROMIUM_EXECUTABLE can select an installed Chromium. The poster script uses the isolated sample page with motion suppressed, crops transparent padding from real WebGL frames and writes alpha WebPs. It never reads a user's gift. If the gateway mounts the directories read-only, run the scripts on the host.

| Asset | Editable source | Runtime files | Reach |
| --- | --- | --- | --- |
| Signature | build.py (writes signature-v1.blend) | public/gifts/signature-v1.glb and five WebPs | Free Signature envelope only |
| Heirloom | heirloom.py, build.py (writes heirloom-v1.blend) | public/gifts/heirloom-v1.glb and four WebPs | Free Heirloom keepsake |
| Two pendants | src/pages/studies/Pendant.tsx | Small extruded paths at the shared Bail | Development fixture only |

## Authoring contract

- Use a centered object, positive Z facing the viewer and Y up after glTF export. The source helper converts these to Blender coordinates. Signature is four units wide and 2.5 tall. Heirloom is about four units tall. Leave framing and motion to the viewer.
- The ivory stock, ear folds, gussets and pocket use softly bevelled mesh edges with planar grain UVs extending around returns. Cotton, Vellum and Laid ivory share the same tile. A small deterministic height field and local fold and seal occlusion provide relief. Silk and Insert accept the inside tint. Champagne foil, Intaglio and Wax have independent metallic and roughness values. The alternate plain envelope uses a bronze die. The original Present renderer still handles boxes, including the Signature palette.
- Keyframes 1–40 at 25 fps provide 1.56 seconds from start to finish. Use the Flap or Lid pivot, the Seal release, Note insert and Bail attachment. Attach one pendant at most. A small angular oscillation settles with the viewer. The wax carries its pendant away. The keepsake attachment stays on the base. Confirm clearance during the entire motion, including edge-on views.
- The exporter retains editable objects before applying modifiers and batching rigid parts by parent and material. Runtime motion samples all baked tracks against the existing reveal clock. Loading, skipping, replaying and settling have no payment callback. Never store arbitrary mesh or texture URLs in metadata.
- The existing renderer loads the glTF parser only for an authored object. Lighting is generated in memory with no visible environment. Dispose material, geometry, height field, mixer and environment on removal. Use the actual renderer in both themes to judge the finish. Blender's viewport omits the runtime paper shader.
- Budget 2,000,000 bytes per selection including source textures and lighting downloads, measured separately from renderer code. The exports fit without another runtime decoder. Keep static previews available during slow, failed or disabled WebGL. Opened WebP art depicts the default lining. Heirloom includes closed and open images for both directions. Amounts, messages and wallet actions remain HTML.
- Freeze v1 when sent. Introduce an allowlisted new edition and keep the old reader, original resources and static art for a new treatment. Run create/read, permissions, no-WebGL and device checks before release. Future email or printed art can use a reviewed poster generated from a fixture. Public images should never contain secret invitation data, a QR claim code, the amount or message.

## Before wider use

Confirm frame cadence and GPU behaviour on physical phones, inspect all angles in Safari and verify colour management. Review any commercial texture licence before import. Keep charm attachments in the development fixture. The production check rejects fixture and pendant chunks and measures both gift editions in dist/gifts.
