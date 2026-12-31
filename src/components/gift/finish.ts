import type { SkinId } from '@/lib/presentation';

// Edition 1 is frozen with each gift. Add a new edition for future art changes.
type Finish = {
  name: string;
  material: string;
  colors: string[];
  metal: string;
  ink: string;
  glow: string;
};
function finish(
  name: string,
  material: string,
  colors: string[],
  glow: string,
  metal = '#ddedff',
  ink = '#241857'
): Finish {
  return { name, material, colors, glow, metal, ink };
}

export const finishes: Record<SkinId, Finish> = {
  heirloom: finish(
    'Heirloom',
    'Enamel · Gold filigree',
    ['#006353', '#08b88d', '#073044', '#e3ac51'],
    '#08b88d',
    '#e3ac51',
    '#073044'
  ),
  signature: finish(
    'Signature',
    'Ivory paper · Gold foil',
    ['#e2c398', '#fff6e6', '#f8e7cd', '#f3dbba'],
    '#a32036',
    '#d1a451',
    '#6e1728'
  ),
  vaporwave: finish(
    'Vaporwave',
    'Holographic foil',
    [
      '#5144db',
      '#4edcfa',
      '#d7f9ff',
      '#ad92fb',
      '#7e50eb',
      '#f69ee4',
      '#ffdfdd',
      '#8683ff',
      '#5fe6ff',
    ],
    '#9065ff'
  ),
  obsidian: finish(
    'Obsidian Gold',
    'Brushed metal',
    ['#101521', '#373a42', '#22252c', '#101115', '#26282d', '#0f1219'],
    '#cc9154',
    '#ffd888',
    '#251a11'
  ),
  iceglass: finish(
    'Iceglass',
    'Frosted pearl',
    ['#9bcaf5', '#e4f3ff', '#fefaff', '#d9cdff', '#cde5ff', '#a1e6f5', '#edf7ff'],
    '#60c7ef',
    '#faffff',
    '#366b9b'
  ),
  auroraUnique: finish(
    'Aurora',
    'Iridescent silk',
    ['#0b1e59', '#145ea8', '#54eddb', '#117cc4', '#28378b', '#8650ed', '#171c63'],
    '#19cfcd',
    '#a5fff3',
    '#12225f'
  ),
  silver: finish(
    'Silver',
    'Satin alloy',
    ['#9da6b4', '#eeeff3', '#d5d8e0', '#969fac', '#f7f9ff'],
    '#a7bcd8'
  ),
  amethyst: finish(
    'Amethyst',
    'Polished crystal',
    ['#7131c9', '#b980ff', '#8733ff', '#6c28cc', '#e0c2ff'],
    '#aa68ff'
  ),
  coral: finish(
    'Coral',
    'Silk satin',
    ['#ef674f', '#ff9e80', '#ff6f91', '#ffc3a0'],
    '#ff8e76',
    '#ffede1',
    '#743e50'
  ),
  pixelMint: finish(
    'Pixel Mint',
    'Mint lacquer',
    ['#88dbc7', '#d1fff3', '#a1ffe0', '#6fffd9', '#e1fff8'],
    '#32d9b2',
    '#f1fff8',
    '#11625d'
  ),
  holoBlue: finish(
    'Holo Blue',
    'Blue foil',
    ['#1e2fff', '#4e6bff', '#7aa2ff', '#c1d3ff', '#506ff4'],
    '#5381fb'
  ),
  cameo: finish(
    'Cameo',
    'Matte camouflage',
    ['#606c38', '#283618', '#b7b78a', '#3a5a40'],
    '#8fba83',
    '#ece6cc',
    '#2a392d'
  ),
  emerald: finish(
    'Emerald',
    'Cut gemstone',
    ['#00d49a', '#00b37e', '#089e78', '#34f2b3'],
    '#32d69d',
    '#cbffec',
    '#124744'
  ),
  sunset: finish(
    'Sunset',
    'Solar satin',
    ['#ff9a1a', '#ff6a00', '#ff3d6e', '#8a64ff'],
    '#ff856c',
    '#ffe1b8',
    '#643153'
  ),
  starlight: finish(
    'Starlight',
    'Midnight enamel',
    ['#0a1433', '#162447', '#1f4068', '#1b1b2f'],
    '#759cff'
  ),
  solarFlare: finish(
    'Solar Flare',
    'Sunlit brass',
    ['#ffb703', '#fd632f', '#ff3d00', '#ffe5a5'],
    '#ff833b',
    '#ffdf9a',
    '#732610'
  ),
  lumenBeam: finish(
    'Lumen Beam',
    'Electric chrome',
    ['#1d2bff', '#4e6bff', '#7aa2ff', '#e6eeff'],
    '#645aff'
  ),
};
