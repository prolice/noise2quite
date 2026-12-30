import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LEVEL_WORDS } from '../../features/map/components/station-table/station-table.component';
import { WEATHER_WORDS, weatherText } from '../../features/map/components/map/weather-text';
import { AGENT_RELEASES } from '../../features/admin/nights/agent-releases';
import { DE_ADMIN } from '../../features/admin/i18n/de';
import { FR_ADMIN } from '../../features/admin/i18n/fr';
import { NL_ADMIN } from '../../features/admin/i18n/nl';
import { SERVER_TEXTS } from '../../features/admin/shared/server-texts';
import { DE } from './de';
import { FR } from './fr';
import { ACCESS_LEVEL_WORDS, preferredLanguage, readLanguage, tr, useLanguage } from './i18n';
import { NL } from './nl';
import { rawTexts } from './raw-texts';
import { usedTexts } from './used-texts';

function filesOf(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(e => e.isDirectory() ? filesOf(join(folder, e.name))
    : /\.(ts|html)$/.test(e.name) && !e.name.endsWith('.spec.ts') ? [join(folder, e.name)] : []);
}
const values = (text: string) => (text.match(/\{\d\}/g) ?? []).sort().join();

describe('translations', () => {
  const used = new Set<string>([...WEATHER_WORDS, ...Object.values(LEVEL_WORDS), ...Object.values(ACCESS_LEVEL_WORDS)]);
  const admin = new Set<string>([...SERVER_TEXTS, ...AGENT_RELEASES.flatMap(r => [r.title, ...r.changes.map(c => c.text)])]);
  const files = filesOf('src').map(f => ({ f, source: readFileSync(f, 'utf8'), admin: f.includes(join('features', 'admin')) }));
  for (const { f, source, admin: inAdmin } of files) for (const text of usedTexts(f, source)) (inAdmin ? admin : used).add(text);

  it.each([['French', FR, FR_ADMIN], ['Dutch', NL, NL_ADMIN], ['German', DE, DE_ADMIN]])('has every text in %s, and none that is not used', (_, texts, more) => {
    expect(used.size).toBeGreaterThan(700);
    expect([...used].filter(text => !texts[text])).toEqual([]);
    expect(Object.keys(texts).filter(text => !used.has(text) && !admin.has(text))).toEqual([]);
    expect(Object.entries({ ...texts, ...more }).filter(([english, text]) => values(english) !== values(text))).toEqual([]);
  });

  it.each([['French', FR, FR_ADMIN], ['Dutch', NL, NL_ADMIN], ['German', DE, DE_ADMIN]])('has the whole administration in %s, in its own file unless the site says it too', (_, texts, more) => {
    expect(admin.size).toBeGreaterThan(1200);
    expect([...admin].filter(text => !texts[text] && !more[text])).toEqual([]);
    expect(Object.keys(more).filter(text => !admin.has(text) || texts[text])).toEqual([]);
  });

  it('leaves no English word in the pages of the administration', () => {
    expect(files.filter(x => x.admin).flatMap(x => rawTexts(x.f, x.source).map(text => `${x.f}: ${text}`))).toEqual([]);
  });
});

it('puts no number written for reading in a field: with a comma, a number field stays empty', () => {
  const wrong = filesOf('src').filter(f => /\[(value|ngModel|min|max)\]="[^"]*\|\s*(number|percent)/.test(readFileSync(f, 'utf8')));
  expect(wrong).toEqual([]);
});

describe('language', () => {
  afterEach(() => { localStorage.clear(); useLanguage('en', {}); });

  it('is the one chosen, else the first of the browser that the site speaks, else English', () => {
    expect(preferredLanguage(['es-ES', 'nl-BE', 'fr'])).toBe('nl');
    expect(preferredLanguage(['es-ES'])).toBe('en');
    localStorage.setItem('n2q.language', 'de');
    expect(preferredLanguage(['nl-BE'])).toBe('de');
    expect([' FR-be', 'english', null, 'xx'].map(readLanguage)).toEqual(['fr', 'en', null, null]);
  });

  it('puts the values in the text, and falls back on English without the context', () => {
    useLanguage('fr', FR);
    expect(tr('{0} of {1} days computed', 0, 7)).toBe('0 jours calculés sur 7');
    expect(tr('Not translated|here')).toBe('Not translated');
    expect(document.documentElement.lang).toBe('fr');
  });

  it('says the weather of the server', () => {
    expect(weatherText('vicinity light rain, mist')).toBe('Light rain in the vicinity, mist');
    useLanguage('fr', FR);
    expect(weatherText('light rain, mist')).toBe('Pluie (faible), brume');
    expect(weatherText('Clear sky')).toBe('Ciel dégagé');
  });
});
