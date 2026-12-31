// The tracked record of the keepsake's one public picture (artwork-record.json beside this file), and whether this
// checkout has that very picture. The reading itself is in scripts/rig/lib/keepsake-artwork.mjs, because the rig's
// launcher needs it at every start; this file passes its names on, so the pilot's programs and tests find them here.
//
// Without the picture the keepsake is not offered, and nothing else in the demo breaks (see there).
export { PICTURE, RECORD, recordedArtwork } from '../rig/lib/keepsake-artwork.mjs';
