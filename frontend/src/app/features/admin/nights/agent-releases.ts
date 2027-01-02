import { Release } from '../../../core/releases/release.model';

/**
 * The versions of the night agent (backend/src/Noise2Quite.TrackAgent), the latest first. Its project file has
 * the same version (see releases.spec.ts). The date is that of the program; it only runs once deployed on Azure.
 */
export const AGENT_RELEASES: Release[] = [
  {
    version: '0.13.0-alpha', date: '2027-01-02', title: 'The speeds in the air',
    changes: [{ kind: 'new', text: 'Keeps the indicated and true airspeed and the Mach number that aircraft send, for the window of an aircraft. Days saved before do not have them, unless their flights are read again.' }],
  },
  {
    version: '0.12.0-alpha', date: '2027-01-01', title: 'The day that has just ended',
    changes: [
      { kind: 'new', text: 'With a key of adsb.lol, the flights and the noise of a day are there about an hour after midnight UTC, instead of after 04:30. The agent looks every five minutes at who flies around the first airport and those near it, then reads the trace of each aircraft.' },
      { kind: 'better', text: 'When something is missing, the daily archive is read as before, and the journal says why.' },
    ],
  },
  {
    version: '0.11.1-alpha', date: '2027-01-01', title: 'The day before too',
    changes: [{ kind: 'fixed', text: '"Read flights again" also reads the day before when it is not saved. A day in Belgium starts in the UTC day before: without it, the noise of the chosen day was not computed.' }],
  },
  {
    version: '0.11.0-alpha', date: '2027-01-01', title: 'This month and the last',
    changes: [
      { kind: 'better', text: 'Keeps the present month and the whole month before, instead of the last 31 days. The days already saved are given this longer time in the nights before they would be erased.' },
      { kind: 'new', text: 'Computes the noise of the stations and days chosen by an administrator, whatever their number.' },
    ],
  },
  {
    version: '0.10.2-alpha', date: '2027-01-01', title: 'The last day of the year',
    changes: [
      { kind: 'fixed', text: 'Finds the last day of a year when its archive is published with those of the next year, as in the last two years.' },
      { kind: 'better', text: 'The journal no longer ends with "Everything is there" when a day is still missing.' },
    ],
  },
  {
    version: '0.10.1-alpha', date: '2026-12-31', title: 'Two runways side by side',
    changes: [{ kind: 'fixed', text: 'The noise of a landing or a takeoff at an airport with two parallel runways is computed on the runway really used. The days of Liège saved before are to be computed again; those of Charleroi do not change.' }],
  },
  {
    version: '0.10.0-alpha', date: '2026-12-31', title: 'Several airports',
    changes: [
      { kind: 'new', text: 'Records every airport chosen in the page Airports, not only Charleroi. The archive of a day is downloaded once for all of them.' },
      { kind: 'better', text: 'An airport that fails, for example without weather reports, does not stop the others. The journal says which airport each step is about.' },
    ],
  },
  {
    version: '0.9.0-alpha', date: '2026-12-27', title: 'Thrust of an aircraft that gains speed',
    changes: [{ kind: 'fixed', text: 'The thrust of a climbing aircraft counts its acceleration. The past 30 days are computed again at every station, at the next run. Until this version runs, the site has no saved levels for the new model.' }],
  },
  {
    version: '0.8.0-alpha', date: '2026-12-27', title: 'Soft ground for landings',
    changes: [{ kind: 'new', text: 'Uses the share of soft ground set for the landings of a station. Until this version runs, a station with this setting has no past days saved. The other stations are not computed again.' }],
  },
  {
    version: '0.7.0-alpha', date: '2026-12-27', title: 'Better levels for light aircraft',
    changes: [{ kind: 'fixed', text: 'Light propeller aircraft, such as the PC-12 and the DA42, use the noise tables of the European directive. The past 30 days are computed again with them, at the next run.' }],
  },
  {
    version: '0.6.2-alpha', date: '2026-12-27', title: 'More aircraft known',
    changes: [{ kind: 'fixed', text: 'Uses the aircraft registry completed with Mictronics: an aircraft that was missing from it no longer gets the noise of an airliner. Days already computed keep their levels until they are computed again.' }],
  },
  {
    version: '0.6.1-alpha', date: '2026-12-25', title: 'It says its version',
    changes: [{ kind: 'new', text: 'Each run writes the version and the commit of the agent in its journal. This page shows them.' }],
  },
  {
    version: '0.6.0-alpha', date: '2026-12-25', title: 'Settings of each station',
    changes: [
      { kind: 'new',    text: 'Uses the advanced settings of each station: microphone height, soft ground, correction, level and duration of a pass.' },
      { kind: 'better', text: 'Default listening cone of 80° instead of 70°. The past days are computed again with it, at the next run.' },
    ],
  },
  {
    version: '0.5.0-alpha', date: '2026-12-25', title: 'Missing flights rebuilt',
    changes: [
      { kind: 'new',    text: 'Rebuilds, from the snapshots of the sky, the flights whose trace is not in the daily archive. Days saved before need "Read flights again".' },
      { kind: 'new',    text: 'Counts the aircraft that stay without a track, day by day.' },
    ],
  },
  {
    version: '0.4.0-alpha', date: '2026-12-24', title: 'Relief',
    changes: [{ kind: 'better', text: 'The noise uses the height of the ground at each station, instead of that of the airport everywhere.' }],
  },
  {
    version: '0.3.0-alpha', date: '2026-12-24', title: 'Runs on request',
    changes: [
      { kind: 'new',    text: 'Runs when an administrator asks: a day, a station, or only what is missing.' },
      { kind: 'new',    text: 'Writes a journal of each run, kept 90 days.' },
      { kind: 'new',    text: 'Links the noise of each day to its aircraft types, airlines, movements and hours.' },
    ],
  },
  {
    version: '0.2.0-alpha', date: '2026-12-24', title: 'Noise of the past days',
    changes: [{ kind: 'new', text: 'After the flights, computes the noise of each past day at every public station, with the code of the site.' }],
  },
  {
    version: '0.1.0-alpha', date: '2026-12-24', title: 'First flights',
    changes: [{ kind: 'new', text: 'Saves every day the flights around Charleroi and the weather reports (METAR).' }],
  },
];
