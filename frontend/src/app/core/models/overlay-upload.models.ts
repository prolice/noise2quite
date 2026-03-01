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
  RunwaysOverlay:  'Runways',
  NavaidsOverlay:  'Navaids (VOR/DME/NDB/ILS)',
  FixesOverlay:    'Fixes / Waypoints',
  ProceduresSID:   'SID Procedures',
  ProceduresSTAR:  'STAR Procedures',
  AirspaceCTR:     'Airspace CTR',
  AirspaceOther:   'Airspace (TMA/CTA/ATZ/other)',
  GenericOverlay:  'Generic Overlay',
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

