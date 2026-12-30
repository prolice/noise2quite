import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PrivacyText } from './privacy-text';
import { PRIVACY_DE } from './text-de';
import { PRIVACY_EN } from './text-en';
import { PRIVACY_FR } from './text-fr';
import { PRIVACY_NL } from './text-nl';

const numbers = (text: string) => (text.match(/\d+/g) ?? []).sort().join(' ');
const texts = (t: PrivacyText) => t.parts.flatMap(p => [p[0], ...p[1]]);

describe('page about privacy', () => {
  it.each([['French', PRIVACY_FR], ['Dutch', PRIVACY_NL], ['German', PRIVACY_DE]])('says as much in %s as in English, with the same figures', (_, here) => {
    expect(here.parts.map(p => p[1].length)).toEqual(PRIVACY_EN.parts.map(p => p[1].length));
    expect(texts(here).map(numbers)).toEqual(texts(PRIVACY_EN).map(numbers));
  });

  it('gives the durations that the server applies', () => {
    const settings = readFileSync('../backend/src/Noise2Quite.Api/appsettings.json', 'utf8');
    const infra    = readFileSync('../infra/main.bicep', 'utf8');
    const said     = texts(PRIVACY_EN).join(' ');
    expect(said).toContain(`${/"RefreshTokenExpirationDays": (\d+)/.exec(settings)![1]} days after its last use`);
    const copies = +/daysAfterCreationGreaterThan: (\d+)/.exec(infra)![1] + +/deleteRetentionPolicy: \{[^}]*days: (\d+)/.exec(infra)![1];
    expect(said).toContain(`after ${copies} days at most`);
  });
});
