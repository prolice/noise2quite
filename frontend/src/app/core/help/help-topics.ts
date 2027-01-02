import { tr } from '../i18n/i18n';

/** The chapters of the documentation, in their order (see features/docs/docs-text.ts). */
export const CHAPTERS = ['start', 'calculation', 'levels', 'cone', 'lden', 'stations', 'airport', 'reliability', 'references', 'words'] as const;
export type Chapter = typeof CHAPTERS[number];

export interface HelpTopic { title: string; text: string; chapter: Chapter }

/** What the "?" of each window says: two sentences, then the chapter that says more. */
export const HELP = {
  legend:   { chapter: 'levels',      title: tr('Colours and decibels'),  text: tr('Each colour is a range of levels in dB(A), at the moment shown. 3 dB more is twice the sound energy.') },
  table:    { chapter: 'levels',      title: tr('A level, or a dash'),    text: tr('The same figures as on the map. A dash does not mean silence: no aircraft was heard, or there is no data.') },
  notice:   { chapter: 'calculation', title: tr('A station without a microphone'), text: tr('The noise is calculated from the position and the type of each aircraft, then added up at the station.') },
  weather:  { chapter: 'calculation', title: tr('Why the weather?'),      text: tr('The air absorbs more or less sound with its temperature and its humidity. Both come from this report of the airport.') },
  replay:   { chapter: 'start',       title: tr('Playing a day again'),   text: tr('Drag the slider or type a time. The bars show how many aircraft were flying, so where the busy hours are.') },
  tracks:   { chapter: 'start',       title: tr('All the flights of a day'), text: tr('Each line is a flight. Click one to know more about it, or choose which ones to show with “Select flights”.') },
  filter:   { chapter: 'start',       title: tr('Choosing flights'),      text: tr('Draw a zone to keep only the flights that cross it, then add an altitude, a time or an airline. All the criteria apply together.') },
  aircraft: { chapter: 'calculation', title: tr('From this aircraft to the noise'), text: tr('Its type tells how loud it is, its position how far. The Noise tab lists the stations that heard it.') },
  station:  { chapter: 'cone',        title: tr('What a station hears'),  text: tr('Only the aircraft inside its listening cone count. The angle and the length of the cone are written beside.') },
  lden:     { chapter: 'lden',        title: tr('What is the Lden?'),     text: tr('An average over whole days in which the evening counts 5 dB more, and the night 10 dB more.') },
  night:    { chapter: 'lden',        title: tr('One night, from 23:00 to 07:00'), text: tr('An aircraft counts at its loudest second. The night level of the Lden is that of a calendar day, from 0:00 to 7:00 and from 23:00 to midnight: it can differ.') },
  points:   { chapter: 'stations',    title: tr('Your own points'),       text: tr('Put a point where you live to have its noise calculated. Only you and the administrators see it.') },
  aero:     { chapter: 'airport',     title: tr('The airport behind the noise'), text: tr('Runways, radio beacons and the routes published for departures and arrivals. Aircraft spread around these lines: they are not a promise.') },
  scene:    { chapter: 'start',       title: tr('The 3D view'),           text: tr('The same flights above the relief. Choose what is drawn here, and the camera in the bar above.') },
} satisfies Record<string, HelpTopic>;
export type HelpId = keyof typeof HELP;
