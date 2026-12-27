import {
  ChangeDetectionStrategy, Component, ElementRef, OnDestroy, OnInit, computed, effect, inject, input, output, signal, untracked,
} from '@angular/core';
import * as L from 'leaflet';
import { airportClock, airportTime, airportUtc } from '../../services/airport-time';
import { DraggableDirective } from '../../services/draggable';
import { MapWindowsService } from '../../services/map-windows';
import { ReplayNoiseService } from '../../services/replay-noise.service';
import { ReplayService, SPEEDS, flown } from '../../services/replay.service';
import { HistoryTrack } from '../../../../core/models/history.models';
import { TrackBundleLayer } from '../../services/track-bundle-layer';
import { TrackTip } from '../../services/track-tip';
import { TrackHistoryService } from '../../services/track-history.service';
import { PeriodPickerComponent } from '../period-picker/period-picker.component';
import { HelpComponent } from '../../../../core/help/help.component';
import { TextPipe, tr } from '../../../../core/i18n/i18n';

const HOUR = 3600;
/** Width of the slider, and time between two of its marks. */
export const SPANS = [
  { label: tr('All'), seconds: Infinity, mark: 3 * HOUR }, { label: '6 h', seconds: 6 * HOUR, mark: HOUR }, { label: '1 h', seconds: HOUR, mark: 600 },
];
const BARS = 120;
const PICKER_WIDTH = 290;
/** How long the bar says what it skipped. */
const SAY_SKIP_MS = 6000;

/** Controls of the replay: play, speed, time, and a slider that shows the traffic of the day. */
@Component({
  selector: 'app-replay-bar',
  standalone: true,
  imports: [PeriodPickerComponent, DraggableDirective, HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './replay-bar.component.html',
  styleUrl: './replay-bar.component.scss',
})
export class ReplayBarComponent implements OnInit, OnDestroy {
  readonly map    = input.required<L.Map>();
  /** Day asked by the address of the page. */
  readonly date   = input<string | null>(null);
  readonly signIn = output<void>();
  /** Day, time and speed to keep in the address. */
  readonly moment = output<{ date: string; time: string; speed: number }>();

  readonly windows = inject(MapWindowsService);
  readonly history = inject(TrackHistoryService);
  readonly replay  = inject(ReplayService);
  readonly noise   = inject(ReplayNoiseService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly speeds = SPEEDS;
  readonly spans  = SPANS;
  readonly span   = signal(SPANS[0]);
  readonly pickerOpen = signal(false);
  readonly pickerPlace = signal({ left: 0, below: false });
  readonly fullTracks = this.replay.fullTracks;
  /** While the user types a time, the clock does not write over it. */
  readonly typing     = signal(false);

  readonly clock = computed(() => airportClock(this.replay.shown(), this.history.timezone()));
  /** What was just skipped, said for a few seconds. */
  readonly skippedText = signal('');
  private skippedTimer: ReturnType<typeof setTimeout> | null = null;
  readonly gapNow = computed(() => this.history.gaps().some(g => this.replay.shown() >= g.fromUtc && this.replay.shown() < g.toUtc));

  /** Part of the period under the slider. It turns the page when the time leaves it. */
  readonly view = signal({ from: 0, to: 1 });

  /** Number of aircraft along the slider, 0 to 1. */
  readonly bars = computed(() => {
    const { from, to } = this.view(), step = (to - from) / BARS;
    const counts = Array<number>(BARS).fill(0);
    for (const t of this.replay.flights()) {
      const first = Math.max(0, Math.floor((t.startUtc - from) / step)), last = Math.min(BARS - 1, Math.floor((t.endUtc - from) / step));
      for (let i = first; i <= last; i++) counts[i]++;
    }
    const most = Math.max(1, ...counts);
    return counts.map((n, i) => ({ x: i, height: n / most })).filter(b => b.height > 0);
  });
  readonly gaps = computed(() => {
    const { from, to } = this.view();
    return this.history.gaps().filter(g => g.toUtc > from && g.fromUtc < to)
      .map(g => ({ left: this.percent(Math.max(from, g.fromUtc)), width: this.percent(Math.min(to, g.toUtc)) - this.percent(Math.max(from, g.fromUtc)) }));
  });
  readonly marks = computed(() => {
    const { from, to } = this.view(), step = this.span().mark, marks: { left: number; label: string }[] = [];
    const midnight = airportUtc(this.history.period()?.date ?? '1970-01-01', '00:00', this.history.timezone());
    for (let t = midnight + Math.ceil((from - midnight) / step) * step; t < to; t += step) marks.push({ left: this.percent(t), label: airportTime(t, this.history.timezone()) });
    return marks.filter(m => m.left > 2 && m.left < 98);
  });

  private layer?: TrackBundleLayer;
  private tip?: TrackTip;
  private full: readonly HistoryTrack[] = [];
  private frame = 0;
  private drawn = '';
  private pausedByPage = false;

  constructor() {
    effect(() => { if (this.history.range()) untracked(() => this.replay.begin()); });
    effect(() => { this.span(); this.history.range(); untracked(() => this.turnPage(true)); });
    effect(() => { this.replay.shown(); untracked(() => this.turnPage(false)); });
    effect(() => {
      // Every minute while it plays, and at each change
      const speed = this.replay.speed(), period = this.history.period();
      const time  = airportTime(this.replay.shown(), this.history.timezone());
      if (period && this.history.range()) untracked(() => this.tell(period.date, time, speed));
    });
    effect(() => {
      const skipped = this.replay.skipped(), zone = this.history.timezone();
      untracked(() => {
        if (this.skippedTimer) clearTimeout(this.skippedTimer);
        this.skippedText.set(skipped ? tr('No aircraft from {0} to {1}: skipped', airportClock(skipped.from, zone), airportClock(skipped.to, zone)) : '');
        this.skippedTimer = skipped ? setTimeout(() => this.skippedText.set(''), SAY_SKIP_MS) : null;
      });
    });
    effect(() => {
      const full = this.fullTracks();
      this.replay.shown(); this.replay.count(); this.replay.flights();
      untracked(() => this.drawFull(full));
    });
  }

  private told = '';
  private tell(date: string, time: string, speed: number): void {
    if (this.told === (this.told = `${date} ${time} ${speed}`)) return;
    this.moment.emit({ date, time, speed });
  }

  ngOnInit(): void {
    L.DomEvent.disableClickPropagation(this.host.nativeElement);
    L.DomEvent.disableScrollPropagation(this.host.nativeElement);
    this.layer = new TrackBundleLayer(this.map());
    this.tip   = new TrackTip(this.map().getContainer());
    this.map().on('mousemove', this.onMouseMove).on('mouseout', this.onMouseOut);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.sized.observe(this.host.nativeElement);
    this.history.open(this.date());
  }

  ngOnDestroy(): void {
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.skippedTimer) clearTimeout(this.skippedTimer);
    this.sized.disconnect();
    this.map().off('mousemove', this.onMouseMove).off('mouseout', this.onMouseOut);
    this.onMouseOut();
    this.tip?.remove();
    this.layer?.remove();
    this.fullTracks.set(false);
  }

  /** One to four rows: the windows above it need its height. */
  private readonly sized = new ResizeObserver(() => {
    const bar = this.host.nativeElement;
    if (bar.offsetHeight) bar.closest<HTMLElement>('.map-container')?.style.setProperty('--replay-h', `${bar.offsetHeight}px`);
  });

  /** Nothing is missed while the page is hidden. */
  private readonly onVisibility = () => {
    if (document.hidden) { this.pausedByPage = this.replay.playing(); this.replay.pause(); }
    else if (this.pausedByPage) { this.pausedByPage = false; this.replay.play(); }
  };

  /** Opens the choice of the day where there is room: beside the card on the virtual stations, and below a bar moved up. */
  togglePicker(): void {
    const bar  = this.host.nativeElement.getBoundingClientRect();
    const card = document.querySelector('.disclaimer')?.getBoundingClientRect();
    const left = card?.width && card.left < bar.left + PICKER_WIDTH ? card.right + 8 - bar.left : 0;
    this.pickerPlace.set({ left: left + PICKER_WIDTH <= bar.width ? left : 0, below: bar.top < window.innerHeight / 2 });
    this.pickerOpen.set(!this.pickerOpen());
  }

  toggle(): void { if (this.replay.playing()) this.replay.pause(); else this.replay.play(); }

  jump(seconds: number): void { this.replay.seek(this.replay.now() + seconds); }

  private before = '';
  startTyping(time: string): void { this.before = time; this.typing.set(true); }

  /** "HH:mm" or "HH:mm:ss" at the airport. */
  goTo(time: string): void {
    this.typing.set(false);
    const date = this.history.period()?.date;
    if (!date || time === this.before || !/^\d\d:\d\d(:\d\d)?$/.test(time)) return;
    this.replay.seek(airportUtc(date, time.slice(0, 5), this.history.timezone()) + +(time.slice(6) || 0));
  }

  percent(utc: number): number { const { from, to } = this.view(); return (utc - from) / (to - from) * 100; }

  private turnPage(centre: boolean): void {
    const range = this.history.range();
    if (!range) return;
    const width = Math.min(this.span().seconds, range.to - range.from), now = this.replay.shown(), { from, to } = this.view();
    if (!centre && now >= from && now <= to) return;
    const start = Math.max(range.from, Math.min(range.to - width, now - width * (centre ? 0.5 : 0.1)));
    this.view.set({ from: start, to: start + width });
  }

  /** Whole lines of the flights on the map, drawn again only when one comes or goes. */
  private drawFull(full: boolean): void {
    const now    = this.replay.shown();
    const tracks = full ? this.replay.flights().filter(t => {
      const points = flown(t);
      return t.startUtc + points[0][0] <= now && t.startUtc + points[points.length - 1][0] >= now;
    }) : [];
    if (this.drawn === (this.drawn = [this.history.smooth(), ...tracks.map(t => t.id)].join())) return;
    this.full = tracks;
    this.onMouseOut();
    this.layer?.draw(tracks, 'kind', false);
  }

  /** With "Full tracks": which flight is this line? */
  private readonly onMouseMove = (e: L.LeafletMouseEvent) => {
    if (!this.full.length) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      const ids = this.layer!.at(e.latlng), track = this.full.find(t => t.id === ids[0]) ?? null;
      this.layer!.highlight(track, 'kind');
      if (track) this.tip!.show(track, ids.length - 1, this.history.timezone(), e.containerPoint.x, e.containerPoint.y); else this.tip!.hide();
    });
  };
  private readonly onMouseOut = () => { cancelAnimationFrame(this.frame); this.layer?.highlight(null, 'kind'); this.tip?.hide(); };
}
