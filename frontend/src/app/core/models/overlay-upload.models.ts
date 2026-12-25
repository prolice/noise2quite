import { tr } from '../i18n/i18n';

// ─── Overlay layer types (must match backend OverlayLayerType enum) ──────────

export type OverlayLayerType =
  | 'RunwaysOverlay'
  | 'NavaidsOverlay'
  | 'FixesOverlay'
  | 'ProceduresSID'
  | 'ProceduresSTAR'
  | 'AirspaceCTR'
  | 'AirspaceOther'
  | 'GenericOverlay';

export const OVERLAY_LAYER_TYPES: OverlayLayerType[] = [
  'RunwaysOverlay',
  'NavaidsOverlay',
  'FixesOverlay',
  'ProceduresSID',
  'ProceduresSTAR',
  'AirspaceCTR',
  'AirspaceOther',
  'GenericOverlay',
];

export const OVERLAY_LAYER_LABELS: Record<OverlayLayerType, string> = {
  RunwaysOverlay:  tr('Runways'),
  NavaidsOverlay:  tr('Navaids (VOR/DME/NDB/ILS)'),
  FixesOverlay:    tr('Fixes / Waypoints'),
  ProceduresSID:   tr('SID Procedures'),
  ProceduresSTAR:  tr('STAR Procedures'),
  AirspaceCTR:     tr('Airspace CTR'),
  AirspaceOther:   tr('Airspace (TMA/CTA/ATZ/other)'),
  GenericOverlay:  tr('Generic Overlay'),
};

// ─── DTOs ─────────────────────────────────────────────────────────────────────

export interface OverlayUploadDto {
  id:               string;
  layerType:        OverlayLayerType;
  icao:             string | null;
  originalFileName: string;
  storedFileName:   string;
  featureCount:     number;
  geometryTypes:    string[];
  createdAtUtc:     string;   // ISO string
  enabled:          boolean;
}

export interface UploadProgress {
  state: 'idle' | 'uploading' | 'success' | 'error';
  error?: string;
}

