import { tr } from '../../../core/i18n/i18n';
import { HistoryTrack } from '../../../core/models/history.models';
import { airportTime } from './airport-time';
import { PASSAGES } from './track-history.service';

/** The little label that names the flight under the mouse, on the flat map and in 3D. It lets every click through. */
export class TrackTip {
  private readonly box = document.createElement('div');
  private said = '';

  constructor(private readonly host: HTMLElement) {
    this.box.className = 'track-tip';
    this.box.hidden = true;
    host.append(this.box);
  }

  /** @param others Flights at the same place, this one left out. */
  show(track: HistoryTrack, others: number, timezone: string, x: number, y: number): void {
    const said = `${track.id} ${others}`;
    if (said !== this.said || this.box.hidden) { this.said = said; this.write(track, others, timezone); }
    this.box.hidden = false;
    // On the other side of the mouse when there is no room.
    const { offsetWidth: w, offsetHeight: h } = this.box, { clientWidth, clientHeight } = this.host;
    const left = x + 16 + w > clientWidth ? x - 16 - w : x + 16, top = y + 18 + h > clientHeight ? y - 14 - h : y + 18;
    this.box.style.transform = `translate(${Math.round(Math.max(4, left))}px, ${Math.round(Math.max(4, top))}px)`;
  }

  hide(): void { this.box.hidden = true; }
  remove(): void { this.box.remove(); }

  private write(t: HistoryTrack, others: number, timezone: string): void {
    const passage = PASSAGES[t.kind], put = (tag: string, text: string) => { const e = document.createElement(tag); e.textContent = text; return e; };
    const name = put('b', t.callsign?.trim() || t.registration || t.icao24.toUpperCase()), kind = put('i', passage.sign);
    kind.style.background = passage.colour;
    const about = [passage.label, t.aircraftType, t.callsign?.trim() ? t.registration : null].filter(Boolean).join(' · ');
    this.box.replaceChildren(kind, name, put('time', `${airportTime(t.startUtc, timezone)}–${airportTime(t.endUtc, timezone)}`), put('span', about));
    if (others) this.box.append(put('small', tr(others > 1 ? '+ {0} others here' : '+ {0} other here', others)));
  }
}
