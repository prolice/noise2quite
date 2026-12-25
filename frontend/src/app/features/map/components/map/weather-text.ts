import { tr } from '../../../../core/i18n/i18n';

/** What the server says of the weather ("light rain, mist"), in the language of the visitor. */
export function weatherText(label: string): string {
  const said = label.split(', ').map(part => {
    const [, near, force, what] = /^(vicinity )?(light |heavy )?(.*)$/.exec(part)!;
    let text = tr(what);
    if (force) text = tr(force === 'light ' ? 'light {0}' : 'heavy {0}', text);
    return near ? tr('{0} in the vicinity', text) : text;
  }).join(', ');
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** Every word it can hold, so that the translations can be checked. */
export const WEATHER_WORDS = ['Overcast', 'Partly cloudy', 'Few clouds', 'Clear sky', 'rain', 'drizzle', 'snow', 'snow grains', 'ice pellets', 'hail', 'graupel',
  'rain showers', 'snow showers', 'hail showers', 'thunderstorm', 'thunderstorm with rain', 'shallow fog', 'fog patches', 'partial fog', 'freezing fog', 'mist', 'fog',
  'haze', 'sand', 'dust', 'smoke', 'freezing rain', 'freezing drizzle', 'squall', 'no significant weather'] as const;
