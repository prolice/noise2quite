import { ChangeDetectionStrategy, Component, Input, computed, inject, signal } from '@angular/core';
import { figure, locale, tr } from '../../../../core/i18n/i18n';
import { InterpolatedAircraft } from '../../services/aircraft-interpolation.service';
import { TrackHistoryService } from '../../services/track-history.service';
import { levelOf } from '../map/aircraft-label';

const FOOT_M = 0.3048, KNOT_MPS = 0.514444, KNOT_KMH = 1.852, FT_MIN_MPS = 0.00508;
/** As the server corrects an altitude with the pressure (AircraftHeight.cs). */
const STANDARD_HPA = 1013.25, M_PER_HPA = 8.32;

interface Row { name: string; value: string; also?: string; why: string }
const whole = (x: number) => Math.round(x).toLocaleString(locale());
const feet = (ft: number) => `${whole(ft)} ft`;
const metres = (ft: number) => `${whole(ft * FOOT_M)} m`;

/** Every altitude known for an aircraft at one moment, each with what it is measured from. */
export function altitudeRows(a: InterpolatedAircraft, qnh: number | null): Row[] {
  const rows: Row[] = [];
  const add = (name: string, ft: number | null | undefined, why: string, also?: string) => {
    if (ft != null) rows.push({ name, value: feet(ft), also: also ?? metres(ft), why });
  };
  add(tr('Above sea level'), a.baroAltitude === null ? null : a.baroAltitude / FOOT_M, tr('Corrected with the satellite altitude or the weather. The map and the noise use this one.'));
  add(tr('Pressure altitude'), a.pressureFt, tr('As the aircraft sends it, for the standard pressure of 1013.25 hPa: the one of the flight levels.'), a.pressureFt == null ? undefined : levelOf(a.pressureFt));
  if (a.pressureFt != null && qnh) {
    add(tr('Altimeter on QNH'), a.pressureFt + (qnh - STANDARD_HPA) * M_PER_HPA / FOOT_M, tr('What an altimeter set to the pressure of the airport shows.'), `${figure(Math.round(qnh))} hPa`);
  }
  add(tr('Satellite (WGS84)'), a.satelliteFt, tr('Above the ellipsoid of the satellites, which is not the level of the sea.'));
  if (a.verticalRate !== null) {
    const rate = Math.round(a.verticalRate / FT_MIN_MPS);
    rows.push({ name: tr('Vertical speed'), value: `${rate > 0 ? '▲ ' : rate < 0 ? '▼ ' : ''}${whole(Math.abs(rate))} ft/min`, also: `${figure(Math.abs(a.verticalRate), 1)} m/s`, why: tr('Climb or descent, as the aircraft sends it.') });
  }
  return rows;
}

/** Every speed known for an aircraft at one moment. */
export function speedRows(a: InterpolatedAircraft): Row[] {
  const rows: Row[] = [];
  const add = (name: string, kt: number | null | undefined, why: string) => {
    if (kt != null) rows.push({ name, value: `${whole(kt)} kt`, also: `${whole(kt * KNOT_KMH)} km/h`, why });
  };
  add(tr('Ground speed'), a.velocity === null ? null : a.velocity / KNOT_MPS, tr('Over the ground, wind included.'));
  add(tr('True airspeed'), a.air?.trueKt, tr('In the air around the aircraft: the ground speed without the wind.'));
  add(tr('Indicated airspeed'), a.air?.indicatedKt, tr('What the crew reads: the higher the aircraft, the further it is below the true airspeed.'));
  if (a.air?.mach != null) rows.push({ name: 'Mach', value: figure(a.air.mach, 3), why: tr('True airspeed divided by the speed of sound there.') });
  return rows;
}

/** The altitudes and the speeds of an aircraft, in two parts that open. */
@Component({
  selector: 'app-flight-vector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (part of parts(); track part.id) {
      <button type="button" class="fv__head" [attr.aria-expanded]="open()[part.id]" (click)="toggle(part.id)"><b>{{ part.title }}</b><span>{{ part.short }}</span></button>
      @if (open()[part.id]) {
        <dl class="fv__rows">
          @for (r of part.rows; track r.name) {
            <div [title]="r.why"><dt>{{ r.name }}</dt><dd>{{ r.value }}</dd><dd class="fv__also">{{ r.also }}</dd></div>
          }
        </dl>
        @if (part.note) { <p class="fv__note">{{ part.note }}</p> }
      }
    }
  `,
  styles: [`
    :host { display: block; margin-left: 0.6rem; }
    .fv__head {
      display: flex; align-items: center; gap: 0.4rem; width: 100%; padding: 0.35rem 0; border: 0; border-top: 1px solid #eef2f7;
      background: none; color: #334155; font: inherit; font-size: 0.72rem; text-align: left; cursor: pointer;
      &::before { content: '▸'; width: 0.6rem; color: #64748b; transition: transform 0.15s; }
      &[aria-expanded='true']::before { transform: rotate(90deg); }
      b { flex: 1; font-weight: 700; }
      span { color: #64748b; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
      &:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; border-radius: 4px; }
    }
    .fv__rows { margin: 0 0 0.3rem; font-size: 0.7rem; font-variant-numeric: tabular-nums; }
    .fv__rows div { display: grid; grid-template-columns: 1fr auto 4.2rem; gap: 0.5rem; align-items: baseline; padding: 0.1rem 0; }
    dt { color: #5b6b82; font-weight: 500; }
    dd { margin: 0; color: #1d4ed8; font-weight: 600; text-align: right; white-space: nowrap; }
    .fv__also { color: #64748b; font-weight: 500; }
    .fv__note { margin: 0 0 0.4rem; color: #5b6b82; font-size: 0.64rem; line-height: 1.4; }
    @media (prefers-reduced-motion: reduce) { .fv__head::before { transition: none; } }
  `],
})
export class FlightVectorComponent {
  @Input({ required: true, alias: 'aircraft' }) set aircraftInput(a: InterpolatedAircraft) { this.aircraft.set(a); }
  readonly aircraft = signal({ baroAltitude: null, velocity: null, verticalRate: null } as InterpolatedAircraft);
  /** When the aircraft is there (Unix seconds). */
  @Input({ alias: 'utc' }) set utcInput(utc: number | null) { this.utc.set(utc); }
  readonly utc = signal<number | null>(null);
  private readonly history = inject(TrackHistoryService);

  readonly open = signal({ altitudes: true, speeds: true });
  toggle(part: 'altitudes' | 'speeds'): void { this.open.update(o => ({ ...o, [part]: !o[part] })); }

  private readonly qnh = computed(() => { const utc = this.utc(); return utc === null ? null : this.history.reportAt(utc)?.altim ?? null; });
  readonly parts = computed(() => {
    const a = this.aircraft(), altitudes = altitudeRows(a, this.qnh()), speeds = speedRows(a);
    return [
      { id: 'altitudes' as const, title: tr('Altitudes'), rows: altitudes, short: a.pressureFt != null ? levelOf(a.pressureFt) : a.baroAltitude !== null ? altitudes[0].value : '',
        note: a.pressureFt != null ? tr('The same aircraft at the same moment: these altitudes differ because they are not measured from the same level.') : '' },
      { id: 'speeds' as const, title: tr('Speeds'), rows: speeds, short: speeds[0]?.value ?? '',
        note: a.air ? '' : tr('True and indicated airspeed and Mach are not known here: the aircraft did not send them, or this day was saved before they were kept.') },
    ].filter(part => part.rows.length);
  });
}
