import {
  Component, Input, OnInit, inject, signal, computed, ChangeDetectionStrategy, WritableSignal,
  Output, EventEmitter
} from '@angular/core';
import { CommonModule, DecimalPipe, DatePipe } from '@angular/common';
import { PlanespottersService } from '../../../../core/services/planespotters.service';
import { AircraftNoiseService } from '../../services/aircraft-noise.service';
import { InterpolatedAircraft } from '../../services/aircraft-interpolation.service';
import { HistoryTrack, lowestFt } from '../../../../core/models/history.models';
import { airportClock, airportTime, fullTime, offsetLabel } from '../../services/airport-time';
import { PASSAGES } from '../../services/track-history.service';
import { NoiseDataResponse } from '../../../../core/models/noise.models';
import { AircraftTypeResponse } from '../../../../core/models/aircraft.models';
import { TrafficKind } from '../../../../core/models/traffic.models';
import { TRAFFIC_KINDS, isAircraft } from '../map/traffic-icon';
import { countryFlag, getFlagImageUrl } from '../../../../core/utils/country-flag';
import { environment } from '../../../../../environments/environment';
import { NoiseFootprintLayerService } from '../../services/noise-footprint-layer.service';
import { FlightNoiseComponent } from './flight-noise.component';
import { DetectedRouteComponent } from './detected-route.component';
import { HelpComponent } from '../../../../core/help/help.component';
import { TextPipe, tr } from '../../../../core/i18n/i18n';

// ── DMS helper ─────────────────────────────────────────────────────────────────
function toDMS(deg: number, posDir: string, negDir: string): string {
  const dir = deg >= 0 ? posDir : negDir;
  const abs = Math.abs(deg);
  const d   = Math.floor(abs);
  const mf  = (abs - d) * 60;
  const m   = Math.floor(mf);
  const s   = ((mf - m) * 60).toFixed(2);
  return `${d}° ${m}' ${s}" ${dir}`;
}

@Component({
  selector: 'app-aircraft-popup',
  standalone: true,
  imports: [CommonModule, DecimalPipe, DatePipe, FlightNoiseComponent, DetectedRouteComponent, HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="acp" [class.acp--replay]="_pastStart() !== null" [class.acp--compact]="compact()">

      <!-- ══ COMPACT VIEW ══════════════════════════════════════════════════ -->
      @if (compact()) {
        <div class="acp__compact">
          <span class="acp__compact-icon" [title]="kindLabel()">{{ kindSign() }}</span>
          <div class="acp__compact-info">
            <span class="acp__compact-callsign">{{ _aircraft().callsign?.trim() || _aircraft().icao24.toUpperCase() }}</span>
            @if (_aircraft().baroAltitude != null) {
              <span class="acp__compact-alt">{{ _aircraft().baroAltitude! * 3.28084 | number:'1.0-0' }}&thinsp;ft</span>
            }
            @if (_aircraft().velocity != null) {
              <span class="acp__compact-spd">{{ (_aircraft().velocity! * 1.94384) | number:'1.0-0' }}&thinsp;kt</span>
            }
            @if (passageInfo(); as p) {
              <span class="acp__compact-alt">{{ p.label }} · {{ p.times }}</span>
            } @else {
            <span class="acp__compact-hdg">{{ away() ? ('no longer on the map' | t) : (_aircraft().heading | number:'1.0-0') + '°' }}</span>
            }
          </div>
          @if (pinnable) {
            <button class="acp__compact-expand" (click)="pinRequested.emit()" [attr.aria-pressed]="pinned()"
                    [title]="(pinned() ? 'Unpin' : 'Pin: keep this window here') | t" [attr.aria-label]="(pinned() ? 'Unpin' : 'Pin this window') | t">📌</button>
          }
          <button class="acp__compact-expand" (click)="compact.set(false)" [title]="'Expand popup' | t">⤢</button>
          <button class="acp__compact-close"  (click)="closeRequested.emit()" [title]="'Close popup' | t">✕</button>
        </div>
      }

      <!-- ══ FULL VIEW ═════════════════════════════════════════════════════ -->
      @if (!compact()) {

      <!-- ── Header ──────────────────────────────────────────────────────── -->
      <div class="acp__header">
        <div class="acp__header-left">
          <span class="acp__plane-icon" [title]="kindLabel()">{{ kindSign() }}</span>
          <div class="acp__titles">
            <span class="acp__callsign">{{ _aircraft().callsign?.trim() || '—' }}</span>
            <span class="acp__icao">
              <a [href]="'https://www.planespotters.net/search?q=' + _aircraft().icao24.toUpperCase()"
                 target="_blank" rel="noopener" class="acp__icao-link">
                {{ _aircraft().icao24.toUpperCase() }}
              </a>
            </span>
          </div>
        </div>
        <div class="acp__header-buttons">
          <app-help topic="aircraft"/>
          @if (pinnable) {
            <button class="acp__header-btn" (click)="pinRequested.emit()" [attr.aria-pressed]="pinned()"
                    [title]="(pinned() ? 'Unpin' : 'Pin: keep this window here') | t" [attr.aria-label]="(pinned() ? 'Unpin' : 'Pin this window') | t">📌</button>
          }
          <!-- Collapse to compact mode -->
          <button class="acp__header-btn" (click)="compact.set(true)" [title]="'Collapse popup' | t" [attr.aria-label]="'Collapse popup' | t">⤡</button>
          <button class="acp__header-btn" (click)="closeRequested.emit()" [title]="'Close popup' | t" [attr.aria-label]="'Close popup' | t">✕</button>
        </div>
        <div class="acp__badges">
        @if (!isAircraft()) {
          <span class="acp__type-badge">{{ kindLabel() }}</span>
        } @else if (photo()?.aircraftType) {
          <span class="acp__type-badge">{{ photo()!.aircraftType }}</span>
        } @else if (kindLabel() !== 'Aircraft') {
          <span class="acp__type-badge">{{ kindLabel() }}</span>
        }
        @if (passageInfo(); as p) {
          <span class="acp__status">{{ p.label }} · {{ (p.rebuilt ? 'estimated track' : 'full track') | t }}</span>
        } @else {
        <span class="acp__status" [class.acp__status--ground]="away() || _aircraft().onGround">
          {{ (away() ? 'No longer on the map' : _aircraft().onGround ? '🅿 Ground' : '▲ Airborne') | t }}
        </span>
        }
        </div>
      </div>

      <!-- ── Tab bar ─────────────────────────────────────────────────────── -->
      <div class="acp__tabs" role="tablist">
        <button class="acp__tab" role="tab"
                [class.acp__tab--active]="activeTab() === 'info'"
                (click)="activeTab.set('info')"
                [title]="'Aircraft information' | t">
          {{ '{0} Info' | t:kindSign() }}
        </button>
        @if (isAircraft()) {
        <button class="acp__tab" role="tab"
                [class.acp__tab--active]="activeTab() === 'aircraft'"
                (click)="activeTab.set('aircraft')"
                [title]="'Aircraft record and flight route' | t">
          🛩 {{ 'Aircraft' | t }}
        </button>
        }
        @if (!passageInfo() || positionTime()) {
        <button class="acp__tab" role="tab"
                [class.acp__tab--active]="activeTab() === 'position'"
                (click)="activeTab.set('position')"
                [title]="'Position (WGS84)' | t">
          📍 {{ 'Position' | t }}
        </button>
        }
        @if (isAircraft()) {
        <button class="acp__tab" role="tab"
                [class.acp__tab--active]="activeTab() === 'noise'"
                (click)="onNoiseTabClick()"
                [title]="'Noise certification data' | t">
          🔊 {{ 'Noise' | t }}
        </button>
        }
      </div>

      <div class="acp__scroll">
      <!-- ══ TAB 1: Info ═══════════════════════════════════════════════════ -->
      @if (activeTab() === 'info') {

        @if (isAircraft()) {
        <div class="acp__photo-zone">
          @if (photoLoading()) {
            <div class="acp__skeleton"><div class="acp__skeleton-shine"></div></div>
          } @else if (photo()) {
            <a [href]="photo()!.link" target="_blank" rel="noopener" class="acp__photo-anchor">
              <img [src]="photo()!.src" [alt]="photo()!.alt"
                   class="acp__photo-img" (error)="onImgError()" loading="lazy"/>
              <div class="acp__photo-overlay">
                @if (photo()?.airline) {
                  <span class="acp__photo-airline">{{ photo()!.airline }}</span>
                }
                <span class="acp__photo-credit">📷 {{ photo()!.photographer }}</span>
              </div>
            </a>
          } @else {
            <div class="acp__no-photo">
              <span class="acp__no-photo-icon">🖼</span>
              <span>{{ 'No photo available' | t }}</span>
            </div>
          }
        </div>
        }

        <div class="acp__body">
          @if (photo()?.aircraftReg) {
            <div class="acp__row">
              <span class="acp__row-icon">🪪</span>
              <span class="acp__row-label">{{ 'Registration' | t }}</span>
              <span class="acp__row-value acp__row-value--strong">{{ photo()!.aircraftReg }}</span>
            </div>
          }
          @if (_aircraft().originCountry) {
            <div class="acp__row">
              <span class="acp__row-icon">🌍</span>
              <span class="acp__row-label">{{ 'Origin' | t }}</span>
              <span class="acp__row-value acp__row-value--country">
                @if (flagImgUrl(_aircraft().originCountry); as imgUrl) {
                  <img [src]="imgUrl" [alt]="_aircraft().originCountry"
                       class="acp__flag-img"
                       (error)="onFlagImgError($event, _aircraft().originCountry!)"/>
                } @else {
                  <span class="acp__flag-emoji">{{ flagEmoji(_aircraft().originCountry) }}</span>
                }
                {{ _aircraft().originCountry }}
              </span>
            </div>
          }
          @if (closestPoint(); as c) {
            <div class="acp__row acp__row--point" [title]="'Where the flight was the closest to the place clicked. The altitude and the speed below are those of that moment; the Position tab gives the coordinates.' | t">
              <span class="acp__row-icon">📍</span>
              <span class="acp__row-label">{{ 'Closest point' | t }}</span>
              <span class="acp__row-value">{{ c.local }} <em class="acp__row-sub">({{ c.utc }} UTC)</em></span>
            </div>
          }
          @if (_aircraft().baroAltitude != null) {
            <div class="acp__row">
              <span class="acp__row-icon">📡</span>
              <span class="acp__row-label">{{ 'Altitude' | t }}</span>
              <span class="acp__row-value">
                {{ _aircraft().baroAltitude | number:'1.0-0' }}&nbsp;m
                <em class="acp__row-sub">({{ (_aircraft().baroAltitude! * 3.28084) | number:'1.0-0' }} ft)</em>
              </span>
            </div>
          }
          @if (_aircraft().velocity != null) {
            <div class="acp__row">
              <span class="acp__row-icon">💨</span>
              <span class="acp__row-label">{{ 'Speed' | t }}</span>
              <span class="acp__row-value">
                {{ (_aircraft().velocity! * 1.94384) | number:'1.0-0' }}&nbsp;kt
                <em class="acp__row-sub">({{ (_aircraft().velocity! * 3.6) | number:'1.0-0' }} km/h)</em>
              </span>
            </div>
          }
          @if (passageInfo(); as p) {
          <div class="acp__row">
            <span class="acp__row-icon">🕑</span>
            <span class="acp__row-label">{{ 'In the area' | t }}</span>
            <span class="acp__row-value">{{ p.times }}</span>
          </div>
          @if (p.lowestFt !== null) {
          <div class="acp__row">
            <span class="acp__row-icon">📡</span>
            <span class="acp__row-label">{{ 'Lowest' | t }}</span>
            <span class="acp__row-value">
              {{ p.lowestFt * 0.3048 | number:'1.0-0' }}&nbsp;m
              <em class="acp__row-sub">({{ p.lowestFt | number:'1.0-0' }} ft)</em>
            </span>
          </div>
          }
          <button type="button" class="acp__replay" (click)="replayRequested.emit()">▶ {{ 'Replay this flight' | t }}</button>
          } @else {
          <div class="acp__row">
            <span class="acp__row-icon">🧭</span>
            <span class="acp__row-label">{{ 'Heading' | t }}</span>
            <span class="acp__row-value">{{ _aircraft().heading | number:'1.0-0' }}°</span>
          </div>

          <!-- Track quality badge -->
          <div class="acp__row">
            <span class="acp__row-icon">📡</span>
            <span class="acp__row-label">{{ 'Track' | t }}</span>
            <span class="acp__row-value">
              <span class="acp__track-badge"
                    [class.acp__track-badge--smooth]="_aircraft().trackTier === 'smoothInterpolated'"
                    [class.acp__track-badge--interp]="_aircraft().trackTier === 'interpolated'"
                    [class.acp__track-badge--dr]="_aircraft().trackTier === 'deadReckoned'"
                    [title]="trackTierLabel()">
                {{ trackTierIcon() }} {{ trackTierLabel() }}
              </span>
              @if (_aircraft().trackQuality) {
                <span class="acp__track-quality"
                      [class.acp__track-quality--good]="_aircraft().trackQuality === 'Good'"
                      [class.acp__track-quality--improving]="_aircraft().trackQuality === 'Improving'"
                      [class.acp__track-quality--poor]="_aircraft().trackQuality === 'Poor'">
                  {{ _aircraft().trackQuality }}
                </span>
              }
            </span>
          </div>
          }
        </div>

        <!-- ── Registry card ─────────────────────────────────────────────── -->
        @if (enrichData()?.metadata; as meta) {
          <!-- Compact teaser row — full detail in Aircraft tab -->
          <div class="acp__meta-teaser" (click)="activeTab.set('aircraft')" role="button" tabindex="0"
               (keydown.enter)="activeTab.set('aircraft')">
            @if (meta.registration) {
              <span class="acp__meta-teaser-reg">{{ meta.registration }}</span>
            }
            @if (meta.typecode) {
              <span class="acp__meta-pill acp__meta-pill--icao">{{ meta.typecode }}</span>
            }
            @if (meta.model) {
              <span class="acp__meta-teaser-model">{{ meta.model }}</span>
            }
            @if (meta.operatorName) {
              <span class="acp__meta-teaser-op">· {{ meta.operatorName }}</span>
            }
            <span class="acp__meta-teaser-caret">›</span>
          </div>
        } @else if (noiseLoading()) {
          <div style="margin: 0 0.85rem 0.4rem;">
            <div class="acp__skeleton" style="height:22px;border-radius:5px;">
              <div class="acp__skeleton-shine"></div>
            </div>
          </div>
        }

        <!-- ── Flight route teaser ────────────────────────────────────────── -->
        @if (enrichData()?.flightRoute; as route) {
          <div class="acp__route-teaser" (click)="activeTab.set('aircraft')" role="button" tabindex="0"
               (keydown.enter)="activeTab.set('aircraft')">
            <span class="acp__route-teaser-icao">{{ route.originAirport?.iata ?? route.originAirport?.icao ?? '?' }}</span>
            <span class="acp__route-teaser-arrow">→</span>
            <span class="acp__route-teaser-icao">{{ route.destinationAirport?.iata ?? route.destinationAirport?.icao ?? '?' }}</span>
            @if (route.callsign) {
              <span class="acp__route-teaser-cs">{{ route.callsign }}</span>
            }
            <span class="acp__meta-teaser-caret">›</span>
          </div>
        }

        @if (isAircraft()) { <app-detected-route [icao24]="_aircraft().icao24" [start]="flightStart()" /> }

        @if (photo()) {
          <div class="acp__footer">
            <a [href]="photo()!.link" target="_blank" rel="noopener" class="acp__footer-link">
              {{ 'View full photo on Planespotters →' | t }}
            </a>
          </div>
        }
      }

      <!-- ══ TAB 2: Aircraft record + Flight route ═══════════════════════ -->
      @if (activeTab() === 'aircraft') {
        <div class="acp__aircraft-body">

          <!-- ── Aircraft registry ────────────────────────────────────────── -->
          @if (noiseLoading() && !enrichData()) {
            <div class="acp__aircraft-section">
              <div class="acp__skeleton" style="height:120px;border-radius:7px;">
                <div class="acp__skeleton-shine"></div>
              </div>
            </div>
          } @else if (enrichData()?.metadata; as meta) {
            <div class="acp__aircraft-section">
              <div class="acp__aircraft-section-header">🛩 {{ 'Aircraft record' | t }}</div>
              <div class="acp__meta-grid">

                @if (meta.registration) {
                  <span class="acp__meta-key">{{ 'Registration' | t }}</span>
                  <span class="acp__meta-val acp__meta-val--strong">{{ meta.registration }}</span>
                }
                @if (meta.typecode) {
                  <span class="acp__meta-key">{{ 'Type code' | t }}</span>
                  <span class="acp__meta-val acp__meta-val--mono">{{ meta.typecode }}</span>
                }
                @if (meta.model) {
                  <span class="acp__meta-key">{{ 'Model' | t }}</span>
                  <span class="acp__meta-val">{{ meta.model }}</span>
                }
                @if (meta.manufacturerName ?? meta.manufacturerCode; as maker) {
                  <span class="acp__meta-key">{{ 'Manufacturer' | t }}</span>
                  <span class="acp__meta-val">{{ maker }}</span>
                }
                @if (meta.operatorName) {
                  <span class="acp__meta-key">{{ 'Operator' | t }}</span>
                  <span class="acp__meta-val">{{ meta.operatorName }}</span>
                }
                @if (meta.operatorIcao) {
                  <span class="acp__meta-key">{{ 'Airline code' | t }}</span>
                  <span class="acp__meta-val">
                    <span class="acp__meta-pill acp__meta-pill--icao">{{ meta.operatorIcao }}</span>
                  </span>
                }
                @if (meta.aircraftClass) {
                  <span class="acp__meta-key">{{ 'Aircraft class' | t }}</span>
                  <span class="acp__meta-val acp__meta-val--mono">
                    {{ meta.aircraftClass }}
                    <em class="acp__meta-class-label">{{ icaoClassLabel(meta.aircraftClass) }}</em>
                  </span>
                }
                @if (noiseData(); as nd) {
                  <span class="acp__meta-key" [title]="'Maximum takeoff weight' | t">MTOW</span>
                  <span class="acp__meta-val" [title]="'Highest maximum takeoff weight among the noise certificates of this type ({0}). This aircraft may be certified for less.' | t:nd.matchedType">
                    {{ nd.maxMtowTonnes | number:(nd.maxMtowTonnes < 10 ? '1.1-1' : '1.0-0') }} t
                    <em class="acp__meta-class-label">{{ 'maximum of the type' | t }}</em>
                  </span>
                }
                @if (meta.country) {
                  <span class="acp__meta-key">{{ 'Country' | t }}</span>
                  <span class="acp__meta-val">{{ meta.country }}</span>
                }

              </div>
            </div>
          } @else {
            <div class="acp__aircraft-empty">
              <span>🛩</span>
              <span>{{ 'This aircraft is not in the registry.' | t }}</span>
            </div>
          }

          <div class="acp__aircraft-divider"></div>

          <!-- ── Flight route ─────────────────────────────────────────────── -->
          @if (enrichData()?.flightRoute; as route) {
            <div class="acp__aircraft-section">
              <div class="acp__aircraft-section-header">✈ {{ 'Flight route' | t }}</div>

              <div class="acp__route-row">
                <!-- Origin -->
                <div class="acp__route-airport acp__route-airport--origin">
                  <span class="acp__route-icao">{{ route.originAirport?.icao ?? '?' }}</span>
                  @if (route.originAirport?.iata) {
                    <span class="acp__route-iata">{{ route.originAirport!.iata }}</span>
                  }
                  <span class="acp__route-name">
                    {{ route.originAirport?.name ?? route.originAirport?.city ?? ('Unknown' | t) }}
                  </span>
                  @if (route.originAirport?.city) {
                    <span class="acp__route-city">{{ route.originAirport!.city }}</span>
                  }
                  @if (route.originAirport?.country) {
                    <span class="acp__route-country">{{ route.originAirport!.country }}</span>
                  }
                </div>

                <div class="acp__route-arrow">→</div>

                <!-- Destination -->
                <div class="acp__route-airport acp__route-airport--dest">
                  <span class="acp__route-icao">{{ route.destinationAirport?.icao ?? '?' }}</span>
                  @if (route.destinationAirport?.iata) {
                    <span class="acp__route-iata">{{ route.destinationAirport!.iata }}</span>
                  }
                  <span class="acp__route-name">
                    {{ route.destinationAirport?.name ?? route.destinationAirport?.city ?? ('Unknown' | t) }}
                  </span>
                  @if (route.destinationAirport?.city) {
                    <span class="acp__route-city">{{ route.destinationAirport!.city }}</span>
                  }
                  @if (route.destinationAirport?.country) {
                    <span class="acp__route-country">{{ route.destinationAirport!.country }}</span>
                  }
                </div>
              </div>

              @if (route.callsign) {
                <div class="acp__route-callsign">{{ 'Flight {0}' | t:route.callsign }}</div>
              }

              <!-- Timestamps -->
              @if (route.firstSeen || route.lastSeen) {
                <div class="acp__route-times">
                  @if (route.firstSeen) {
                    <span class="acp__route-time">
                      🛫 {{ route.firstSeen * 1000 | date:'HH:mm':'UTC' }} UTC
                    </span>
                  }
                  @if (route.lastSeen) {
                    <span class="acp__route-time">
                      🛬 {{ route.lastSeen * 1000 | date:'HH:mm':'UTC' }} UTC
                    </span>
                  }
                </div>
              }

              <div class="acp__route-provider" [title]="route.note ?? ''">{{ 'via {0}' | t:route.provider }}</div>
            </div>
          } @else if (noiseLoading()) {
            <div class="acp__aircraft-section">
              <div class="acp__skeleton" style="height:80px;border-radius:7px;">
                <div class="acp__skeleton-shine"></div>
              </div>
            </div>
          } @else {
            <div class="acp__aircraft-empty">
              <span>✈</span>
              <span>{{ 'Route unknown.' | t }}</span>
            </div>
          }

        </div>
      }

      <!-- ══ TAB 2: Position (WGS84) — live-updated every ~80ms ══════════ -->
      @if (activeTab() === 'position') {
        <div class="acp__pos-body">

          @if (positionTime(); as t) {
          <div class="acp__pos-section">
            <span class="acp__pos-section-label">{{ 'Time of this position' | t }}</span>
            <div class="acp__pos-grid">
              <span class="acp__pos-key">UTC</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ t.utc }}</span>
              <span class="acp__pos-key">{{ 'Local ({0})' | t:t.offset }}</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ t.local }}</span>
            </div>
          </div>

          <div class="acp__pos-divider"></div>
          }

          <div class="acp__pos-section">
            <span class="acp__pos-section-label">{{ 'Decimal degrees (WGS84)' | t }}</span>
            <div class="acp__pos-grid">
              <span class="acp__pos-key">{{ 'Latitude' | t }}</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ _aircraft().lat | number:'1.6-6' }}°</span>
              <span class="acp__pos-key">{{ 'Longitude' | t }}</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ _aircraft().lon | number:'1.6-6' }}°</span>
            </div>
          </div>

          <button type="button" class="acp__section" [attr.aria-expanded]="positionSection() === 'dms'" (click)="togglePosition('dms')"><b>{{ 'Degrees Minutes Seconds' | t }}</b><span></span></button>
          @if (positionSection() === 'dms') {
            <div class="acp__pos-grid acp__section-body">
              <span class="acp__pos-key">{{ 'Latitude' | t }}</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ latDMS() }}</span>
              <span class="acp__pos-key">{{ 'Longitude' | t }}</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ lonDMS() }}</span>
            </div>
          }

          <button type="button" class="acp__section" [attr.aria-expanded]="positionSection() === 'vector'" (click)="togglePosition('vector')"><b>{{ 'Flight vector' | t }}</b><span>@if (_aircraft().baroAltitude != null) { {{ (_aircraft().baroAltitude! * 3.28084) | number:'1.0-0' }} ft · }@if (_aircraft().velocity != null) { {{ (_aircraft().velocity! * 1.94384) | number:'1.0-0' }} kt · }{{ _aircraft().heading | number:'1.0-0' }}°</span></button>
          @if (positionSection() === 'vector') {
            <div class="acp__pos-grid acp__section-body">
              @if (_aircraft().baroAltitude != null) {
                <span class="acp__pos-key">{{ 'Alt (baro)' | t }}</span>
                <span class="acp__pos-val acp__pos-val--mono">
                  {{ _aircraft().baroAltitude | number:'1.0-0' }} m
                  &nbsp;/&nbsp;{{ (_aircraft().baroAltitude! * 3.28084) | number:'1.0-0' }} ft
                </span>
              }
              @if (_aircraft().velocity != null) {
                <span class="acp__pos-key">{{ 'Speed' | t }}</span>
                <span class="acp__pos-val acp__pos-val--mono">
                  {{ (_aircraft().velocity! * 1.94384) | number:'1.0-0' }} kt
                </span>
              }
              <span class="acp__pos-key">{{ 'Heading' | t }}</span>
              <span class="acp__pos-val acp__pos-val--mono">{{ _aircraft().heading | number:'1.1-1' }}°</span>
              <!-- Track tier / quality -->
              <span class="acp__pos-key">{{ 'Track' | t }}</span>
              <span class="acp__pos-val">
                <span class="acp__track-badge"
                      [class.acp__track-badge--smooth]="_aircraft().trackTier === 'smoothInterpolated'"
                      [class.acp__track-badge--interp]="_aircraft().trackTier === 'interpolated'"
                      [class.acp__track-badge--dr]="_aircraft().trackTier === 'deadReckoned'">
                  {{ trackTierIcon() }} {{ trackTierLabel() }}
                </span>
                @if (_aircraft().trackQuality) {
                  <span class="acp__track-quality"
                        [class.acp__track-quality--good]="_aircraft().trackQuality === 'Good'"
                        [class.acp__track-quality--improving]="_aircraft().trackQuality === 'Improving'"
                        [class.acp__track-quality--poor]="_aircraft().trackQuality === 'Poor'">
                    {{ _aircraft().trackQuality }}
                  </span>
                }
              </span>
            </div>
          }

          <div class="acp__pos-divider"></div>

          <div class="acp__pos-copy-row">
            <button class="acp__pos-copy-btn" (click)="copyDecimal()">
              {{ (copyDecimalDone() ? '✓ Copied!' : '⎘ Decimal') | t }}
            </button>
            <button class="acp__pos-copy-btn" (click)="copyDMS()">
              {{ (copyDMSDone() ? '✓ Copied!' : '⎘ DMS') | t }}
            </button>
          </div>

        </div>
      }

      <!-- ══ TAB 3: Noise certification ══════════════════════════════════ -->
      @if (activeTab() === 'noise') {
        <div class="acp__noise-body">

          <!-- ── Footprint toggle ───────────────────────────────────────────── -->
          @if (!_aircraft().onGround && !passageInfo()) {
            <div class="acp__fp-toggle-row" [title]="'Noise on the ground, from 40 to 70 dB and more' | t">
              <div class="acp__fp-toggle-label-group">
                <span class="acp__fp-toggle-icon">🗺</span>
                <div class="acp__fp-toggle-labels">
                  <span class="acp__fp-toggle-label">{{ 'Show footprint' | t }}</span>
                </div>
              </div>
              <button
                class="acp__fp-toggle-btn"
                [class.acp__fp-toggle-btn--on]="footprintOn()"
                role="switch"
                [attr.aria-checked]="footprintOn()"
                [attr.aria-label]="'Show noise footprint overlay' | t"
                (click)="onFootprintToggle()"
                (keydown.space)="$event.preventDefault(); onFootprintToggle()"
                (keydown.enter)="onFootprintToggle()"
              >
                <span class="acp__fp-toggle-track">
                  <span class="acp__fp-toggle-thumb"></span>
                </span>
                <span class="acp__fp-toggle-state-label">
                  {{ (footprintOn() ? 'ON' : 'OFF') | t }}
                </span>
              </button>
            </div>
          }

          <app-flight-noise [icao24]="_aircraft().icao24" [start]="flightStart()" [utc]="passageInfo() ? null : _moment()?.utc ?? null" [timezone]="_passage()?.timezone ?? _moment()?.timezone ?? 'UTC'"
                            [open]="noiseSection() === 'stations'" (toggled)="toggleNoise('stations')" />

          <!-- Loading skeleton -->
          @if (noiseLoading()) {
            <div class="acp__noise-skeleton"><div class="acp__skeleton-shine"></div></div>

          } @else {

            <!-- ── Certificate: one line, the details on demand ─────────────── -->
            <button type="button" class="acp__section" [attr.aria-expanded]="noiseSection() === 'certificate'" (click)="toggleNoise('certificate')">
              <b>{{ 'Certificate' | t }}</b>
              @if (noiseData(); as nd) {
                <span [title]="'Certified levels at take-off, sideline and approach, in EPNdB' | t">{{ nd.matchedType }} · {{ nd.avgTakeoffEpndb | number:'1.0-0' }} / {{ nd.avgSidelineEpndb | number:'1.0-0' }} / {{ nd.avgApproachEpndb | number:'1.0-0' }}</span>
              } @else { <span>{{ 'not found' | t }}</span> }
            </button>
            @if (noiseSection() === 'certificate') {
            <div class="acp__section-body">
            <!-- ── Block B: Noise certification data (shown when matched) ──── -->
            @if (noiseData(); as nd) {

              <!-- Match header -->
              <div class="acp__noise-match">
                <span class="acp__noise-type">{{ nd.matchedType }}</span>
                @if (nd.isExactMatch) {
                  <span class="acp__noise-badge acp__noise-badge--exact">✓ {{ 'Exact' | t }}</span>
                } @else {
                  <span class="acp__noise-badge acp__noise-badge--fuzzy"
                        [title]="'Nearest match — edit distance {0}' | t:nd.matchScore">
                    ~ {{ 'Nearest (Δ{0})' | t:nd.matchScore }}
                  </span>
                }
              </div>
              <div class="acp__noise-sub">{{ nd.manufacturer }} · {{ nd.model }}</div>

              <!-- EPNdB gauge rows -->
              <div class="acp__noise-section-label">{{ 'Certified noise levels (EPNdB)' | t }}</div>
              <div class="acp__noise-rows">

                <div class="acp__noise-row">
                  <span class="acp__noise-phase">🛫 {{ 'Take-off' | t }}</span>
                  <div class="acp__noise-bar-wrap">
                    <div class="acp__noise-bar acp__noise-bar--takeoff"
                         [style.width.%]="barPct(nd.avgTakeoffEpndb)"></div>
                  </div>
                  <span class="acp__noise-val">{{ nd.avgTakeoffEpndb | number:'1.1-1' }}</span>
                </div>

                <div class="acp__noise-row">
                  <span class="acp__noise-phase">↔ {{ 'Sideline' | t }}</span>
                  <div class="acp__noise-bar-wrap">
                    <div class="acp__noise-bar acp__noise-bar--sideline"
                         [style.width.%]="barPct(nd.avgSidelineEpndb)"></div>
                  </div>
                  <span class="acp__noise-val">{{ nd.avgSidelineEpndb | number:'1.1-1' }}</span>
                </div>

                <div class="acp__noise-row">
                  <span class="acp__noise-phase">🛬 {{ 'Approach' | t }}</span>
                  <div class="acp__noise-bar-wrap">
                    <div class="acp__noise-bar acp__noise-bar--approach"
                         [style.width.%]="barPct(nd.avgApproachEpndb)"></div>
                  </div>
                  <span class="acp__noise-val">{{ nd.avgApproachEpndb | number:'1.1-1' }}</span>
                </div>

              </div>

              <!-- Meta row -->
              <div class="acp__noise-meta">
                <span>{{ 'Max MTOW:' | t }} <strong>{{ nd.maxMtowTonnes | number:'1.0-0' }} t</strong></span>
                <span>{{ 'Samples:' | t }} <strong>{{ nd.sampleCount }}</strong></span>
              </div>
              <div class="acp__noise-cert">{{ nd.certSource }}</div>

            } @else if (!enrichData()?.metadata) {

              <!-- ── Block C: unknown aircraft, no noise ───────────────── -->
              <div class="acp__noise-empty">
                <span class="acp__noise-empty-icon">🔕</span>
                <span>{{ 'No noise data found' | t }}</span>
                @if (noiseQueried()) {
                  <span class="acp__noise-empty-query">
                    {{ 'searched:' | t }} <em>{{ noiseQueried() }}</em>
                  </span>
                }
              </div>

            } @else {

              <!-- ── Block D: type identified but not in noise DB ───────────── -->
              <div class="acp__noise-partial">
                <span class="acp__noise-partial-icon">📋</span>
                <span>
                  {{ 'Aircraft identified' | t }}
                  @if (enrichData()?.metadata?.typecode) {
                    {{ 'as' | t }} <strong>{{ enrichData()!.metadata!.typecode }}</strong>
                    @if (enrichData()?.metadata?.model) {
                      ({{ enrichData()!.metadata!.model }})
                    }
                  }
                  {{ 'but not found in the noise certification database.' | t }}
                </span>
              </div>

            }

            <!-- ── Footer: who gave the type ───────────────────────────────── -->
            @if (enrichData(); as enrich) {
              <div class="acp__noise-divider"></div>
              <div class="acp__noise-footer">
                <div class="acp__noise-source">
                  <span class="acp__noise-source-label">{{ 'Resolved via' | t }}</span>
                  <span class="acp__noise-source-val">{{ (enrich.typeSource === 'registry' ? 'aircraft registry' : enrich.typeSource === 'photo' ? 'type on the photo' : 'nothing') | t }}</span>
                </div>
              </div>
            }
            </div>
            }

          }

        </div>
      }

      </div>
      } <!-- /full view -->

    </div>
  `,
  styles: [`
    /* ── Root ───────────────────────────────────────────────────────────── */
    .acp {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      width: 320px;
      max-height: calc(100dvh - 210px);   /* the map, less its top bar and the margins kept around a popup */
      color: #1f2937;
      background: #fff;
      display: flex;
      flex-direction: column;
    }

    /* ── Compact (lite) mode ─────────────────────────────────────────────── */
    .acp--compact {
      width: auto !important;
      min-width: 160px;
      max-width: 260px;
      background: rgba(15, 23, 42, 0.88);
      backdrop-filter: blur(8px);
      border-radius: 8px !important;
      overflow: visible !important;
    }
    .acp__compact {
      display:     flex;
      align-items: center;
      gap:         0.45rem;
      padding:     0.3rem 0.45rem 0.3rem 0.6rem;
    }
    .acp__compact-icon  { font-size: 0.85rem; color: #93c5fd; flex-shrink: 0; }
    .acp__compact-info  {
      display:     flex;
      align-items: baseline;
      gap:         0.35rem;
      flex-wrap:   wrap;
      min-width:   0;
    }
    .acp__compact-callsign {
      font-family:    'Cascadia Code', 'Fira Code', monospace;
      font-size:      0.78rem;
      font-weight:    800;
      color:          #f1f5f9;
      letter-spacing: 0.04em;
      white-space:    nowrap;
    }
    .acp__compact-alt,
    .acp__compact-spd,
    .acp__compact-hdg {
      font-size:   0.65rem;
      font-weight: 600;
      color:       #5b6b82;
      white-space: nowrap;
      &::before { content: '·'; margin-right: 0.2rem; opacity: 0.5; }
    }
    .acp__compact-expand {
      background:    rgba(255,255,255,0.12);
      border:        1px solid rgba(255,255,255,0.2);
      border-radius: 5px;
      color:         #93c5fd;
      font-size:     0.8rem;
      line-height:   1;
      padding:       0.15rem 0.3rem;
      cursor:        pointer;
      flex-shrink:   0;
      transition:    background 0.15s, color 0.15s;
      &:hover { background: rgba(255,255,255,0.22); color: #fff; }
    }
    .acp__compact-close {
      background:    rgba(255,255,255,0.10);
      border:        1px solid rgba(255,255,255,0.18);
      border-radius: 5px;
      color:         rgba(255,255,255,0.55);
      font-size:     0.7rem;
      line-height:   1;
      padding:       0.15rem 0.3rem;
      cursor:        pointer;
      flex-shrink:   0;
      transition:    background 0.15s, color 0.15s;
      &:hover { background: rgba(239,68,68,0.25); color: #fca5a5; border-color: rgba(239,68,68,0.4); }
    }

    /* The content decides the height: it scrolls only when the window is too low for it. */
    .acp--replay { max-height: max(300px, calc(100dvh - 340px)); }   /* and less the bar of the replay */
    .acp__scroll { flex: 0 1 auto; min-height: 0; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #cbd5e1 transparent; }
    .acp__header, .acp__tabs { flex-shrink: 0; }
    .acp__header-buttons { display: flex; gap: 0.3rem; align-self: flex-start; }
    .acp__badges { flex-basis: 100%; display: flex; align-items: center; justify-content: space-between; gap: 0.3rem; }

    /* ── Buttons inside the full header ──────────────────────────── */
    .acp__header-btn {
      background:    rgba(255,255,255,0.12);
      border:        1px solid rgba(255,255,255,0.2);
      border-radius: 5px;
      color:         rgba(255,255,255,0.7);
      font-size:     0.8rem;
      line-height:   1;
      padding:       0.15rem 0.3rem;
      cursor:        pointer;
      flex-shrink:   0;
      transition:    background 0.15s, color 0.15s;
      margin-top:    0.1rem;
      &:hover { background: rgba(255,255,255,0.22); color: #fff; }
    }

    /* ── Header ─────────────────────────────────────────────────────────── */
    .acp__header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.7rem 0.85rem 0.65rem;
      background: linear-gradient(135deg, #1e3a8a 0%, #1d4ed8 100%);
      color: #fff;
    }
    .acp__header-left {
      display: flex; align-items: center; gap: 0.55rem; min-width: 0; flex: 1;
    }
    .acp__plane-icon { font-size: 1.25rem; flex-shrink: 0; opacity: 0.9; }
    .acp__titles { display: flex; flex-direction: column; min-width: 0; }
    .acp__callsign {
      font-size: 1.05rem; font-weight: 700; letter-spacing: 0.02em;
      line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .acp__icao { font-size: 0.7rem; opacity: 0.7; margin-top: 0.1rem; }
    .acp__icao-link {
      color: inherit; text-decoration: none;
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      &:hover { text-decoration: underline; opacity: 1; }
    }
    .acp__type-badge {
      font-size: 0.65rem; font-weight: 700;
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      background: rgba(255,255,255,0.2); border: 1px solid rgba(255,255,255,0.35);
      border-radius: 4px; padding: 0.1rem 0.4rem; letter-spacing: 0.04em;
    }
    .acp__status {
      font-size: 0.65rem; font-weight: 600;
      background: rgba(16,185,129,0.25); border: 1px solid rgba(16,185,129,0.5);
      border-radius: 9999px; padding: 0.1rem 0.5rem; color: #d1fae5;
      &--ground {
        background: rgba(148,163,184,0.25); border-color: rgba(148,163,184,0.5);
        color: #e2e8f0;
      }
    }

    /* ── Tab bar ─────────────────────────────────────────────────────────── */
    .acp__tabs {
      display: flex;
      border-bottom: 2px solid #e5e7eb;
      background: #f8fafc;
    }
    .acp__tab {
      flex: 1;
      padding: 0.45rem 0.2rem;
      white-space: nowrap;
      font-size: 0.75rem;
      font-weight: 600;
      font-family: inherit;
      border: none;
      background: transparent;
      color: #6b7280;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      margin-bottom: -2px;
      transition: color 0.15s, border-color 0.15s;
      letter-spacing: 0.02em;
      &:hover { color: #1d4ed8; }
      &--active {
        color: #1d4ed8;
        border-bottom-color: #1d4ed8;
        background: #fff;
      }
    }

    /* ── Photo zone ─────────────────────────────────────────────────────── */
    .acp__photo-zone {
      width: 100%; height: 148px; background: #f1f5f9;
      position: relative; overflow: hidden;
    }
    .acp__skeleton { width: 100%; height: 100%; background: #e2e8f0; position: relative; overflow: hidden; }
    .acp__skeleton-shine {
      position: absolute; inset: 0;
      background: linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.55) 50%, rgba(255,255,255,0) 100%);
      animation: acp-shimmer 1.3s ease-in-out infinite;
    }
    @keyframes acp-shimmer { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
    .acp__photo-anchor { display: block; width: 100%; height: 100%; position: relative; text-decoration: none; }
    .acp__photo-img {
      width: 100%; height: 148px; object-fit: cover; display: block;
      transition: transform 0.3s ease;
    }
    .acp__photo-anchor:hover .acp__photo-img { transform: scale(1.03); }
    .acp__photo-overlay {
      position: absolute; bottom: 0; left: 0; right: 0;
      padding: 0.55rem 0.6rem 0.4rem;
      background: linear-gradient(to top, rgba(0,0,0,0.65) 0%, transparent 100%);
      display: flex; justify-content: space-between; align-items: flex-end; gap: 0.4rem;
    }
    .acp__photo-airline {
      font-size: 0.7rem; font-weight: 600; color: #fff;
      text-shadow: 0 1px 2px rgba(0,0,0,0.4);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .acp__photo-credit { font-size: 0.63rem; color: rgba(255,255,255,0.8); white-space: nowrap; flex-shrink: 0; }
    .acp__no-photo {
      width: 100%; height: 100%;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 0.4rem; color: #5b6b82; font-size: 0.75rem;
    }
    .acp__no-photo-icon { font-size: 1.6rem; opacity: 0.5; }

    /* ── Telemetry body ─────────────────────────────────────────────────── */
    .acp__body { padding: 0.5rem 0.85rem 0.45rem; display: flex; flex-direction: column; gap: 0.05rem; }
    .acp__row {
      display: grid; grid-template-columns: 1.2rem 1fr auto;
      align-items: baseline; gap: 0.3rem; padding: 0.28rem 0;
      border-bottom: 1px solid #f1f5f9;
      &:last-child { border-bottom: none; }
    }
    .acp__row-icon { font-size: 0.75rem; text-align: center; opacity: 0.75; }
    .acp__row-label { font-size: 0.72rem; font-weight: 500; color: #6b7280; }
    .acp__row-value {
      font-size: 0.78rem; font-weight: 600; color: #111827; text-align: right;
      &--strong { font-family: 'Cascadia Code', 'Fira Code', monospace; color: #1d4ed8; letter-spacing: 0.03em; }
      &--country { display: flex; align-items: center; justify-content: flex-end; gap: 0.35rem; }
    }
    .acp__flag-img { width: 20px; height: auto; border-radius: 2px; display: inline-block; flex-shrink: 0; box-shadow: 0 0 0 1px rgba(0,0,0,0.08); vertical-align: middle; }
    .acp__flag-emoji { font-size: 0.95rem; line-height: 1; flex-shrink: 0; }
    .acp__row-sub { font-style: normal; font-weight: 400; font-size: 0.68rem; color: #5b6b82; margin-left: 0.2rem; }

    /* ── Track tier badge ────────────────────────────────────────────────── */
    .acp__track-badge {
      display: inline-flex; align-items: center; gap: 0.2rem;
      font-size: 0.62rem; font-weight: 700; border-radius: 4px;
      padding: 0.08rem 0.35rem; white-space: nowrap;
      &--smooth { background: #dcfce7; color: #15803d; }
      &--interp { background: #dbeafe; color: #1d4ed8; }
      &--dr     { background: #fef9c3; color: #92400e; }
    }
    .acp__track-quality {
      display: inline-flex; align-items: center;
      font-size: 0.58rem; font-weight: 600; border-radius: 3px;
      padding: 0.05rem 0.28rem; margin-left: 0.3rem; white-space: nowrap;
      &--good      { background: #d1fae5; color: #065f46; }
      &--improving { background: #fef3c7; color: #92400e; }
      &--poor      { background: #fee2e2; color: #991b1b; }
    }

    /* ── Footer ─────────────────────────────────────────────────────────── */
    .acp__footer { border-top: 1px solid #f1f5f9; padding: 0.45rem 0.85rem; text-align: center; }
    .acp__footer-link {
      font-size: 0.72rem; font-weight: 600; color: #2563eb; text-decoration: none; transition: color 0.15s;
      &:hover { color: #1d4ed8; text-decoration: underline; }
    }

    /* ── Position tab ────────────────────────────────────────────────────── */
    .acp__pos-body {
      padding: 0.6rem 0.85rem 0.7rem;
      display: flex;
      flex-direction: column;
      gap: 0;
    }

    .acp__pos-section {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      padding: 0.5rem 0;
    }

    .acp__pos-section-label {
      font-size: 0.62rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #5b6b82;
    }

    .acp__pos-grid {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 0.18rem 0.75rem;
      align-items: baseline;
    }

    .acp__pos-key {
      font-size: 0.7rem;
      font-weight: 500;
      color: #6b7280;
      white-space: nowrap;
    }

    .acp__pos-val {
      font-size: 0.72rem;
      font-weight: 600;
      color: #111827;
      text-align: right;
      word-break: break-all;

      &--mono {
        font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
        color: #1d4ed8;
        letter-spacing: 0.02em;
      }
    }

    .acp__pos-divider {
      border: none;
      border-top: 1px solid #f1f5f9;
      margin: 0;
    }

    .acp__pos-copy-row {
      display: flex;
      gap: 0.5rem;
      padding-top: 0.55rem;
    }

    .acp__pos-tier-note {
      margin-top: 0.4rem;
      font-size: 0.64rem;
      line-height: 1.45;
      border-radius: 5px;
      padding: 0.3rem 0.5rem;
    }
    .acp__pos-tier-note--best {
      background: #ecfdf5;
      color: #065f46;
      border: 1px solid #a7f3d0;
    }
    .acp__pos-tier-note--mid {
      background: #eff6ff;
      color: #1e40af;
      border: 1px solid #bfdbfe;
    }
    .acp__pos-tier-note--dr {
      background: #fff7ed;
      color: #92400e;
      border: 1px solid #fed7aa;
    }

    .acp__pos-copy-btn {
      flex: 1;
      font-family: inherit;
      font-size: 0.72rem;
      font-weight: 600;
      padding: 0.3rem 0.5rem;
      border-radius: 6px;
      border: 1px solid #e5e7eb;
      background: #f8fafc;
      color: #374151;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s, color 0.15s;
      &:hover { background: #eff6ff; border-color: #bfdbfe; color: #1d4ed8; }
    }

    /* ── Metadata & route teasers (Info tab) ───────────────────────────────── */
    .acp__meta-teaser {
      display: flex; align-items: center; flex-wrap: wrap; gap: 0.3rem;
      margin: 0 0.85rem 0.3rem;
      background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;
      padding: 0.3rem 0.6rem; cursor: pointer; transition: background 0.15s;
      &:hover { background: #eff6ff; border-color: #bfdbfe; }
    }
    .acp__meta-teaser-reg {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.72rem; font-weight: 700; color: #1d4ed8;
    }
    .acp__meta-teaser-model { font-size: 0.68rem; color: #374151; }
    .acp__meta-teaser-op    { font-size: 0.65rem; color: #6b7280; }
    .acp__meta-teaser-caret { margin-left: auto; color: #5b6b82; font-size: 0.75rem; }

    .acp__route-teaser {
      display: flex; align-items: center; gap: 0.4rem;
      margin: 0 0.85rem 0.4rem;
      background: linear-gradient(90deg, #f0f9ff, #e0f2fe);
      border: 1px solid #bae6fd; border-radius: 6px;
      padding: 0.3rem 0.6rem; cursor: pointer; transition: background 0.15s;
      &:hover { background: linear-gradient(90deg, #e0f2fe, #bae6fd); }
    }
    .acp__route-teaser-icao {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.8rem; font-weight: 800; color: #0c4a6e;
    }
    .acp__route-teaser-arrow { color: #0ea5e9; font-size: 1rem; }
    .acp__route-teaser-cs   { font-size: 0.62rem; color: #64748b; margin-left: 0.2rem; }

    /* ── Aircraft tab ────────────────────────────────────────────────────────── */
    .acp__aircraft-body {
      padding: 0.5rem 0.85rem 0.75rem;
      display: flex; flex-direction: column; gap: 0;
    }
    .acp__aircraft-section { padding: 0.35rem 0; }
    .acp__aircraft-section-header {
      font-size: 0.6rem; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.08em; color: #64748b; margin-bottom: 0.35rem;
    }
    .acp__aircraft-divider { height: 1px; background: #f1f5f9; margin: 0.3rem 0; }
    .acp__aircraft-empty {
      display: flex; align-items: center; gap: 0.5rem;
      padding: 0.75rem 0; color: #5b6b82; font-size: 0.72rem;
    }

    /* Metadata grid — shared by meta-card and aircraft tab */
    .acp__meta-grid {
      display: grid; grid-template-columns: auto 1fr;
      gap: 0.2rem 0.65rem; align-items: baseline;
    }
    .acp__meta-key { font-size: 0.62rem; color: #5b6b82; white-space: nowrap; font-weight: 500; }
    .acp__meta-val {
      font-size: 0.7rem; color: #1e293b;
      &--strong { font-weight: 700; }
      &--mono   { font-family: 'Cascadia Code', 'Fira Code', monospace; }
      &--muted  { color: #5b6b82; font-size: 0.64rem; }
    }
    .acp__meta-class-label { font-style: normal; font-size: 0.6rem; color: #5b6b82; margin-left: 0.3rem; }
    .acp__meta-pill {
      font-size: 0.58rem; font-weight: 700; border-radius: 4px;
      padding: 0.05rem 0.3rem; margin-right: 0.2rem; display: inline-block;
      &--icao { background: #dbeafe; color: #1d4ed8; }
      &--iata { background: #ede9fe; color: #6d28d9; }
    }

    /* Route card inside Aircraft tab */
    .acp__route-row {
      display: flex; align-items: flex-start; gap: 0.5rem; margin-bottom: 0.3rem;
    }
    .acp__route-airport {
      flex: 1; display: flex; flex-direction: column; gap: 0.08rem; min-width: 0;
      &--origin { align-items: flex-start; }
      &--dest   { align-items: flex-end; text-align: right; }
    }
    .acp__route-icao {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.9rem; font-weight: 800; color: #0c4a6e; line-height: 1;
    }
    .acp__route-iata {
      font-size: 0.6rem; font-weight: 700; color: #0369a1;
      background: #e0f2fe; border-radius: 4px; padding: 0.04rem 0.3rem;
      align-self: flex-start;
      .acp__route-airport--dest & { align-self: flex-end; }
    }
    .acp__route-name {
      font-size: 0.68rem; color: #1e293b; font-weight: 600;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 118px;
    }
    .acp__route-city    { font-size: 0.62rem; color: #6b7280; }
    .acp__route-country { font-size: 0.58rem; color: #5b6b82; }
    .acp__route-arrow   { font-size: 1.2rem; color: #0ea5e9; align-self: center; flex-shrink: 0; }
    .acp__route-callsign {
      text-align: center; font-size: 0.65rem; color: #64748b;
      font-family: 'Cascadia Code', 'Fira Code', monospace; margin-bottom: 0.25rem;
    }
    .acp__route-times {
      display: flex; justify-content: space-between;
      font-size: 0.62rem; color: #64748b; margin-top: 0.25rem;
    }
    .acp__route-time { display: flex; align-items: center; gap: 0.25rem; }
    .acp__route-provider {
      font-size: 0.58rem; color: #5b6b82; text-align: right; margin-top: 0.2rem; font-style: italic;
    }

    /* ── Parts that open: closed, one line gives the main figures ───────────── */
    .acp__section {
      display: flex; align-items: center; gap: 0.4rem; width: 100%; padding: 0.4rem 0; border: 0; border-top: 1px solid #e2e8f0;
      background: none; color: #334155; font: inherit; font-size: 0.74rem; text-align: left; cursor: pointer;
      &::before { content: '▸'; width: 0.6rem; color: #64748b; transition: transform 0.15s; }
      &[aria-expanded='true']::before { transform: rotate(90deg); }
      b { flex: 1; font-weight: 700; white-space: nowrap; }
      span { color: #64748b; font-weight: 600; font-variant-numeric: tabular-nums; }
      &:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; border-radius: 4px; }
    }
    .acp__section-body { padding-bottom: 0.4rem; }
    .acp__noise-body > .acp__section-body { display: flex; flex-direction: column; gap: 0.45rem; }
    @media (prefers-reduced-motion: reduce) { .acp__section::before { transition: none; } }

    /* ── Noise tab ───────────────────────────────────────────────────────────── */
    .acp__noise-body {
      padding: 0.6rem 0.85rem 0.75rem;
      display: flex; flex-direction: column; gap: 0.2rem;
    }
    .acp__noise-skeleton {
      height: 32px; background: #e2e8f0; border-radius: 6px;
      position: relative; overflow: hidden;
    }
    .acp__noise-divider { height: 1px; background: #f1f5f9; margin: 0.1rem 0; }

    /* Block B – Noise certification */
    .acp__noise-match { display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap; }
    .acp__noise-type {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.8rem; font-weight: 700; color: #1d4ed8;
    }
    .acp__noise-badge {
      font-size: 0.6rem; font-weight: 700; border-radius: 9999px;
      padding: 0.1rem 0.45rem; white-space: nowrap;
      &--exact  { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; }
      &--fuzzy  { background: #fef9c3; color: #854d0e; border: 1px solid #fef08a; cursor: help; }
    }
    .acp__noise-sub { font-size: 0.67rem; color: #6b7280; margin-top: -0.25rem; }
    .acp__noise-section-label {
      font-size: 0.6rem; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.08em; color: #5b6b82;
    }
    .acp__noise-rows { display: flex; flex-direction: column; gap: 0.45rem; }
    .acp__noise-row {
      display: grid; grid-template-columns: 5.8rem 1fr 3rem; align-items: center; gap: 0.4rem;
    }
    .acp__noise-phase { font-size: 0.68rem; font-weight: 500; color: #374151; white-space: nowrap; }
    .acp__noise-bar-wrap { height: 7px; background: #f1f5f9; border-radius: 9999px; overflow: hidden; }
    .acp__noise-bar {
      height: 100%; border-radius: 9999px; transition: width 0.5s ease;
      &--takeoff  { background: linear-gradient(90deg, #f97316, #fb923c); }
      &--sideline { background: linear-gradient(90deg, #a855f7, #c084fc); }
      &--approach { background: linear-gradient(90deg, #ef4444, #f87171); }
    }
    .acp__noise-val {
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      font-size: 0.7rem; font-weight: 700; color: #111827; text-align: right;
    }
    .acp__noise-meta {
      display: flex; gap: 1rem; font-size: 0.67rem; color: #6b7280;
      border-top: 1px solid #f1f5f9; padding-top: 0.35rem;
      strong { color: #374151; }
    }
    .acp__noise-cert { font-size: 0.6rem; color: #5b6b82; font-style: italic; }

    /* Block C – total empty */
    .acp__noise-empty {
      display: flex; flex-direction: column; align-items: center;
      justify-content: center; gap: 0.4rem; padding: 1.2rem 0;
      color: #5b6b82; font-size: 0.75rem; text-align: center;
    }
    .acp__noise-empty-icon { font-size: 1.6rem; opacity: 0.5; }
    .acp__noise-empty-query {
      font-size: 0.65rem; color: #cbd5e1;
      em { font-style: normal; font-family: 'Cascadia Code', monospace; color: #5b6b82; }
    }

    /* Block D – type known but no noise record */
    .acp__noise-partial {
      display: flex; align-items: flex-start; gap: 0.5rem;
      background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px;
      padding: 0.45rem 0.6rem; font-size: 0.7rem; color: #92400e;
    }
    .acp__noise-partial-icon { font-size: 1rem; flex-shrink: 0; margin-top: 0.05rem; }

    /* Footer – who gave the type */
    .acp__noise-footer { display: flex; flex-direction: column; gap: 0.3rem; }
    .acp__noise-source {
      display: flex; align-items: center; gap: 0.35rem; font-size: 0.6rem; color: #5b6b82;
    }
    .acp__noise-source-label { opacity: 0.7; }
    .acp__noise-source-val {
      font-family: 'Cascadia Code', 'Fira Code', monospace; color: #6366f1; font-weight: 600;
    }

    .acp__replay {
      display: block; width: calc(100% - 28px); min-height: 36px; margin: 8px 14px; border: 0; border-radius: 7px;
      background: #1d4ed8; color: #fff; font: inherit; font-weight: 600; cursor: pointer;
    }
    .acp__replay:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }

    /* ── Footprint toggle ─────────────────────────────────────────────────── */
    .acp__fp-toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      background: linear-gradient(135deg, #f0f9ff 0%, #e0f2fe 100%);
      border: 1px solid #bae6fd;
      border-radius: 8px;
      padding: 0.15rem 0.6rem;
    }
    .acp__fp-toggle-label-group {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      min-width: 0;
    }
    .acp__fp-toggle-icon { font-size: 1rem; flex-shrink: 0; }
    .acp__fp-toggle-labels {
      display: flex;
      flex-direction: column;
      gap: 0.05rem;
      min-width: 0;
    }
    .acp__fp-toggle-label {
      font-size: 0.75rem;
      font-weight: 700;
      color: #0c4a6e;
      white-space: nowrap;
    }
    .acp__fp-toggle-btn {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      flex-shrink: 0;
      background: none;
      border: none;
      cursor: pointer;
      padding: 0.2rem 0;
      outline: none;
      border-radius: 4px;
      &:focus-visible .acp__fp-toggle-track {
        box-shadow: 0 0 0 2px #0ea5e9;
      }
    }
    .acp__fp-toggle-track {
      position: relative;
      width: 36px;
      height: 20px;
      background: #cbd5e1;
      border-radius: 9999px;
      transition: background 0.2s;
      flex-shrink: 0;
    }
    .acp__fp-toggle-btn--on .acp__fp-toggle-track {
      background: #0ea5e9;
    }
    .acp__fp-toggle-thumb {
      position: absolute;
      top: 2px;
      left: 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #fff;
      box-shadow: 0 1px 3px rgba(0,0,0,0.2);
      transition: transform 0.2s;
    }
    .acp__fp-toggle-btn--on .acp__fp-toggle-thumb {
      transform: translateX(16px);
    }
    .acp__fp-toggle-state-label {
      font-size: 0.6rem;
      font-weight: 700;
      font-family: 'Cascadia Code', 'Fira Code', monospace;
      color: #5b6b82;
      min-width: 1.8rem;
      text-align: left;
    }
    .acp__fp-toggle-btn--on .acp__fp-toggle-state-label {
      color: #0ea5e9;
    }
  `],
})
export class AircraftPopupComponent implements OnInit {

  /** Set once at creation, then kept live via update() from the animation loop. */
  @Input() set aircraft(a: InterpolatedAircraft) { this._aircraft.set(a); }
  get aircraft(): InterpolatedAircraft { return this._aircraft(); }

  /** Set once, before the first display. */
  @Input() set kind(kind: TrafficKind) { this._kind.set(kind); }
  private readonly _kind = signal<TrafficKind>('Jet');
  readonly isAircraft    = computed(() => isAircraft(this._kind()));
  readonly kindLabel     = computed(() => TRAFFIC_KINDS[this._kind()].label);
  readonly kindSign      = computed(() => TRAFFIC_KINDS[this._kind()].sign);

  /** Set for a whole past flight: what depends on one position is then left out. */
  @Input() set passage(passage: { track: HistoryTrack; timezone: string } | null) { this._passage.set(passage); }
  readonly _passage = signal<{ track: HistoryTrack; timezone: string } | null>(null);
  readonly passageInfo      = computed(() => {
    const p = this._passage();
    return p && {
      label:    PASSAGES[p.track.kind].label,
      times:    `${airportTime(p.track.startUtc, p.timezone)} → ${airportTime(p.track.endUtc, p.timezone)}`,
      lowestFt: lowestFt(p.track),
      rebuilt:  p.track.rebuilt,
    };
  });

  /** Set for an aircraft of the replay: when its flight started. Its route is then the one of that flight. */
  @Input() set pastStart(utc: number | null) { this._pastStart.set(utc); }
  readonly _pastStart = signal<number | null>(null);
  /** Null on the live map. */
  readonly flightStart = computed(() => this._passage()?.track.startUtc ?? this._pastStart());

  /** When the aircraft is where it is shown (Unix seconds), at an airport in this time zone. */
  setMoment(utc: number, timezone: string): void { this._moment.set({ utc: Math.floor(utc), timezone }); }
  readonly _moment = signal<{ utc: number; timezone: string } | null>(null, { equal: (a, b) => a?.utc === b?.utc && a?.timezone === b?.timezone });
  readonly positionTime = computed(() => {
    const m = this._moment();
    return m && { utc: fullTime(m.utc, 'UTC'), local: fullTime(m.utc, m.timezone), offset: offsetLabel(m.utc, m.timezone) };
  });

  /** For a whole flight clicked on the map: when it was the closest to that place, "HH:mm:ss". */
  readonly closestPoint = computed(() => {
    const m = this._moment();
    return this._passage() && m ? { local: airportClock(m.utc, m.timezone), utc: airportClock(m.utc, 'UTC') } : null;
  });

  /** The user wants to see this past flight move. */
  @Output() replayRequested = new EventEmitter<void>();

  /** The map can keep this window on the screen. */
  @Input() pinnable = false;
  readonly pinned   = signal(false);
  @Output() pinRequested = new EventEmitter<void>();

  /** Pinned, but its flight is not on the map at this time: these are its last figures. */
  readonly away = signal(false);

  /** Emitted when the user clicks the close button. */
  @Output() closeRequested = new EventEmitter<void>();

  /** Internal writable signal — OnPush CD picks up every update() call. */
  readonly _aircraft: WritableSignal<InterpolatedAircraft> =
    signal({} as InterpolatedAircraft);

  /**
   * Called by MapComponent on every animation frame (~80ms) while the popup
   * is open.  Updating the signal triggers OnPush re-render automatically.
   */
  update(a: InterpolatedAircraft): void {
    this._aircraft.set(a);
  }

  private readonly spotters  = inject(PlanespottersService);
  private readonly noiseSvc  = inject(AircraftNoiseService);
  /** Exposed as `footprintSvc` so the template can read the `footprintEnabled` signal. */
  readonly footprintSvc      = inject(NoiseFootprintLayerService);
  readonly footprintOn       = computed(() => this.footprintSvc.footprintEnabled() && this.footprintSvc.selectedIcao() === this._aircraft().icao24);

  readonly activeTab       = signal<'info' | 'aircraft' | 'position' | 'noise'>('info');
  /** One part open at a time, so that the window stays low. */
  readonly noiseSection    = signal<'stations' | 'certificate' | null>('stations');
  readonly positionSection = signal<'dms' | 'vector' | null>(null);
  toggleNoise(part: 'stations' | 'certificate'): void { this.noiseSection.update(open => open === part ? null : part); }
  togglePosition(part: 'dms' | 'vector'): void { this.positionSection.update(open => open === part ? null : part); }
  readonly compact         = signal(false);  // toggle between full and lite popup
  readonly photoLoading    = signal(true);
  readonly copyDecimalDone = signal(false);
  readonly copyDMSDone     = signal(false);
  readonly noiseLoading    = signal(false);
  readonly noiseData       = signal<NoiseDataResponse | null>(null);
  readonly enrichData      = signal<AircraftTypeResponse | null>(null);
  readonly noiseQueried    = signal<string | null>(null);
  private _noiseFetched    = false;

  readonly photo = signal<{
    src: string; alt: string; link: string;
    photographer: string; aircraftReg: string | null;
    aircraftType: string | null; airline: string | null;
  } | null>(null);

  ngOnInit(): void {
    if (!this.isAircraft()) return;   // nobody has a photo, a route or a certificate for it

    this.spotters.getPhoto(this._aircraft().icao24).subscribe(p => {
      if (p) {
        this.photo.set({
          src:          p.thumbnailSrc,
          alt:          `${this._aircraft().callsign ?? this._aircraft().icao24}`,
          link:         p.link,
          photographer: p.photographer,
          aircraftReg:  p.aircraftReg,
          aircraftType: p.aircraftType,
          airline:      p.airline,
        });
      }
      this.photoLoading.set(false);

      // ── Background enrichment (registry + flight route + noise) ──────────
      // Fetch eagerly so the flight route card appears on the Info tab
      // without the user having to click the Noise tab first.
      if (!this._noiseFetched) {
        this._noiseFetched = true;
        this.noiseLoading.set(true);
        const a             = this._aircraft();
        const typeHint      = p?.aircraftType?.trim()  ?? undefined;
        const callsign      = a.callsign?.trim()       || undefined;
        this.noiseQueried.set(typeHint ?? callsign ?? a.icao24);

        const past = this.flightStart();
        (past !== null ? this.noiseSvc.getEnrichedPast(a.icao24, past, typeHint)
              : this.noiseSvc.getEnriched(a.icao24, typeHint, callsign))
          .subscribe(enrich => {
            this.enrichData.set(enrich);
            this.noiseData.set(enrich?.noiseData ?? null);
            // Update the queried label to reflect what was actually used
            // Priority: metadata typecode > noiseQueryString > callsign > icao24
            const label =
              enrich?.metadata?.typecode?.trim() ||
              enrich?.noiseQueryString?.trim()   ||
              callsign                           ||
              a.icao24;
            this.noiseQueried.set(label);
            this.noiseLoading.set(false);
          });
      }
    });
  }

  // ── DMS computed values ────────────────────────────────────────────────────
  latDMS(): string { return toDMS(this._aircraft().lat, 'N', 'S'); }
  lonDMS(): string { return toDMS(this._aircraft().lon, 'E', 'W'); }

  // ── Track tier helpers ─────────────────────────────────────────────────────
  trackTierLabel(): string {
    if (this.flightStart() !== null) return this._aircraft().estimated ? tr('Estimated') : this._aircraft().rebuilt ? tr('Estimated track') : this._aircraft().trackTier === 'smoothInterpolated' ? tr('Smoothed') : tr('Recorded');
    switch (this._aircraft().trackTier) {
      case 'smoothInterpolated': return tr('Smooth 4 s');
      case 'interpolated':       return tr('Interp 4 s');
      default:                   return tr('Dead-reckoned');
    }
  }
  trackTierIcon(): string {
    switch (this._aircraft().trackTier) {
      case 'smoothInterpolated': return '✦';
      case 'interpolated':       return '◆';
      default:                   return '⟳';
    }
  }

  // ── Footprint toggle ───────────────────────────────────────────────────────

  /**
   * Called when the user clicks the "Show footprint" toggle in the Noise tab.
   *
   * Toggles footprintEnabled in the service.  When enabling:
   *   – service.select() is called with the current aircraft state so the
   *     profile fetch starts immediately without waiting for the next
   *     animation tick.
   * When disabling:
   *   – all footprint map layers are removed immediately via
   *     service.setFootprintEnabled(false).
   */
  onFootprintToggle(): void {
    const a       = this._aircraft();
    const enabled = !this.footprintOn();
    // It may be on for another aircraft, whose popup is pinned.
    if (enabled && !a.onGround && a.baroAltitude !== null) this.footprintSvc.select(a.icao24, a.lat, a.lon, a.heading, a.baroAltitude / 0.3048);
    this.footprintSvc.setFootprintEnabled(enabled);

    if (enabled && !a.onGround && a.baroAltitude !== null) {
      const altFt = a.baroAltitude / 0.3048;
      this.footprintSvc.select(a.icao24, a.lat, a.lon, a.heading, altFt);
    }
  }

  // ── Noise tab ──────────────────────────────────────────────────────────────

  /**
   * Called when the user clicks the Noise tab.
   *
   * Type resolution priority:
   *   1. aircraftType from Planespotters photo  (e.g. "737-800" — most accurate)
   *   2. callsign prefix stripped of flight number  (e.g. "BAW" — airline code only, weak)
   *   3. icao24 fallback — fuzzy match will find the nearest type
   *
   * If the photo is still loading, we wait for it before fetching noise data
   * so we use the best possible type string.
   */
  onNoiseTabClick(): void {
    this.activeTab.set('noise');
    // Enrichment is already triggered eagerly from ngOnInit (after photo resolves).
    // Nothing else needed here.
  }

  /**
   * Maps an EPNdB value to a bar percentage.
   * Scale: 60 EPNdB = 0%, 120 EPNdB = 100% — covers the full commercial aviation range.
   */
  barPct(epndb: number): number {
    return Math.max(0, Math.min(100, ((epndb - 60) / 60) * 100));
  }

  /**
   * Decodes an ICAO aircraft class code into a human-readable label.
   * e.g. "L2J" → "Land, 2 jet engines"
   */
  icaoClassLabel(code: string): string {
    if (!code) return '';
    const surface: Record<string, string> = { L:'Land', S:'Sea', A:'Amphibious', H:'Helicopter', G:'Gyrocopter' };
    const engines: Record<string, string> = { '1':'1 engine','2':'2 engines','3':'3 engines','4':'4 engines','C':'coaxial' };
    const propulsion: Record<string, string> = { P:'piston', T:'turboprop', J:'jet', E:'electric', R:'rocket' };
    const parts: string[] = [];
    if (code[0] && surface[code[0]])    parts.push(surface[code[0]]);
    if (code[1] && engines[code[1]])    parts.push(engines[code[1]]);
    if (code[2] && propulsion[code[2]]) parts.push(propulsion[code[2]]);
    return parts.join(', ') || code;
  }

  // ── Copy helpers ───────────────────────────────────────────────────────────
  copyDecimal(): void {
    const a    = this._aircraft();
    const text = `${a.lat.toFixed(6)}, ${a.lon.toFixed(6)}`;
    navigator.clipboard.writeText(text).then(() => {
      this.copyDecimalDone.set(true);
      setTimeout(() => this.copyDecimalDone.set(false), 1800);
    });
  }

  copyDMS(): void {
    const text = `${this.latDMS()}, ${this.lonDMS()}`;
    navigator.clipboard.writeText(text).then(() => {
      this.copyDMSDone.set(true);
      setTimeout(() => this.copyDMSDone.set(false), 1800);
    });
  }

  onImgError(): void { this.photo.set(null); }

  flagImgUrl(country: string | null | undefined): string | null {
    return getFlagImageUrl(country, environment.apiBaseUrl);
  }

  flagEmoji(country: string | null | undefined): string {
    return countryFlag(country);
  }

  onFlagImgError(event: Event, country: string): void {
    const img   = event.target as HTMLImageElement;
    const span  = document.createElement('span');
    span.className   = 'acp__flag-emoji';
    span.textContent = countryFlag(country);
    img.replaceWith(span);
  }
}
