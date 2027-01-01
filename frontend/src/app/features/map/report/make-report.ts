import type { jsPDF } from 'jspdf';
import { firstValueFrom } from 'rxjs';
import { tr } from '../../../core/i18n/i18n';
import { NoisePass, StationNoise } from '../../../core/models/geo-json.models';
import { ReportMap } from '../../../core/report/map-picture';
import { newSitePdf } from '../../../core/report/site-report';
import { ApiService } from '../../../core/services/api.service';
import { NoiseReport, ReportStation } from './noise-report';
import { addFormulaFonts, loudestPasses, writeReport } from './noise-report-pdf';
import { drawStationMap, stationMapData } from './station-map';

/** The PDF of a report already computed. Null when `stopped` says so meanwhile. */
export async function makePdf(
  api: ApiService, report: NoiseReport, parts: readonly StationNoise[], progress: (text: string) => void, stopped: () => boolean, airport?: string,
): Promise<jsPDF | null> {
  progress(tr('Drawing the map…'));
  const map = await loudestMap(api, report.station, loudestPasses(report.passes), airport);
  if (stopped()) return null;
  progress(tr('Writing the PDF…'));
  const pdf = await addFormulaFonts(await newSitePdf());
  await writeReport(pdf, report, parts, Date.now() / 1000, map);
  return stopped() ? null : pdf;
}

/** The loudest passes around the station. The report is made without it when the tracks or the map cannot be read. */
async function loudestMap(api: ApiService, station: ReportStation, ranked: NoisePass[], airport?: string): Promise<ReportMap | null> {
  if (!ranked.length) return null;
  try {
    const points = await firstValueFrom(api.getPoints(airport)), tracks = [];
    // A few minutes around each pass, one after the other: the server is small.
    for (const pass of ranked) {
      const utc = Math.floor(Date.parse(pass.loudestUtc) / 1000);
      tracks.push((await firstValueFrom(api.getHistoryTracks(utc - 240, utc + 240, airport))).tracks);
    }
    const others = points.features.filter(p => p.properties.enabled !== false).map(p => ({ id: p.properties.id, lat: p.geometry.coordinates[1], lon: p.geometry.coordinates[0] }));
    return await drawStationMap(stationMapData(station, others, ranked, tracks));
  } catch (error) {
    console.warn('[NoiseReport] no map', error);
    return null;
  }
}
