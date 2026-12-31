// Left, top, width, height, rear edge in the deck's 700 × 616 drawing space.
export const pocketSizes = [
  [108, 352, 484, 219, 293],
  [108, 327, 484, 234, 279],
  [154, 399, 392, 174, 299],
];

// Transparent margin for the cast shadows. Set the bezel 17 units below
// the optical centre to make room for the arched capitals above it.
export const cloverPlate = { x: -162, y: 17 - 204, width: 324, height: 352 };

export function imprintFit(index: number, w: number, h: number) {
  // Leave more room below Saddle's diagonal lip.
  const size = w * (index === 1 ? 0.17 : 0.2);
  const centre = h * (index === 1 ? 0.645 : 0.6);
  return { size, centre, unit: size / 288 };
}
