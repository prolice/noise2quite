import { tr } from '../../../core/i18n/i18n';
import { Injectable } from '@angular/core';
import * as L from 'leaflet';
import type { GeoJsonObject } from 'geojson';
import { OverlayLayerType, OverlayUploadDto } from '../../../core/models/overlay-upload.models';

// ── Z-order pane names (defined once, created lazily by the service) ──────────
const PANE_ORDER: Record<OverlayLayerType, string> = {
  AirspaceCTR:    'overlayAirspaceCTR',
  AirspaceOther:  'overlayAirspaceOther',
  ProceduresSID:  'overlayProcSID',
  ProceduresSTAR: 'overlayProcSTAR',
  RunwaysOverlay: 'overlayRunways',
  NavaidsOverlay: 'overlayNavaids',
  FixesOverlay:   'overlayFixes',
  GenericOverlay: 'overlayGeneric',
};

// z-indices between overlayPane (400) and markerPane (600)
const PANE_Z: Record<string, number> = {
  overlayAirspaceCTR:    420,
  overlayAirspaceOther:  430,
  overlayProcSID:        450,
  overlayProcSTAR:       455,
  overlayRunways:        470,
  overlayNavaids:        490,
  overlayFixes:          495,
  overlayGeneric:        460,
};

// ── Per-layer-type Leaflet style ──────────────────────────────────────────────

interface LayerStyle {
  color:       string;
  fillColor:   string;
  fillOpacity: number;
  weight:      number;
  opacity:     number;
  dashArray?:  string;
  radius?:     number;  // for point markers
}

const LAYER_STYLES: Record<OverlayLayerType, LayerStyle> = {
  RunwaysOverlay:  { color: '#475569', fillColor: '#94a3b8', fillOpacity: 0.30, weight: 2,   opacity: 0.9 },
  NavaidsOverlay:  { color: '#7c3aed', fillColor: '#8b5cf6', fillOpacity: 0.85, weight: 1.5, opacity: 1,   radius: 6 },
  FixesOverlay:    { color: '#0e7490', fillColor: '#06b6d4', fillOpacity: 0.85, weight: 1,   opacity: 1,   radius: 4 },
  ProceduresSID:   { color: '#15803d', fillColor: '#22c55e', fillOpacity: 0.15, weight: 2,   opacity: 0.8, dashArray: '6 3' },
  ProceduresSTAR:  { color: '#9a3412', fillColor: '#f97316', fillOpacity: 0.15, weight: 2,   opacity: 0.8, dashArray: '6 3' },
  AirspaceCTR:     { color: '#1d4ed8', fillColor: '#3b82f6', fillOpacity: 0.07, weight: 2,   opacity: 0.7, dashArray: '5 4' },
  AirspaceOther:   { color: '#7e22ce', fillColor: '#a855f7', fillOpacity: 0.06, weight: 1.5, opacity: 0.65, dashArray: '4 4' },
  GenericOverlay:  { color: '#374151', fillColor: '#9ca3af', fillOpacity: 0.15, weight: 1.5, opacity: 0.8 },
};

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Manages per-uploadId Leaflet LayerGroups for uploaded GeoJSON overlays.
 * Handles pane creation, z-ordering, styling, tooltips.
 */
@Injectable({ providedIn: 'root' })
export class OverlayRenderService {
  private map: L.Map | null = null;

  /** uploadId → Leaflet LayerGroup */
  private layers: Map<string, L.LayerGroup> = new Map();

  /** Attach the Leaflet map instance (called once from MapComponent.initMap) */
  attach(map: L.Map): void {
    this.map = map;
    this.layers.clear();   // those of the map of before went with it
    // Create all panes upfront
    for (const [paneName, zIndex] of Object.entries(PANE_Z)) {
      if (!map.getPane(paneName)) {
        const pane = map.createPane(paneName);
        pane.style.zIndex = String(zIndex);
        pane.style.pointerEvents = 'none';
      }
    }
  }

  /** Renders a GeoJSON overlay on the map for the given upload. */
  render(upload: OverlayUploadDto, geoJson: unknown): void {
    if (!this.map) return;

    // Remove any existing layer for this upload first
    this.remove(upload.id);

    const style  = LAYER_STYLES[upload.layerType];
    const pane   = PANE_ORDER[upload.layerType];
    const group  = L.layerGroup();

    L.geoJSON(geoJson as GeoJsonObject, {
      pane,
      style: () => ({
        color:       style.color,
        fillColor:   style.fillColor,
        fillOpacity: style.fillOpacity,
        weight:      style.weight,
        opacity:     style.opacity,
        dashArray:   style.dashArray,
      }),
      pointToLayer: (feature, latlng) => {
        return L.circleMarker(latlng, {
          pane,
          radius:      style.radius ?? 5,
          color:       style.color,
          fillColor:   style.fillColor,
          fillOpacity: style.fillOpacity,
          weight:      style.weight,
          opacity:     style.opacity,
        });
      },
      onEachFeature: (feature, layer) => {
        const p = feature.properties;
        if (!p) return;

        // Build a tooltip from common GeoJSON property names
        const label =
          p['name']    ?? p['ident']    ?? p['id']     ??
          p['Name']    ?? p['Ident']    ?? p['IDENT']  ??
          p['NAME']    ?? p['icao']     ?? p['ICAO']   ?? null;

        const extra: string[] = [];
        if (p['class']   ?? p['Class'])    extra.push(tr('Class: {0}', p['class'] ?? p['Class']));
        if (p['floor']   != null)          extra.push(`FL: ${p['floor']}–${p['ceiling'] ?? '?'}`);
        if (p['freq']    ?? p['frequency']) extra.push(tr('Freq: {0}', p['freq'] ?? p['frequency']));
        if (p['type']    ?? p['navType'])   extra.push(tr('Type: {0}', p['type'] ?? p['navType']));

        const tooltip = [
          label ? `<strong>${escapeHtml(String(label))}</strong>` : null,
          ...extra.map(e => `<span>${escapeHtml(e)}</span>`),
        ].filter(Boolean).join('<br>');

        if (tooltip) {
          layer.bindTooltip(tooltip, { sticky: true, opacity: 0.9 });
        }
      },
    }).addTo(group);

    group.addTo(this.map);
    this.layers.set(upload.id, group);
  }

  /** Removes the layer group for the given uploadId from the map. */
  remove(id: string): void {
    const group = this.layers.get(id);
    if (group) {
      group.remove();
      this.layers.delete(id);
    }
  }

  /** Removes all overlay layers from the map. */
  removeAll(): void {
    for (const id of [...this.layers.keys()]) {
      this.remove(id);
    }
  }

  /** Returns true if a layer is currently rendered for the given uploadId. */
  isRendered(id: string): boolean {
    return this.layers.has(id);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}




