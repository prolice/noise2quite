import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FeatureSettings, PlaceTrial, PlaceTrialAircraft } from '../../../core/models/setting.models';
import { Station } from '../../../core/models/station.models';
import { AirportService } from '../../../core/services/airport.service';
import { ApiService } from '../../../core/services/api.service';
import { airportClock, airportUtc, dayLabel } from '../../map/services/airport-time';
import { AdminPageComponent } from '../shared/admin-page.component';
import { SettingKnobsComponent } from '../shared/setting-knobs.component';
import { SettingLab } from '../shared/setting-lab';
import { PLACE_KNOBS, TOP_M, VIEW, heightY, nearArc, overheadZone, ranks, sideX } from './place-lab-figures';
import { TextPipe, tr, figure } from '../../../core/i18n/i18n';

const ROW = 34;
/** More would not be read. */
const LISTED = 12;

/** Settings of "Which aircraft was that?": tried at a public station on a real day, never at the address of somebody. */
@Component({
  selector: 'app-admin-which-aircraft',
  standalone: true,
  imports: [AdminPageComponent, SettingKnobsComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-which-aircraft.component.html',
  styleUrls: ['../shared/setting-lab.scss', './admin-which-aircraft.component.scss'],
})
export class AdminWhichAircraftComponent extends SettingLab<PlaceTrial> {
  protected readonly path = 'which-aircraft';
  private readonly airport = inject(AirportService);
  readonly texts    = PLACE_KNOBS;
  readonly view     = VIEW;
  readonly sideX    = sideX;
  readonly heightY  = heightY;
  readonly zone     = overheadZone;
  readonly near     = nearArc;
  readonly dayLabel = dayLabel;
  readonly row      = ROW;
  readonly kms      = Array.from({ length: VIEW.km + 1 }, (_, i) => i);
  readonly heights  = [1, 2, 3];

  readonly stations = signal<Station[]>([]);
  readonly dates    = signal<string[]>([]);
  readonly station  = signal('');
  readonly date     = signal('');
  readonly time     = signal('06:45');
  readonly picked   = signal('overheadDeg');

  readonly dots  = computed(() => (this.result()?.day ?? []).filter(f => f.side_m <= VIEW.km * 1000 && f.height_m >= 0 && f.height_m <= TOP_M)
    .map(f => ({ x: sideX(f.side_m), y: heightY(f.height_m), kind: f.after && f.before ? 'both' : f.after ? 'new' : f.before ? 'lost' : 'out', f })));
  readonly list  = computed(() => { const r = this.result(); return r ? ranks(r.before.aircraft.slice(0, LISTED), r.after.aircraft.slice(0, LISTED)) : []; });
  readonly tall  = computed(() => Math.max(1, ...this.list().map(r => Math.max(r.from, r.to) + 1)) * ROW + 30);
  readonly first = computed(() => { const r = this.result(); return !!r && r.before.aircraft[0]?.id !== r.after.aircraft[0]?.id; });

  constructor() {
    super();
    document.title = tr('Which aircraft: settings – Noise2Quite');
    this.admin.getStations().pipe(takeUntilDestroyed()).subscribe({ next: s => { this.stations.set(s.filter(x => x.enabled)); this.station.set(this.stations()[0]?.id ?? ''); this.ask(); }, error: () => this.note.set({ bad: true, text: tr('The stations could not be read.') }) });
    inject(ApiService).getHistoryDays().pipe(takeUntilDestroyed()).subscribe({
      next: h => { this.dates.set(h.days.filter(d => d.recorded > 0).map(d => d.date).sort().reverse()); this.date.set(this.dates()[0] ?? ''); this.ask(); },
      error: () => this.note.set({ bad: true, text: tr('The past days could not be read.') }),
    });
    this.load();
  }

  protected question(draft: FeatureSettings): object | null {
    return this.station() && this.date() && this.time() ? { settings: draft, station: this.station(), at: airportUtc(this.date(), this.time(), this.airport.active().timezone) } : null;
  }

  readonly clock = (utc: number) => airportClock(utc, this.result()?.timezone ?? this.airport.active().timezone);
  readonly why   = (a: PlaceTrialAircraft) => a.lmax_dB === null ? tr('not heard, {0} km', figure(a.distance_m / 1000, 1)) : `${figure(a.lmax_dB, 1)} dB(A) → ${figure(a.weight!, 1)}`;
}
