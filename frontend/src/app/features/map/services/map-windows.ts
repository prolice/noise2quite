import { tr } from '../../../core/i18n/i18n';
import { Injectable, computed, signal } from '@angular/core';

/** The floating windows of the map that the user can close and call back from the View menu. */
export type WindowId = 'coordinates' | 'weather' | 'legend' | 'notice' | 'flights' | 'replay' | 'cameras' | 'scene' | 'day';

export interface WindowEntry { id: WindowId; icon: string; label: string }

const ENTRIES: Record<WindowId, Omit<WindowEntry, 'id'>> = {
  replay:      { icon: '⏯', label: tr('Replay controls') },
  flights:     { icon: '🛫', label: tr('List of flights') },
  cameras:     { icon: '🎥', label: tr('Cameras') },
  scene:       { icon: '🏔', label: '3D options' },
  day:         { icon: '🎬', label: tr('Whole day in motion') },
  weather:     { icon: '⛅', label: tr('Weather (METAR)') },
  coordinates: { icon: '📍', label: tr('Coordinates') },
  legend:      { icon: '📊', label: tr('Legend') },
  notice:      { icon: '📡', label: tr('About the virtual stations') },
};

/** Those that exist in this mode, in the order of the menu. */
export function windowsOf(mode: 'live' | 'replay' | 'tracks', in3d: boolean): WindowEntry[] {
  const ids: WindowId[] = [
    ...(mode === 'replay' ? ['replay'] as const : mode === 'tracks' ? ['flights'] as const : []),
    ...(in3d ? ['cameras', 'scene'] as const : []),
    ...(in3d && mode === 'tracks' ? ['day'] as const : []),
    'weather',
    ...(in3d ? [] : ['coordinates'] as const),
    ...(in3d || mode === 'tracks' ? [] : ['legend', 'notice'] as const),
  ];
  return ids.map(id => ({ id, ...ENTRIES[id] }));
}

/** A mode cannot be used without them: closed for now only, they are back at the next visit. */
const NEEDED: readonly WindowId[] = ['replay', 'flights', 'cameras', 'scene', 'day'];
const KEY = 'n2q.closed-windows';

@Injectable({ providedIn: 'root' })
export class MapWindowsService {
  private readonly closed = signal<ReadonlySet<WindowId>>(this.read());
  /** Changes when all of them must go back to their first place. */
  readonly tidied = signal(0);

  readonly anyClosed = computed(() => this.closed().size > 0);
  shown(id: WindowId): boolean { return !this.closed().has(id); }

  show(...ids: WindowId[]): void { this.set(ids, false); }
  close(id: WindowId): void      { this.set([id], true); }
  toggle(id: WindowId): void     { this.set([id], this.shown(id)); }
  tidy(): void { this.tidied.update(n => n + 1); }

  private set(ids: WindowId[], closed: boolean): void {
    const next = new Set(this.closed());
    for (const id of ids) if (closed) next.add(id); else next.delete(id);
    this.closed.set(next);
    try { localStorage.setItem(KEY, JSON.stringify([...next].filter(id => !NEEDED.includes(id)))); } catch { /* private window: not remembered */ }
  }

  /** On a small screen, the legend and the notice would hide the map until somebody asks for them. */
  private read(): Set<WindowId> {
    try {
      const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (Array.isArray(kept)) return new Set(kept.filter((id): id is WindowId => id in ENTRIES && !NEEDED.includes(id)));
    } catch { /* unreadable: as at the first visit */ }
    return new Set(window.innerWidth <= 900 ? ['legend', 'notice'] : []);
  }
}
