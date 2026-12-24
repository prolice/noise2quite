import * as L from 'leaflet';

const CACHE_NAME = 'n2q-tiles-v1';
const SAVED_AT   = 'x-n2q-saved-at';
const FRESH_FOR  = 'x-n2q-fresh-ms';
const DAY_MS     = 86_400_000;

/** OpenStreetMap asks for seven days at least. A server may ask for longer. */
export const MIN_FRESH_MS = 7 * DAY_MS;
/** About 30 kB each: 60 MB. */
export const MAX_TILES = 2000;
/** Counting reads the whole list: once in a while is enough. */
const TRIM_EVERY = 100;

/**
 * Map tiles kept in the browser, across visits. A saved tile is shown without asking the
 * server; past its time it is still shown at once, and renewed behind. Only tiles on screen
 * are ever asked: the tile servers forbid loading others in advance.
 */
export class TileCache {
  private opened: Promise<Cache | null> | null = null;
  private saves = 0;

  constructor(private readonly max = MAX_TILES) {}

  async get(url: string, signal?: AbortSignal): Promise<Blob> {
    const cache = await this.open();
    const saved = await cache?.match(url).catch(() => undefined);
    if (!saved) return this.download(url, cache, signal);

    const age = Date.now() - Number(saved.headers.get(SAVED_AT));
    // Not awaited, nor aborted: a failure leaves the saved tile as it is.
    if (!(age < Number(saved.headers.get(FRESH_FOR)))) void this.download(url, cache).catch(() => undefined);
    return saved.blob();
  }

  private async download(url: string, cache: Cache | null, signal?: AbortSignal): Promise<Blob> {
    const answer = await fetch(url, { signal, credentials: 'omit' });
    const blob   = await answer.blob();
    if (!answer.ok || !blob.type.startsWith('image/')) throw new Error(`Tile ${answer.status}`);
    if (cache) void this.save(cache, url, blob, answer.headers.get('cache-control'));
    return blob;
  }

  private async save(cache: Cache, url: string, blob: Blob, rule: string | null): Promise<void> {
    if (/no-store/i.test(rule ?? '')) return;
    const asked = Number(/max-age=(\d+)/i.exec(rule ?? '')?.[1] ?? 0) * 1000;
    try {
      await cache.put(url, new Response(blob, { headers: {
        'content-type': blob.type, [SAVED_AT]: String(Date.now()), [FRESH_FOR]: String(Math.max(asked, MIN_FRESH_MS)),
      } }));
      if (this.saves++ % TRIM_EVERY === 0) await this.trim(cache);
    } catch {
      // Storage full or refused: the map does without.
    }
  }

  /** The keys come in the order they were saved: the oldest go first. */
  private async trim(cache: Cache): Promise<void> {
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - this.max)).map(k => cache.delete(k)));
  }

  /** Null when the browser has no such storage, or refuses it (private browsing). */
  private open(): Promise<Cache | null> {
    return this.opened ??= typeof caches === 'undefined'
      ? Promise.resolve(null)
      : caches.open(CACHE_NAME).catch(() => null);
  }
}

/** A tile layer that reads its tiles through a {@link TileCache}. */
export class CachedTileLayer extends L.TileLayer {
  private readonly loading = new WeakMap<HTMLElement, AbortController>();

  constructor(url: string, options: L.TileLayerOptions, private readonly tiles: TileCache) {
    super(url, options);
    this.on('tileunload', e => this.loading.get((e as L.TileEvent).tile)?.abort());
  }

  protected override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const url  = this.getTileUrl(coords);
    const tile = document.createElement('img');
    const stop = new AbortController();
    this.loading.set(tile, stop);
    tile.alt = '';

    let shown = '';
    // Listeners, not onload: Leaflet replaces onload when a zoom starts, and the tile would stay blank.
    tile.addEventListener('load', () => { URL.revokeObjectURL(shown); done(undefined, tile); });
    tile.addEventListener('error', () => {
      if (shown) { URL.revokeObjectURL(shown); done(new Error('Tile not loaded'), tile); }
    });

    this.tiles.get(url, stop.signal).then(
      blob => { if (!stop.signal.aborted) tile.src = shown = URL.createObjectURL(blob); },
      ()   => { if (!stop.signal.aborted) done(new Error('Tile not loaded'), tile); });
    return tile;
  }
}
