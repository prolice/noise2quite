import type { Map as MapLibre, SkySpecification, StyleSpecification } from 'maplibre-gl';

/**
 * Pictures and shapes of the 3D map: the same addresses for every airport of the world. To use other
 * ones, change them here, and in the content security policy of the site.
 */
export const BASEMAP_3D = {
  /** Very sharp in Belgium, France, Germany, the Netherlands and Switzerland; about 10 m elsewhere. */
  photos: 'https://tiles.versatiles.org/tiles/satellite/{z}/{x}/{y}',
  /** Lights of the cities seen from space. */
  lights: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png',
  /** Heights written in the colours of the picture ("terrarium"). */
  relief: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
  /** Buildings, roads and runways of OpenStreetMap. */
  shapes: 'https://tiles.openfreemap.org/planet',
};

const CREDITS = {
  photos: '<a href="https://versatiles.org/sources/" target="_blank" rel="noopener">Photos: VersaTiles sources</a>',
  lights: 'Night lights: NASA GIBS',
  relief: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Relief: Mapterhorn</a>',
};
export const TRAFFIC_CREDIT = 'Traffic: <a href="https://opensky-network.org" target="_blank" rel="noopener">OpenSky Network</a>, <a href="https://adsb.lol" target="_blank" rel="noopener">adsb.lol</a> (ODbL)';

/** Address of the pictures of the night once {@link cityLights} has cleaned them. */
export const CITY = 'city';
const STREETS = ['minor', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];

export function mapStyle(): StyleSpecification {
  const byZoom = (...stops: number[]) => ['interpolate', ['linear'], ['zoom'], ...stops] as unknown as number;
  const wide   = (...stops: number[]) => ['interpolate', ['exponential', 1.6], ['zoom'], ...stops] as unknown as number;
  const field  = (kind: string) => ['all', ['==', ['get', 'class'], kind], ['==', ['geometry-type'], 'LineString']] as never;
  const roads  = (kinds: string[]) => ['match', ['get', 'class'], kinds, true, false] as never;
  return {
    version: 8, transition: { duration: 0, delay: 0 }, projection: { type: 'mercator' },
    sources: {
      relief: { type: 'raster-dem', tiles: [BASEMAP_3D.relief], encoding: 'terrarium', tileSize: 512, maxzoom: 14, attribution: CREDITS.relief },
      photos: { type: 'raster', tiles: [BASEMAP_3D.photos], tileSize: 512, maxzoom: 17, attribution: CREDITS.photos },
      lights: { type: 'raster', tiles: [BASEMAP_3D.lights.replace('https', CITY)], tileSize: 256, maxzoom: 8, attribution: CREDITS.lights },
      shapes: { type: 'vector', url: BASEMAP_3D.shapes },   // names its authors itself
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': '#5b6a50' } },
      { id: 'photos', type: 'raster', source: 'photos' },
      { id: 'lights', type: 'raster', source: 'lights', paint: { 'raster-opacity': 0 } },
      { id: 'halo', type: 'line', source: 'shapes', 'source-layer': 'transportation', minzoom: 11, filter: roads(STREETS),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ff9d45', 'line-width': wide(11, 3, 14, 10, 17, 42), 'line-blur': wide(11, 3, 14, 10, 17, 40), 'line-opacity': 0 } },
      { id: 'lamps', type: 'line', source: 'shapes', 'source-layer': 'transportation', minzoom: 11, filter: roads([...STREETS.slice(0, 4), 'service']),
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#ffe0ae', 'line-width': byZoom(11, 1.1, 14, 2.4, 17, 6), 'line-blur': byZoom(11, .2, 17, 2), 'line-dasharray': [.1, 5], 'line-opacity': 0 } },
      { id: 'taxiways', type: 'line', source: 'shapes', 'source-layer': 'aeroway', minzoom: 10, filter: field('taxiway'), layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#4d8dff', 'line-width': byZoom(11, 1.2, 14, 2.6, 17, 6), 'line-blur': .6, 'line-dasharray': [.1, 3.5], 'line-opacity': 0 } },
      { id: 'runways', type: 'line', source: 'shapes', 'source-layer': 'aeroway', minzoom: 10, filter: field('runway'), layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#fff2cf', 'line-width': byZoom(11, 1.6, 14, 3.2, 17, 7), 'line-gap-width': ['interpolate', ['exponential', 2], ['zoom'], 10, .5, 20, 500] as never,
                 'line-blur': .5, 'line-dasharray': [.1, 2.6], 'line-opacity': 0 } },
      { id: 'buildings', type: 'fill-extrusion', source: 'shapes', 'source-layer': 'building', minzoom: 13,
        paint: { 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
                 'fill-extrusion-color': '#d9d2c6', 'fill-extrusion-opacity': .95 } },
    ],
    terrain: { source: 'relief', exaggeration: 1 },
  };
}

export type Light = 'day' | 'dusk' | 'night';

/** Everything that depends on the light, on the map and in the scene. */
export interface Look {
  sky: SkySpecification;
  photos: { brightness: number; saturation: number; hue: number; contrast: number };
  land: string; buildings: string;
  /** Opacity of the lamps, of their glow on the ground, of the cities from space, and of the runways. */
  lamps: number; halo: number; cities: number; field: number;
  stars: number;
  /** How much the lights of the scene shine. */
  glow: number;
  sun: [number, string]; ambient: number;
  clouds: string;
}

const sky = (top: string, horizon: string, fog: string, ground: number, blend: number, high: number): SkySpecification => ({
  'sky-color': top, 'horizon-color': horizon, 'fog-color': fog, 'fog-ground-blend': ground, 'horizon-fog-blend': blend, 'sky-horizon-blend': high,
});
export const LOOKS: Record<Light, Look> = {
  day:   { sky: sky('#3f86d8', '#cfe4f7', '#cfdeea', .75, .6, .8), photos: { brightness: 1, saturation: .05, hue: 0, contrast: 0 }, land: '#5b6a50', buildings: '#e2dbd0',
           lamps: 0, halo: 0, cities: 0, field: .35, stars: 0, glow: .55, sun: [2.6, '#fff4e0'], ambient: 1.7, clouds: '#ffffff' },
  dusk:  { sky: sky('#1c2f66', '#ff9e6b', '#a8707a', .62, .7, .95), photos: { brightness: .5, saturation: -.15, hue: -12, contrast: .08 }, land: '#3a3440', buildings: '#7d7a86',
           lamps: .55, halo: .16, cities: .07, field: 1, stars: .25, glow: .85, sun: [1.9, '#ffb27a'], ambient: 1.9, clouds: '#c79a98' },
  night: { sky: sky('#050b1f', '#1d2c55', '#131d3a', .6, .7, .9), photos: { brightness: .2, saturation: -.55, hue: 18, contrast: .12 }, land: '#0e1526', buildings: '#252e4d',
           lamps: .9, halo: .42, cities: .24, field: 1, stars: 1, glow: 1, sun: [1.3, '#9db8ff'], ambient: 1.5, clouds: '#26335a' },
};

export function lightMap(map: MapLibre, look: Look): void {
  const paint = (layer: string, name: string, value: unknown) => map.setPaintProperty(layer, name as never, value as never);
  map.setSky(look.sky);
  paint('land', 'background-color', look.land);
  paint('photos', 'raster-brightness-max', look.photos.brightness);
  paint('photos', 'raster-saturation', look.photos.saturation);
  paint('photos', 'raster-hue-rotate', look.photos.hue);
  paint('photos', 'raster-contrast', look.photos.contrast);
  paint('lights', 'raster-opacity', look.cities);
  paint('halo', 'line-opacity', look.halo);
  paint('lamps', 'line-opacity', look.lamps);
  paint('taxiways', 'line-opacity', look.field);
  paint('runways', 'line-opacity', look.field);
  paint('buildings', 'fill-extrusion-color', look.buildings);
  // The relief keeps pictures of the ground as it was: they must be drawn again.
  map.setTerrain(null);
  map.setTerrain({ source: 'relief', exaggeration: 1 });
}

/** Of the picture of the Earth at night, keeps the lights only: what is dark lets the photo through. */
export async function cityLights(request: { url: string }, abort: AbortController): Promise<{ data: ImageBitmap }> {
  const answer = await fetch(request.url.replace(CITY, 'https'), { signal: abort.signal, credentials: 'omit' });
  if (!answer.ok) throw new Error(`Night lights ${answer.status}`);
  const picture = await createImageBitmap(await answer.blob());
  const canvas = new OffscreenCanvas(picture.width, picture.height), pen = canvas.getContext('2d')!;
  pen.drawImage(picture, 0, 0);
  const pixels = pen.getImageData(0, 0, canvas.width, canvas.height);
  keepLights(pixels.data);
  pen.putImageData(pixels, 0, 0);
  return { data: await createImageBitmap(canvas) };
}

export function keepLights(p: Uint8ClampedArray): void {
  for (let i = 0; i < p.length; i += 4) {
    const v = Math.max(0, (p[i] - 38) / 217);
    p[i] = 255; p[i + 1] = 168 + 60 * v; p[i + 2] = 88 + 90 * v; p[i + 3] = 255 * Math.min(1, v * 1.1);
  }
}
