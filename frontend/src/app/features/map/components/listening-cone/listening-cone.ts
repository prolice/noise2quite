import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { TextPipe } from '../../../../core/i18n/i18n';

/** What the server uses for a station without its own values (appsettings.json). */
export const DEFAULT_CONE = { halfAngleDeg: 80, lengthKm: 5 };

/** Heights above ground (m) at which the width of a cone is shown. */
export const CONE_HEIGHTS_M = [300, 600, 1500];
/** The one drawn on the map for every station. */
export const MAIN_CONE_HEIGHT_M = 600;

/**
 * How far to the side (m) a station hears an aircraft at this height above it: the width of
 * its cone there, cut at its length. Zero above the cone. A half-angle of 90° is the whole sky.
 */
export function coneReachM(heightM: number, halfAngleDeg: number, lengthKm: number): number {
  const length = lengthKm * 1000;
  if (heightM >= length) return 0;
  const sphere = Math.sqrt(length * length - heightM * heightM);
  return halfAngleDeg >= 90 ? sphere : Math.min(sphere, heightM * Math.tan(halfAngleDeg * Math.PI / 180));
}

/** Side view of the listening cone of a station, with its width at a few heights. */
@Component({
  selector: 'app-listening-cone',
  standalone: true,
  imports: [DecimalPipe, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 200 112" role="img"
         [attr.aria-label]="'Listening cone, {0} degrees each side of the vertical, {1} kilometres long' | t:halfAngleDeg:lengthKm">
      <path class="cone" [attr.d]="path"/>
      <line class="axis" x1="100" y1="100" x2="100" y2="12"/>
      <line class="ground" x1="4" y1="103" x2="196" y2="103"/>
      <circle class="mic" cx="100" cy="100" r="3.5"/>
      <text x="104" y="60">{{ halfAngleDeg }}°</text>
      <text x="100" y="8" text-anchor="middle">{{ lengthKm }} km</text>
    </svg>
    <dl>
      <dt>{{ 'Aircraft at' | t }}</dt><dd>{{ 'heard within' | t }}</dd>
      @for (r of reaches; track r.height) {
        <dt>{{ r.height | number }} m</dt>
        <dd>{{ r.reach > 0 ? ((r.reach / 1000 | number:'1.1-1') + ' km') : ('not heard' | t) }}</dd>
      }
    </dl>
  `,
  styles: `
    :host { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; font-size: 0.75rem; }
    svg { width: 9.5rem; flex-shrink: 0; }
    .cone { fill: #3b82f6; fill-opacity: 0.18; stroke: #2563eb; stroke-width: 1.5; }
    .axis { stroke: #64748b; stroke-dasharray: 3 3; }
    .ground { stroke: #64748b; stroke-width: 1.5; }
    .mic { fill: #2563eb; }
    text { font-size: 9px; font-weight: 600; fill: currentColor; }
    dl { display: grid; grid-template-columns: auto auto; gap: 0.1rem 0.6rem; margin: 0; }
    dt, dd { margin: 0; white-space: nowrap; }
    dt:first-of-type, dd:first-of-type { font-weight: 700; }
  `,
})
export class ListeningConeComponent {
  @Input({ required: true }) halfAngleDeg!: number;
  @Input({ required: true }) lengthKm!: number;

  get path(): string {
    const a = this.halfAngleDeg * Math.PI / 180, r = 86;
    const x = r * Math.sin(a), y = 100 - r * Math.cos(a);
    return `M100 100L${(100 - x).toFixed(1)} ${y.toFixed(1)}A${r} ${r} 0 0 1 ${(100 + x).toFixed(1)} ${y.toFixed(1)}Z`;
  }
  get reaches(): { height: number; reach: number }[] {
    return CONE_HEIGHTS_M.map(height => ({ height, reach: coneReachM(height, this.halfAngleDeg, this.lengthKm) }));
  }
}
