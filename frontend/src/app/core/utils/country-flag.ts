/**
 * Converts a country name (as returned by OpenSky, e.g. "Belgium") to
 * an emoji flag (e.g. "🇧🇪").
 *
 * Strategy:
 *   1. Look up the name in a curated map → ISO-2 code.
 *   2. Convert the two-letter code to a pair of Regional Indicator Symbols
 *      (Unicode range 0x1F1E6–0x1F1FF).  Every modern OS renders these as flags.
 *   3. Return empty string when the country is unknown – caller can omit the flag.
 */

// ── ISO-2 lookup by country name ──────────────────────────────────────────────
// Coverage: all countries that commonly appear in OpenSky data over Europe +
// a broad set of worldwide entries.
const NAME_TO_ISO2: Record<string, string> = {
  'Afghanistan': 'AF', 'Albania': 'AL', 'Algeria': 'DZ', 'Andorra': 'AD',
  'Angola': 'AO', 'Argentina': 'AR', 'Armenia': 'AM', 'Australia': 'AU',
  'Austria': 'AT', 'Azerbaijan': 'AZ', 'Bahrain': 'BH', 'Bangladesh': 'BD',
  'Belarus': 'BY', 'Belgium': 'BE', 'Bolivia': 'BO', 'Bosnia and Herzegovina': 'BA',
  'Brazil': 'BR', 'Bulgaria': 'BG', 'Canada': 'CA', 'Chile': 'CL',
  'China': 'CN', 'Colombia': 'CO', 'Croatia': 'HR', 'Cuba': 'CU',
  'Cyprus': 'CY', 'Czech Republic': 'CZ', 'Czechia': 'CZ', 'Denmark': 'DK',
  'Ecuador': 'EC', 'Egypt': 'EG', 'Estonia': 'EE', 'Ethiopia': 'ET',
  'Finland': 'FI', 'France': 'FR', 'Georgia': 'GE', 'Germany': 'DE',
  'Ghana': 'GH', 'Greece': 'GR', 'Hungary': 'HU', 'Iceland': 'IS',
  'India': 'IN', 'Indonesia': 'ID', 'Iran': 'IR', 'Iraq': 'IQ',
  'Ireland': 'IE', 'Israel': 'IL', 'Italy': 'IT', 'Japan': 'JP',
  'Jordan': 'JO', 'Kazakhstan': 'KZ', 'Kenya': 'KE', 'Kuwait': 'KW',
  'Latvia': 'LV', 'Lebanon': 'LB', 'Libya': 'LY', 'Liechtenstein': 'LI',
  'Lithuania': 'LT', 'Luxembourg': 'LU', 'Malaysia': 'MY', 'Malta': 'MT',
  'Mexico': 'MX', 'Moldova': 'MD', 'Monaco': 'MC', 'Montenegro': 'ME',
  'Morocco': 'MA', 'Netherlands': 'NL', 'New Zealand': 'NZ', 'Nigeria': 'NG',
  'North Macedonia': 'MK', 'Norway': 'NO', 'Oman': 'OM', 'Pakistan': 'PK',
  'Palestine': 'PS', 'Panama': 'PA', 'Peru': 'PE', 'Philippines': 'PH',
  'Poland': 'PL', 'Portugal': 'PT', 'Qatar': 'QA', 'Romania': 'RO',
  'Russia': 'RU', 'Saudi Arabia': 'SA', 'Serbia': 'RS', 'Singapore': 'SG',
  'Slovakia': 'SK', 'Slovenia': 'SI', 'Somalia': 'SO', 'South Africa': 'ZA',
  'South Korea': 'KR', 'Spain': 'ES', 'Sudan': 'SD', 'Sweden': 'SE',
  'Switzerland': 'CH', 'Syria': 'SY', 'Taiwan': 'TW', 'Thailand': 'TH',
  'Tunisia': 'TN', 'Turkey': 'TR', 'Türkiye': 'TR', 'Ukraine': 'UA',
  'United Arab Emirates': 'AE', 'United Kingdom': 'GB', 'United States': 'US',
  'Uruguay': 'UY', 'Uzbekistan': 'UZ', 'Venezuela': 'VE', 'Vietnam': 'VN',
  'Yemen': 'YE',
};

/**
 * Returns the emoji flag for a country name, or an empty string if unknown.
 * @example  countryFlag('Belgium')  →  '🇧🇪'
 * @example  countryFlag('Unknown')  →  ''
 */
export function countryFlag(name: string | null | undefined): string {
  if (!name) return '';

  const iso = NAME_TO_ISO2[name];
  if (!iso) return '';

  // Regional Indicator Symbol base: 'A' = 0x1F1E6
  const base = 0x1F1E6 - 'A'.charCodeAt(0);
  return String.fromCodePoint(
    base + iso.charCodeAt(0),
    base + iso.charCodeAt(1)
  );
}

/**
 * Returns a backend-proxied flag image URL for a country name, or null if unknown.
 *
 * Calls GET /api/countries/{country}/flag  (our own backend, not flagcdn directly).
 * The backend proxies flagcdn.com and caches the result server-side.
 *
 * @param apiBaseUrl  e.g. "http://localhost:5100" – from environment.apiBaseUrl
 */
export function getFlagImageUrl(
  name:       string | null | undefined,
  apiBaseUrl: string
): string | null {
  if (!name) return null;
  // Only generate a URL if we know the country is in our map
  // (avoids pointless 404 requests for unknown names)
  if (!NAME_TO_ISO2[name]) return null;
  return `${apiBaseUrl}/api/countries/${encodeURIComponent(name)}/flag`;
}

