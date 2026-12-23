// Leaf atlas (docs/vegetation-realism.md): the sprays a tree's leaf cards show, laid out from photo-scanned
// leaves by tools/models/spray_atlas.py. Two images in the same layout, 4 × 4 cells of 1024:
//   colour  albedo (sRGB) + cut-out alpha
//   surface rg = normal xy (card space, 0.5 = flat), b = thickness (veins and twigs stop the light)
// Rows: pine, oak, birch, hazel; four sprays each. The colour carries on under the cut-out's edge, so the
// images go to the GPU as they are: a canvas would premultiply them and leave a dark fringe on every leaf.

export const ATLAS = { size: 4096, cols: 4, rows: 4, cell: 1024 };

/** @type {{ color: ImageBitmap, surface: ImageBitmap } | null} */
let loaded = null;
/** Fetch and decode both images (once); leafAtlasImages() then has them. */
export async function preloadLeafAtlas() {
  if (loaded) return loaded;
  const [color, surface] = await Promise.all(['leaf-sprays.webp', 'leaf-sprays-surface.webp'].map(async (f) => {
    const r = await fetch(`${import.meta.env.BASE_URL}textures/${f}`);
    if (!r.ok) throw new Error(`leaf atlas: ${f} ${r.status}`);
    return createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  }));
  return (loaded = { color, surface });
}
export function leafAtlasImages() {
  if (!loaded) throw new Error('leaf atlas: preloadLeafAtlas() first');
  return loaded;
}
