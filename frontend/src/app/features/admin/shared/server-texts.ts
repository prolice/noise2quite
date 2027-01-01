import { ACCESS_LEVEL_WORDS, tr } from '../../../core/i18n/i18n';

/**
 * What the server and the night agent say in English, and the administration shows: refusals of the API, names
 * of the permissions, journal of the runs. {0}, {1}… stand for the values. A sentence that is missing here is shown in English.
 */
export const SERVER_TEXTS: readonly string[] = [
  // Refusals of the API
  'The history is not configured on this server.', 'Give the settings.', 'Give stations that exist.',
  'The id of a public station has 1 to 32 letters, digits, - or _.', 'Give a name of 100 characters at most.', 'There is already a station {0}.',
  'Ask for a day that is over and still kept.', 'The cone half-angle must be between {0} and {1} degrees.', 'The cone length must be between 0 and {0} km.',
  'The microphone must be between 1.2 and 30 m above the ground.', 'The share of soft ground must be between 0 and 100 %.', 'The correction must be between -10 and 10 dB.',
  'The level of a pass must be between 35 and 80 dB(A).', 'The shortest pass must last between 1 and 60 seconds.', 'The share of soft ground for landings must be between 0 and 100 %.', 'This zone does not exist.',
  'Give the stop time as yyyy-MM-ddTHH:mm, in the time of the airport.', 'No campaign runs.', 'The stop time is already past.', 'A campaign lasts a year at most.',
  'Ask for 7 or 14 days, or for all those kept.', 'This day is not past, or no longer kept.', 'A run is already in progress or waiting. Try again when it has ended.',
  'Ask for past days that are still kept, and {0} days at most when the flights are read again.', 'Ask for {0} days at most.', 'No route is loaded for this airport.',
  'The site may not talk to the agent yet: the infrastructure has to be updated.', 'This setting does not exist.', 'There are not enough past days yet for a forecast.',
  'A block lasts 1, 2, 3, 4 or 6 hours.', 'Busy must start above calm.', 'It cannot need more days than it learns from.', '{0} must be between {1} and {2}.',
  'Ask for a period of {0} hours at most, in Unix seconds.', 'Ask for {0} minutes at most, in the past.', 'Ask for one day at most, in the past.', 'The history starts on {0}.', 'Sign in to go further back.',
  '{0} users matched the filter. Refine the search (by access level, status, or name) to fewer than {1} matches.', 'Give a number from 0 to {0}.',
  'System accounts cannot be disabled or locked.', 'System accounts cannot be deleted.', 'Turn off your own second step in My Account.', 'Failed to delete user: {0}',
  'An access level with this name already exists.', 'Access level not found.', 'Permission not found.', 'Unknown permission ID.', 'Invalid access level ID.',
  'This account or level is above yours.', 'You cannot give a permission that you do not have.', 'This is the last active super administrator.', 'The super administrator level keeps its permissions and its rank.',
  'The page of the publisher must be an https address.', 'A chart needs a short name: letters, digits, - and _.',
  // Airports
  'The departures of this file do not start at this airport: is it the file of another one?',
  'This airport is not on the site.', 'This airport is already on the site.', 'OpenStreetMap does not answer. Try again in a few minutes.', 'The answer of OpenStreetMap could not be read.', 'OpenStreetMap has no runway within 4 km of this position.', 'Read the coast of this airport first.', 'OpenStreetMap has no coast within 50 km of this position.', 'The coast of OpenStreetMap could not be closed around this airport.', 'The least altitude must be between 500 and 45,000 ft.', 'This airport comes with the application.', 'Close this airport first.', 'Delete its stations first.', 'Give the name of the airport, in 120 characters at most.', 'The city, the country or the IATA code is not valid.', 'The position of the airport is not valid.', 'The time zone is not known.', 'The elevation must be between -430 and 5000 m.', 'The height of the geoid must be between -110 and 90 m.', 'The radius must be between 10 and 300 km.', 'An airport has 12 runways at most.', 'A runway needs a name and a length between 200 and 7000 m.', 'A runway needs its two ends, near the airport.', 'The coordinates are not on the Earth.', 'The id of a public point has 1 to 32 letters, digits, - or _.', 'A point with id \'{0}\' already exists.', 'Give the four characters of the airport.', 'The first airport of the site stays open.',
  'This airport is not recorded at night: turn it on in the page Airports.', 'No airport to record: see the page Airports.', 'Airports: {0}.', '{0} has no station yet.',
  // Account statuses, access levels, permissions and their groups
  'Active', 'Disabled', 'Pending', 'Locked',
  'Unauthenticated / minimal access', 'Free registered user', 'Paid premium subscriber', 'Advanced user with extra features', 'Application administrator', 'Full system access',
  'Dashboard', 'VNP', 'Config', 'Data', 'Premium', 'Admin', 'Map', 'Developer',
  'View Dashboard', 'View VNPs', 'Create VNP', 'Edit VNP', 'Delete VNP', 'Manage Public VNPs', 'Keep VNPs After Session', 'Save Personal Config', 'Manage Shared Config', 'Export Data',
  'Access Premium Feature X', 'Check Routes Flown', 'Identify an Aircraft', 'View the Noise Forecast', 'View Admin Panel', 'Manage Users', 'Manage Roles', 'Manage Permissions',
  'View Map', 'View Airport Routes', 'Upload Overlay', 'Use Address Search', 'Debug Console & Overlay', 'Manage Airports',
  // Journal of the night agent
  'Every missing day.', 'Asked: {0} to {1}, what is missing.', 'Asked: {0} to {1}, flights and noise.', 'Asked: {0} to {1}, noise.',
  'Asked: {0} to {1}, what is missing of {2}.', 'Asked: {0} to {1}, flights and noise of {2}.', 'Asked: {0} to {1}, noise of {2}.', 'Ended with errors.', 'Everything is there.', 'Some days are still missing: the next run looks for them again.', 'The archive of {0} is not published.', '{0} failed; the next run tries again.',
  '{0}: {1} passages of {2} aircraft; {3} aircraft looked at, {4} without a trace: {5} passages rebuilt, {6} aircraft missing.',
  '{0}: {1} passages of {2} aircraft, from the API of adsb.lol; {3} aircraft missing.', '{0}: nobody looked at the sky for {1} minutes, so the archive is used.', '{0}: {1} traces to read, but only {2} requests left today at adsb.lol, so the archive is used.',
  '{0}: the API of adsb.lol did not answer ({1}), so the archive is used.', '{0}: {1} of {2} aircraft lack their flight in the API, so the archive is used.', '{0}: the weather of the evening is not there yet, so the archive is used.',
  '{0} has no heatmap: probably still being published.', 'Cut at {0} of {1} bytes, resuming ({2}).', 'The flights of {0} are not all saved.',
  '{0}: {1} station(s) computed.', '{0}: noise linked to the aircraft.', '{0} rebuilt, {1} aircraft without a track', '{0} rebuilt', '{0} aircraft without a track', 'The archive is not published.', 'The flights are not all saved.',
];

/** The sentences with values, longest first: the most precise one wins. */
const PATTERNS = SERVER_TEXTS.filter(t => t.includes('{0}')).sort((a, b) => b.length - a.length)
  .map(text => ({ text, find: new RegExp(`^${text.replace(/[.*+?^$()|[\]\\/]/g, '\\$&').replace(/\{\d\}/g, '(.+?)')}$`) }));

/** A sentence of the server in the language of the site. Lines of the journal keep their "[Noise]". */
export function fromServer(english: string): string;
export function fromServer(english: string | null | undefined): string | undefined;
export function fromServer(english: string | null | undefined): string | undefined {
  if (!english) return undefined;
  const [, tag, text] = /^(\[\w+\] )?([\s\S]*)$/.exec(english)!;
  if (SERVER_TEXTS.includes(text)) return (tag ?? '') + tr(text);
  for (const p of PATTERNS) { const m = p.find.exec(text); if (m) return (tag ?? '') + tr(p.text, ...m.slice(1)); }
  return english;
}

export const levelName = (name: string): string => tr(ACCESS_LEVEL_WORDS[name] ?? name);
