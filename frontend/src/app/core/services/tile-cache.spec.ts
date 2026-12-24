import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as L from 'leaflet';
import { CachedTileLayer, MIN_FRESH_MS, TileCache } from './tile-cache';

const URL_1 = 'https://tile.example/1.png';

/** Cache Storage, as far as it is used here: in the order of saving. */
class FakeCache {
  readonly kept = new Map<string, Response>();
  async match(url: string) { return this.kept.get(url)?.clone(); }
  async put(url: string, r: Response) { this.kept.delete(url); this.kept.set(url, r); }
  async keys() { return [...this.kept.keys()]; }
  async delete(url: string) { return this.kept.delete(url); }
}

describe('TileCache', () => {
  let store: FakeCache;
  const server = vi.fn();
  const image  = (text: string, rule?: string, status = 200) =>
    new Response(text, { status, headers: { 'content-type': 'image/png', ...(rule ? { 'cache-control': rule } : {}) } });
  const settled = () => vi.advanceTimersByTimeAsync(0).then(() => new Promise<void>(r => setImmediate(r)));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    store = new FakeCache();
    server.mockReset().mockImplementation(async () => image('first', 'max-age=60'));
    vi.stubGlobal('caches', { open: async () => store });
    vi.stubGlobal('fetch', server);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('asks the server once, even on a later visit', async () => {
    expect(await (await new TileCache().get(URL_1)).text()).toBe('first');
    await settled();
    vi.setSystemTime(Date.now() + MIN_FRESH_MS - 1000);
    expect(await (await new TileCache().get(URL_1)).text()).toBe('first');
    expect(server).toHaveBeenCalledOnce();
  });

  it('shows an old tile at once and renews it behind', async () => {
    const tiles = new TileCache();
    await tiles.get(URL_1); await settled();
    vi.setSystemTime(Date.now() + MIN_FRESH_MS + 1000);
    server.mockImplementation(async () => image('second'));
    expect(await (await tiles.get(URL_1)).text()).toBe('first');
    await settled();
    expect(await (await tiles.get(URL_1)).text()).toBe('second');
    expect(server).toHaveBeenCalledTimes(2);
  });

  it('keeps the old tile when the server does not answer', async () => {
    const tiles = new TileCache();
    await tiles.get(URL_1); await settled();
    vi.setSystemTime(Date.now() + MIN_FRESH_MS + 1000);
    server.mockRejectedValue(new TypeError('offline'));
    for (let i = 0; i < 2; i++) { expect(await (await tiles.get(URL_1)).text()).toBe('first'); await settled(); }
  });

  it('follows a server that asks for longer, or for nothing to be kept', async () => {
    server.mockImplementation(async () => image('long', `max-age=${30 * 86_400}`));
    await new TileCache().get(URL_1); await settled();
    vi.setSystemTime(Date.now() + 29 * 86_400_000);
    await new TileCache().get(URL_1); await settled();
    expect(server).toHaveBeenCalledOnce();

    server.mockImplementation(async () => image('secret', 'no-store'));
    await new TileCache().get('https://tile.example/2.png'); await settled();
    expect([...store.kept.keys()]).toEqual([URL_1]);
  });

  it('keeps neither an error nor what is no image', async () => {
    server.mockImplementation(async () => image('gone', undefined, 404));
    await expect(new TileCache().get(URL_1)).rejects.toThrow('404');
    server.mockImplementation(async () => new Response('<p>', { headers: { 'content-type': 'text/html' } }));
    await expect(new TileCache().get(URL_1)).rejects.toThrow();
    await settled();
    expect(store.kept.size).toBe(0);
  });

  it('forgets the oldest tiles past the limit', async () => {
    for (let i = 0; i < 5; i++) store.kept.set(`old${i}`, image('x'));
    await new TileCache(3).get(URL_1); await settled();
    expect([...store.kept.keys()]).toEqual(['old3', 'old4', URL_1]);
  });

  it.each([['missing', undefined], ['refused', { open: async () => { throw new Error('private'); } }]])(
    'still loads the tiles when the storage is %s', async (_, storage) => {
      vi.stubGlobal('caches', storage);
      const tiles = new TileCache();
      for (let i = 0; i < 2; i++) expect(await (await tiles.get(URL_1)).text()).toBe('first');
      expect(server).toHaveBeenCalledTimes(2);
    });
});

describe('CachedTileLayer', () => {
  it('stops the download of a tile that leaves the screen', () => {
    let signal!: AbortSignal;
    const get   = vi.fn((_: string, s: AbortSignal) => { signal = s; return new Promise<Blob>(() => undefined); });
    const layer = new CachedTileLayer('https://tile.example/{z}/{x}/{y}.png', {}, { get } as unknown as TileCache);
    const map   = L.map(document.createElement('div'), { center: [50, 4], zoom: 5 });
    layer.addTo(map);
    const tile = (layer as unknown as { createTile(c: unknown, d: unknown): HTMLElement }).createTile({ x: 1, y: 2, z: 5 }, vi.fn());
    expect(get).toHaveBeenLastCalledWith('https://tile.example/5/1/2.png', signal);
    layer.fire('tileunload', { tile });
    expect(signal.aborted).toBe(true);
    map.remove();
  });
});
