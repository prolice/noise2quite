import { Release } from './release.model';

/**
 * The versions of the site, the latest first: the first one is the version shown. Everybody reads them.
 * package.json has the same version (see releases.spec.ts).
 */
export const SITE_RELEASES: Release[] = [
  {
    version: '0.58.1-alpha', date: '2027-01-02', title: 'The window of a station, whole',
    changes: [{ kind: 'fixed', text: 'Window of a station: on a phone it was wider than the screen, and a name of a tab could be cut.' }],
  },
  {
    version: '0.58.0-alpha', date: '2027-01-02', title: 'Which altitude, which speed',
    changes: [
      { kind: 'new', text: 'Window of an aircraft, tab Position, Flight vector: every altitude of a past flight (above sea level, pressure altitude, altimeter on QNH, satellite) and every speed (ground, true, indicated, Mach), in two parts that open. True and indicated speed and Mach are there for the days recorded from now on.' },
      { kind: 'better', text: 'Return over land: the text says which altitude is compared, and gives the one above sea level too.' },
      { kind: 'fixed', text: 'The flight level beside a past aircraft on the map was worked out from its altitude above the sea. It is now that of its pressure altitude.' },
    ],
  },
  {
    version: '0.57.0-alpha', date: '2027-01-02', title: 'One night at a station',
    changes: [
      { kind: 'new', text: 'Window of a station, tab Night, for everybody: the last complete night from 23:00 to 07:00, with the aircraft heard, the loudest one, how many reach 60, 65 and 70 dB(A), and the longest time without aircraft. With an account, the nights before too.' },
      { kind: 'better', text: 'Tab Lden: what the WHO recommends for aircraft noise, beside the levels of the station.' },
    ],
  },
  {
    version: '0.56.0-alpha', date: '2027-01-02', title: 'The noise zones of Nice',
    changes: [
      { kind: 'new', text: 'Administrators: Nice, still in preparation, has its official noise zones too, on the map and in the window of an address. They are those of the noise exposure plan approved on 8 February 2005, with the levels of that plan: its zone D starts at 50 dB(A), that of Charleroi and Liège at 56.' },
    ],
  },
  {
    version: '0.55.0-alpha', date: '2027-01-02', title: 'The official noise zones',
    changes: [
      { kind: 'new', text: 'Noise zones, in View > On the map, for everybody. Charleroi and Liège: the zones A′ to D′ of the noise exposure plan, in its revision of October 2025, and the zones A to D of the long-term plan. Brussels has no such plan: the map shows the levels Lden computed for 2024, and the three zones of the Brussels Region with the most noise that one aircraft may make. The zone is read under the mouse.' },
      { kind: 'new', text: 'The window of an address says in which of these zones it is. This is found in your browser: the address is sent nowhere for it.' },
    ],
  },
  {
    version: '0.54.0-alpha', date: '2027-01-01', title: 'Yesterday, sooner',
    changes: [
      { kind: 'better', text: 'The site is ready to show the flights and the noise of the day before in the middle of the night, without waiting for the archive of the morning.' },
      { kind: 'better', text: 'Administrators, Night runs: one more run at 00:15 UTC, and the journal says whether the flights come from the fast source or from the archive.' },
    ],
  },
  {
    version: '0.53.0-alpha', date: '2027-01-01', title: 'This month and the last',
    changes: [
      { kind: 'better', text: 'The past goes back to the first day of last month, instead of 30 days: one whole calendar month is always there, with the present one.' },
      { kind: 'new', text: 'Administrators, Night runs > Noise: choose several days and several stations, or all of them, and compute their noise again in one go. Click the heads of the columns and of the rows, or draw over the cells.' },
    ],
  },
  {
    version: '0.52.0-alpha', date: '2027-01-01', title: 'How far, how high, how loud',
    changes: [
      { kind: 'new', text: 'Window of an address: choose an aircraft on the map, and see it cross the sky above the address, in the true directions and in the light of that hour. The window gives the noise that this aircraft alone makes there, how long until the loudest moment, its distance on the ground and in a straight line, its height, its angle above the horizon and where to look. Slide along the curve of the noise to see another moment of the pass, in the replay and in the tracks of a day. On the map a line joins the two, in the colour of the noise.' },
      { kind: 'new', text: 'Measure a distance, in View > On the map: click from point to point, and read each part, its direction and the total, in kilometres and nautical miles.' },
      { kind: 'better', text: 'The window of an address stays open while an aircraft or a station is chosen on the map.' },
    ],
  },
  {
    version: '0.51.0-alpha', date: '2027-01-01', title: 'Virtual noise terminals',
    changes: [
      { kind: 'new', text: 'Brussels has 32 virtual stations, VNT001 to VNT032, under the landing and departure routes, and on both sides of the two busiest departures.' },
      { kind: 'better', text: 'The stations of Charleroi are now VNT101 to VNT119 and those of Liège VNT201 to VNT217, each at a new address less than 100 m from the former one. The last two digits are the same as before. Their levels of the past days are calculated again at the new place.' },
      { kind: 'better', text: 'Administrators: the settings of a station follow it under its new number, and the comparison with the sound level meters still works: the meter 104 is compared with VNT104.' },
    ],
  },
  {
    version: '0.50.0-alpha', date: '2027-01-01', title: 'The report of the returns over land',
    changes: [{ kind: 'new', text: 'Administrators: at an airport by the sea with a least altitude for the return over land, the page Route check makes a PDF report of these returns for the days chosen: how many were too low, where on the coast, when, by route, airline and aircraft, and the list of the low ones.' }],
  },
  {
    version: '0.49.0-alpha', date: '2027-01-01', title: 'Where they fly low',
    changes: [
      { kind: 'new', text: 'Flight density, in View > On the map, for everybody: where aircraft fly under 10,000 ft over the last 1, 7 or 30 days, in colours from few to many, for the whole day or the night only. The number of flights a day is read under the mouse.' },
      { kind: 'better', text: 'Map: everything is drawn in one fixed order. The distances written at both ends of the noise footprint are above the aircraft, the stations and the tracks; the names of the routes are above the routes and the runways; the noise footprint is above the airspace and under the lines; an aircraft is always above a station.' },
      { kind: 'better', text: 'Windows: the one opened or touched last is above the others. The zoom buttons no longer cover a window, and the address search is in front while it is open.' },
      { kind: 'fixed', text: 'Noise forecast: the wind was drawn behind the map.' },
      { kind: 'fixed', text: 'Noise footprint: the words “ahead” and “behind” were in English in every language.' },
    ],
  },
  {
    version: '0.48.0-alpha', date: '2027-01-01', title: 'Nice in preparation',
    changes: [
      { kind: 'new', text: 'Administrators: Nice Côte d’Azur (LFMN) is in preparation, with its runways, stands, radio beacons and airspace from the French aeronautical publication (SIA, 24 December 2026).' },
      { kind: 'new', text: 'Route check, at Nice: departures that go out to sea must be at 6,000 ft or higher when they come back over land. Those that are lower are listed, with their altitude at the coast, in the page, the table to download and the report.' },
      { kind: 'new', text: 'The same is said in the window of a past flight, for the accounts that see the detected route.' },
      { kind: 'new', text: 'Administrators: any airport by the sea can have this check, in the step Optional of the page Airports. It is off until it is chosen; the coast is read in OpenStreetMap and shown on the map, and the least altitude can be changed there.' },
      { kind: 'new', text: 'Tracks of a past day, at an airport with this check: a point on the coast for each return over land, in orange when it was too low, with its altitude under the mouse. A button keeps the low ones only.' },
      { kind: 'fixed', text: 'Report of the route check: in French, Dutch and German, departures were called approaches and their runway was missing in the table of the routes.' },
    ],
  },
  {
    version: '0.47.0-alpha', date: '2027-01-01', title: 'The noise at your address',
    changes: [
      { kind: 'new', text: 'Map: the address search is open to everybody, without an account. The window of an address gives the last recorded day there: aircraft overhead, aircraft heard, the loudest one, and the levels Lden and Lnight in dB(A).' },
      { kind: 'new', text: 'From the same window, a free PDF report of that day at the address, with the same graphs, formulas and limits as the report of a station. The address is not saved.' },
    ],
  },
  {
    version: '0.46.0-alpha', date: '2027-01-01', title: 'The route that holds the flight',
    changes: [
      { kind: 'better', text: 'Route check: a flight is given the route whose corridor holds the largest share of the miles it flew, and none when that is under 30 %. The share is shown in the aircraft window and in the administration.' },
      { kind: 'fixed', text: 'Route check: an aircraft that turned back soon after takeoff could be listed under a route in the opposite direction.' },
    ],
  },
  {
    version: '0.45.1-alpha', date: '2027-01-01', title: 'The runway of a landing',
    changes: [{ kind: 'fixed', text: 'Route check: a landing is compared with the approach of the runway it came down on. At Brussels, about one in a hundred was compared with the one of the runway beside it, or with none.' }],
  },
  {
    version: '0.45.0-alpha', date: '2027-01-01', title: 'Runways and airspace of Brussels',
    changes: [
      { kind: 'new', text: 'Brussels (EBBR): its three runways, its radio beacons and its airspace can be shown on the map, from the official publication of 24 December 2026.' },
      { kind: 'better', text: 'Welcome page: every airport has a card of the same size, with all its runways.' },
      { kind: 'fixed', text: 'Welcome page: the last day available is a whole day. It could be a day of which only the first hour was saved.' },
      { kind: 'fixed', text: 'Route check: a departure is compared only with the routes of the runway it left. At an airport with runways side by side, it could be compared with those of the other one and be marked outside its corridor by mistake.' },
    ],
  },
  {
    version: '0.44.0-alpha', date: '2027-01-01', title: 'Late at the source, or here?',
    changes: [{ kind: 'new', text: 'Administrators: in Night runs, a day that adsb.lol has not published yet has its own sign (⏳, violet), with the time of the last look. The amber sign stays for what is not processed on our side.' }],
  },
  {
    version: '0.43.0-alpha', date: '2026-12-31', title: 'Routes loaded from the page Airports',
    changes: [{ kind: 'new', text: 'Administrators: the published routes of an airport are loaded with a button of the page Airports, step Optional. A file whose departures start at another airport is refused.' }],
  },
  {
    version: '0.42.1-alpha', date: '2026-12-31', title: 'Two runways side by side',
    changes: [{ kind: 'fixed', text: 'At an airport with two parallel runways, such as Liège, the estimated end of a landing and start of a takeoff are on the runway really used. About half of them were on the other one.' }],
  },
  {
    version: '0.42.0-alpha', date: '2026-12-31', title: 'Runways and airspace of Liège',
    changes: [
      { kind: 'new', text: 'Liège (EBLG): its two runways, its radio beacons and its airspace can be shown on the map, from the official publication of 24 December 2026.' },
      { kind: 'better', text: 'A departure route published for two runways side by side is shown for each of them.' },
    ],
  },
  {
    version: '0.41.0-alpha', date: '2026-12-31', title: 'Always the right airport',
    changes: [
      { kind: 'new', text: 'Administrators: every page says at its top, in yellow, which airport it is about, and changes it there. The pages that are the same for all airports say so.' },
      { kind: 'better', text: 'Administrators: the journal of the night runs names the airport of each request, and so do the questions asked before something is removed from the measures or the route charts.' },
    ],
  },
  {
    version: '0.40.0-alpha', date: '2026-12-31', title: 'Stations of Liège',
    changes: [{ kind: 'new', text: 'Liège (EBLG) has 17 virtual stations, at the places of the sound level meters of its airport.' }],
  },
  {
    version: '0.39.0-alpha', date: '2026-12-31', title: 'Adding an airport',
    changes: [
      { kind: 'new', text: 'Administrators: the new page Airports adds an airport in five steps, without changing the program: its sheet, its runways and stands read in OpenStreetMap, its stations placed on the map, what is optional, then a list of what visitors will find.' },
      { kind: 'new', text: 'Administrators: a new airport stays in preparation, seen by administrators only, until it is opened. It can be closed again.' },
      { kind: 'new', text: 'Administrators: each airport has the choice of being recorded every night or not.' },
      { kind: 'better', text: 'The runways of an airport added this way are drawn on the map, flat and in 3D.' },
    ],
  },
  {
    version: '0.38.0-alpha', date: '2026-12-31', title: 'Ready for several airports',
    changes: [
      { kind: 'better', text: 'The site is no longer tied to one airport. Each visitor has their own choice, on the first page or in the first menu of the map, and nobody else is concerned. Charleroi is the only one for now.' },
      { kind: 'better', text: 'The address of the map says which airport it shows: a link opens the same one for the person who receives it.' },
      { kind: 'better', text: 'What is not known of an airport is not shown.' },
      { kind: 'better', text: 'Administrators: changing the airport for everybody from the map is gone. It is replaced by the choice of each visitor.' },
    ],
  },
  {
    version: '0.37.0-alpha', date: '2026-12-30', title: 'Forecast and aircraft on the map',
    changes: [
      { kind: 'new', text: 'Premium accounts: the new menu Explore of the map opens "Noise forecast" and "Which aircraft was that?" in their own windows, over the map. Their pages are still there.' },
      { kind: 'new', text: 'Noise forecast: a moving picture of the hours chosen, with the aircraft expected, the wind and the light of the day. On the map, a halo on each station, the wind and the runway in use. A button plays the whole day.' },
      { kind: 'new', text: 'Which aircraft was that: the place can be chosen on the map, and the answer is a film. The sky above you with the way of each aircraft, and the same aircraft on the map with its distance.' },
      { kind: 'new', text: 'Administrators: two new pages, Forecast and Which aircraft, to set how each one works. Every change is tried at once on the past days, beside the settings in use, before it is saved.' },
      { kind: 'new', text: 'Administrators: all the pages of the administration are now in French, Dutch and German too, with the dates and figures written the way of each language.' },
      { kind: 'better', text: 'Noise forecast: weeks with the wind on one side only no longer teach a wrong link between the wind and the runway.' },
      { kind: 'fixed', text: 'Map: inside a window, the wheel, a drag or a double click no longer move or zoom the map behind it.' },
    ],
  },
  {
    version: '0.36.0-alpha', date: '2026-12-30', title: 'Noise forecast',
    changes: [
      { kind: 'new', text: 'Premium accounts: a forecast for today and tomorrow. For each station and each three hours it says calm, medium or busy, about how many aircraft, and whether they should be takeoffs or landings, from the usual traffic and the wind expected. It is in the View menu of the map.' },
      { kind: 'new', text: 'The same page puts the forecasts of the last days beside what the stations heard, and says how often they were right.' },
    ],
  },
  {
    version: '0.35.0-alpha', date: '2026-12-30', title: 'Which aircraft was that?',
    changes: [
      { kind: 'new', text: 'Premium accounts: a page that finds the aircraft you heard. Give an address, or your position, and a time: it lists the aircraft that flew there, with their distance, height and computed level, and opens the replay at that moment. It is in the View menu of the map.' },
      { kind: 'new', text: 'The same page counts the aircraft that fly over an address during the last 7 or 30 days, by hour, by height and by day. Your address is not saved.' },
    ],
  },
  {
    version: '0.34.0-alpha', date: '2026-12-30', title: 'Sessions of 12 hours',
    changes: [
      { kind: 'better', text: 'You stay signed in for 12 hours after each sign-in, then the site asks for it again. Until now, a session that was used every week never ended. The map stays open when a session ends.' },
    ],
  },
  {
    version: '0.33.1-alpha', date: '2026-12-30', title: 'Sign-in on a new device',
    changes: [
      { kind: 'fixed', text: 'On a new device where the language of your profile is not the one of the browser, the site stayed on the sign-in page although you were signed in. It now opens the map in your language.' },
    ],
  },
  {
    version: '0.33.0-alpha', date: '2026-12-30', title: 'A second step to sign in',
    changes: [
      { kind: 'new', text: 'My Account: a second step can be turned on for the sign-in. After your password, or Google, Facebook or X, the site asks for a code from an application on your phone. Ten recovery codes serve if you lose it.' },
      { kind: 'new', text: 'Administrators: the second step is required. Without it, the map stays open but the administration does not. In the page of a user, it can be turned off for somebody who lost their phone.' },
    ],
  },
  {
    version: '0.32.0-alpha', date: '2026-12-30', title: 'Your data',
    changes: [
      { kind: 'new', text: 'A page about privacy: what this site keeps about you, why, for how long, and your rights. It is at the bottom of the home page and in the View menu of the map.' },
      { kind: 'new', text: 'My Account: you can delete your account yourself. Your profile, settings, points and linked sign-ins are erased at once.' },
    ],
  },
  {
    version: '0.31.0-alpha', date: '2026-12-30', title: 'Sign in with Google, Facebook or X',
    changes: [
      { kind: 'fixed', text: 'Sign-in and registration pages: the buttons of Google, Facebook and X have their real logos, and are shown only when the service can be used.' },
    ],
  },
  {
    version: '0.30.0-alpha', date: '2026-12-30', title: 'Safer accounts',
    changes: [
      { kind: 'better', text: 'A new password has 12 characters or more and is not one that is easy to guess. Capitals and digits are no longer asked for. The passwords in use stay valid.' },
      { kind: 'better', text: 'After five wrong passwords, only the connection they came from has to wait 15 minutes: nobody can lock your account any more by trying passwords.' },
      { kind: 'better', text: 'Administrators: the list of the accounts asks for the permission Manage Users, and a permission taken from a level stops at once for all its members.' },
    ],
  },
  {
    version: '0.29.0-alpha', date: '2026-12-27', title: 'How reliable the levels are',
    changes: [{ kind: 'new', text: 'Results of the first validity tests, against class 1 measuring stations in real conditions: 79 % of 1,457 aircraft passes calculated within 3 dB. They are in “How reliable are the levels?”, in the documentation and in the PDF report of a station.' }],
  },
  {
    version: '0.28.0-alpha', date: '2026-12-27', title: 'Light aircraft left out of the route check',
    changes: [
      { kind: 'better', text: 'Aircraft under 10 t (maximum takeoff weight) are no longer compared with the published routes. When the weight is not known, the type and the size of the aircraft decide. They stay on the map and in the noise levels.' },
      { kind: 'better', text: 'Administrators: the page Route check and the daily check give the number of light aircraft left out. The days already judged keep their figures until they are judged again, in Night runs, tab Routes.' },
    ],
  },
  {
    version: '0.27.0-alpha', date: '2026-12-27', title: 'Louder just after takeoff',
    changes: [
      { kind: 'fixed', text: 'An aircraft that gains speed while it climbs needs more thrust: the model now counts it. Takeoffs are louder under the first kilometres of the climb, by about 2 dB on average at Jumet (station 107), and by about 1 dB further away. Landings do not change.' },
      { kind: 'better', text: 'The past 30 days are computed again with it by the night agent 0.9.0-alpha. Older days keep the levels of the previous model and are no longer shown with the new ones.' },
    ],
  },
  {
    version: '0.26.0-alpha', date: '2026-12-27', title: 'The zone of a station',
    changes: [
      { kind: 'new', text: 'Administrators, page Stations: the zone of a station (near and beside the runway, near and on the axis, far) is worked out from the runways, or chosen in a list. Beside a runway, a setting is suggested: it can be tried on a past day before it is saved. The zone alone changes no level.' },
      { kind: 'new', text: 'Administrators, page Stations: the share of soft ground can be set for landings alone. The other aircraft keep their own.' },
    ],
  },
  {
    version: '0.25.0-alpha', date: '2026-12-27', title: 'Better levels for light aircraft',
    changes: [
      { kind: 'fixed', text: 'Light propeller aircraft now use the noise tables of the European directive, those of a common aircraft of their class when they have none of their own. Against one day of measurements, landings of the PC-12 were 3.5 dB too low and are now within 1 dB on average; those of the DA42 were 11 dB too low and are now 2 dB too high.' },
      { kind: 'better', text: 'The past 30 days are computed again with these levels by the night agent. Until then, the pages of a past day may take longer to open.' },
    ],
  },
  {
    version: '0.24.0-alpha', date: '2026-12-27', title: 'More aircraft are recognised',
    changes: [
      { kind: 'better', text: 'Window of an aircraft: recent aircraft that were "not in the registry" now have their registration and type. The registry is completed with the Mictronics aircraft database, updated every week: 18,000 aircraft more, and 2,200 addresses that now belong to another aircraft are corrected. Their airline stays empty: that database does not give it.' },
      { kind: 'better', text: 'The type of an aircraft still missing, asked while it flies, is now remembered for six months instead of being lost at each restart of the server.' },
    ],
  },
  {
    version: '0.23.0-alpha', date: '2026-12-27', title: 'The takeoff weight of the aircraft',
    changes: [
      { kind: 'new', text: 'Window of an aircraft, Aircraft tab: the maximum takeoff weight (MTOW) of its type, in tonnes. It is the highest one among the noise certificates of the type; a given aircraft may be certified for less.' },
    ],
  },
  {
    version: '0.22.0-alpha', date: '2026-12-27', title: 'Replay only the flights you selected',
    changes: [
      { kind: 'new', text: 'Tracks of a day: a click on a flight also tells where and when it was the closest to the place clicked. Its window gives the time, the altitude and the speed there, and the Position tab the coordinates, as in the replay. A dot marks the point on the track.' },
      { kind: 'new', text: 'A replay asked from the tracks plays only the flights that were shown there: your selection, and nothing else. The noise of the stations then counts these aircraft only. The bar says so, and "Play all flights" brings the others back.' },
      { kind: 'new', text: 'Replay: while it plays, a time without any aircraft is skipped, and it goes on where the next one comes in. The bar says what was skipped; "Skip empty times" turns this off.' },
      { kind: 'better', text: 'Replay: the top bar shows the time of the replay, in UTC and at the airport, instead of the time now, which could be taken for it.' },
    ],
  },
  {
    version: '0.21.0-alpha', date: '2026-12-27', title: 'The airport report, in your language and with maps',
    changes: [
      { kind: 'new', text: 'Airport noise report of the administration (PDF): it now has the look of the site and is written in the language you chose, like the report of a station.' },
      { kind: 'new', text: 'It shows the Lden of every station on a map, and on a second map the tracks of the ten loudest flights, each with its number in the table.' },
      { kind: 'fixed', text: 'In German, the passes of aircraft are called "Vorbeiflüge" everywhere; "Überflug" is kept for an aircraft that crosses the area without landing.' },
    ],
  },
  {
    version: '0.20.0-alpha', date: '2026-12-26', title: 'The station report, in your language and with a map',
    changes: [
      { kind: 'new', text: 'Noise report of a station (PDF): it now has the look of the site and is written in the language you chose, English, French, Dutch or German, formulas and method included. The list of references stays in the language of each document.' },
      { kind: 'new', text: 'The report shows on a map the station, the area it listens to and the tracks of the ten loudest passes, with the place where each aircraft was at its loudest and its number in the table.' },
    ],
  },
  {
    version: '0.19.0-alpha', date: '2026-12-26', title: 'A report of the route check',
    changes: [
      { kind: 'new', text: 'Administration, Route check: a day can be downloaded as a PDF report, beside the CSV file. It has the look of the site and is written in the language chosen for the site (English, French, Dutch or German).' },
      { kind: 'new', text: 'The report shows on a map where each flight left its corridor: the corridors, the tracks, what was flown outside in red, and a numbered point for each crossing, the same number as in the table of deviations. It also gives the figures of the day, the flights by hour and by route, what could not be judged and why, and how flights are judged.' },
    ],
  },
  {
    version: '0.18.0-alpha', date: '2026-12-26', title: 'Where a flight left its corridor',
    changes: [
      { kind: 'new', text: 'Tracks of a day, for the accounts that handed in the official charts: a red point marks the exact place where a flight went through the wall, the floor or the ceiling of its corridor. What it flew outside is drawn in red, and a ring marks where it came back inside.' },
      { kind: 'new', text: 'Airport menu: the departure and approach corridors can be shown one route at a time.' },
      { kind: 'fixed', text: 'A departure whose route turns back sharply flies over its point and turns wide after it, as its chart says: it was judged as if it cut the corner, and flights that flew it normally were counted as deviations. The kept days are judged again.' },
      { kind: 'better', text: 'In a turn, the distance of a flight to its route is now measured to the nearest point of the route: the limit that is judged is exactly the wall that is drawn. Departure corridors are drawn over their whole route.' },
      { kind: 'new', text: 'A click on the red point draws the corridor of the route and says which limit was crossed (north, east, south or west wall, floor or ceiling), when, at what height and distance along the route, the width of the corridor there, how far the flight went beyond and for how long.' },
    ],
  },
  {
    version: '0.17.0-alpha', date: '2026-12-26', title: 'Daily route check',
    changes: [
      { kind: 'new', text: 'Each past day is now judged against the published routes by itself, once its flights are saved, and the verdicts are kept for a year. The map and the aircraft window read them: a day, once judged, stays as it was judged.' },
      { kind: 'new', text: 'Administration, Night runs: a tab "Routes" shows each day (judged or not, with which rules, how many deviations), what the last look did, and lets days be judged again.' },
      { kind: 'better', text: 'Tracks of a day and aircraft window: the route flown and its verdict come at once for a past day, instead of being computed at each visit.' },
    ],
  },
  {
    version: '0.16.0-alpha', date: '2026-12-26', title: 'Corridors on the map, flights picked by route',
    changes: [
      { kind: 'new', text: 'Airport layers, for the accounts that handed in the official charts: two layers, "Departure corridors" and "Approach corridors", each in its own colour, draw the corridor in which a flight is taken to follow its route.' },
      { kind: 'new', text: '3D view: the same corridors stand as volumes of light, from the least climb to the ceiling of the check for a departure, around the 3° slope for an approach, with a line every 1,000 ft and every mile.' },
      { kind: 'new', text: 'Tracks of a day, same accounts: the flights can be picked by detected route and by verdict (route followed, deviation, not assessable, no route flown), and coloured by verdict.' },
      { kind: 'better', text: 'A Premium account that has not handed in the charts yet is told where to do it. Whether a flight followed its route is shown, and asked from the server, only once the charts are handed in.' },
    ],
  },
  {
    version: '0.15.0-alpha', date: '2026-12-26', title: 'The routes flown, checked flight by flight',
    changes: [
      { kind: 'new', text: 'Every archived departure and arrival is compared with the published routes: it is given the route it is nearest to, then followed inside a corridor around it. Leaving the corridor for 10 seconds or more is a deviation: a fact, not a fault.' },
      { kind: 'new', text: 'Replay and past days, for the accounts that handed in the official charts: the window of an aircraft shows the route detected, how near the flight stayed, how sure that is, and whether it left the corridor.' },
      { kind: 'new', text: 'Administration, new tab "Route check": the day at a glance, each deviation in words, what could not be judged and why, figures per route, hour, operator and type, and one flight position by position.' },
    ],
  },
  {
    version: '0.14.1-alpha', date: '2026-12-26', title: 'Noise analysis: a measure with a hole is no longer compared',
    changes: [
      { kind: 'fixed', text: 'When a meter sends nothing for 4 seconds or more near the maximum of a pass, the pass is marked "measure incomplete": the level shown is the highest received (≥), and its gap is not counted in the summary.' },
    ],
  },
  {
    version: '0.14.0-alpha', date: '2026-12-26', title: 'Opening the check of the routes flown',
    changes: [
      { kind: 'new', text: 'Profile, Premium accounts and above: a card "Routes flown" lists the official charts of the airport with a link to each at its publisher. Handing them in, exactly as downloaded, opens the coming check of how the flights follow the published routes.' },
      { kind: 'new', text: 'The files are only compared with the charts in force and are not kept: a receipt is (which chart, when). A new version of a chart is asked for again.' },
      { kind: 'new', text: 'Administration, new tab "Route charts": which charts are asked for, where they are downloaded, and how many accounts handed them in.' },
    ],
  },
  {
    version: '0.13.0-alpha', date: '2026-12-26', title: 'A console to compare measured and computed noise',
    changes: [
      { kind: 'new', text: 'Administration, new tab "Noise analysis": the level of a real sound level meter and the level computed at the same place on one time axis, to zoom in down to the second.' },
      { kind: 'new', text: 'Every aircraft that entered the listening zone of the station is listed; picking one shows it in both curves, with a mark where it enters the zone and one where it leaves.' },
      { kind: 'new', text: 'For each aircraft: computed and measured maximum, their gap, and whether the meter really heard it above the local noise. The list can be downloaded.' },
    ],
  },
  {
    version: '0.12.0-alpha', date: '2026-12-26', title: 'A welcome page and a guide for everyone',
    changes: [
      { kind: 'new',    text: 'The site now opens on a welcome page: what it does, the airport to look at (Charleroi for now), and three ways to look at a day.' },
      { kind: 'new',    text: 'A guide in five short pages, each with a drawing to play with: from the radio signal to the decibels, the route of an aircraft, how sound travels, the weather, and the noise of an airport in figures.' },
      { kind: 'new',    text: 'Airport noise in figures: LAmax, SEL, LAeq, Lden and Lnight, the share of people highly annoyed or kept from sleeping (Directive (EU) 2020/367), and the zones of the Walloon noise exposure plan.' },
      { kind: 'better', text: 'The name of the site, on the map, leads to the welcome page; the menu of the map and the documentation lead to the guide.' },
    ],
  },
  {
    version: '0.11.0-alpha', date: '2026-12-25', title: 'Measuring campaigns with a stop time',
    changes: [
      { kind: 'new',    text: 'Administration, Measures: a campaign has a stop date and time, in the time of the airport. It can be changed while the campaign runs, the campaign can be stopped at once, and a new one is started from the same place.' },
      { kind: 'better', text: 'Outside a campaign nothing is kept and the collectors stop listening by themselves; the time between two campaigns no longer counts as missing measures.' },
    ],
  },
  {
    version: '0.10.0-alpha', date: '2026-12-25', title: 'Following the real sound level meters',
    changes: [
      { kind: 'new',    text: 'Administration: a Measures tab follows the levels recorded from the official sound level meters of the airport, second by second: whether they still arrive, what was received from each meter, its day and each of its hours, the weather at the mast, and the programs that collect them.' },
      { kind: 'new',    text: 'These measured levels are kept by meter and by day, as the reference the virtual stations will be compared with. Only administrators see them.' },
    ],
  },
  {
    version: '0.9.0-alpha', date: '2026-12-25', title: 'The airport on the map, and the legal references',
    changes: [
      { kind: 'new',    text: 'Airport layers, in 2D and in 3D: runway and its axis, radio beacons with the signs of aeronautical charts, and controlled airspace. Advanced accounts also see the named points, the departure routes (SID), the arrival routes (STAR) and the approaches.' },
      { kind: 'new',    text: 'An Airport menu and a window to manage these layers: switches, list of every item with a button to find it on the map, runway filter, legend, strength and sources.' },
      { kind: 'new',    text: 'Documentation: a chapter on what the airport layers show, and a chapter with every European, Walloon and technical text and every data source the site relies on.' },
    ],
  },
  {
    version: '0.8.1-alpha', date: '2026-12-25', title: 'The report is back, and a full review',
    changes: [
      { kind: 'fixed',  text: 'The PDF report of a station without settings of its own could not be made.' },
      { kind: 'fixed',  text: 'The window of a station follows the day chosen: its History tab no longer stays on the day it was opened on.' },
      { kind: 'fixed',  text: 'The 3D view no longer freezes when the day is not loaded yet.' },
      { kind: 'fixed',  text: 'Escape on a help bubble closes the bubble, not the window behind it.' },
      { kind: 'fixed',  text: 'Account: a refused change now says why, and saving the profile no longer brings back an older language.' },
      { kind: 'fixed',  text: 'The number of passes is given with the level from which the station counts them, and flight times marked UTC are in UTC.' },
      { kind: 'fixed',  text: 'The site works in a browser that blocks all cookies, and the help marks in browsers without bubbles.' },
      { kind: 'better', text: 'A lower access level or a right taken away signs the person out at once, everywhere.' },
      { kind: 'better', text: 'A whole review of the code: twenty-five smaller corrections on the server and the site.' },
    ],
  },
  {
    version: '0.8.0-alpha', date: '2026-12-25', title: 'In your language',
    changes: [
      { kind: 'new',    text: 'The site speaks French, Dutch, German and English: the language of your browser, or the one you choose in the top bar.' },
      { kind: 'new',    text: 'How reliable the levels are, told at the first visit. The View menu opens it again.' },
      { kind: 'new',    text: 'Documentation, from the View menu or the "?" of each window: how the noise is calculated, with drawings to play with.' },
      { kind: 'new',    text: 'Table of the levels at the stations, from the Stations menu: what the map shows, as a list.' },
      { kind: 'better', text: 'Easier to read and to use with the keyboard or a screen reader: darker colours of the levels, larger buttons, windows that keep the focus.' },
    ],
  },
  {
    version: '0.7.0-alpha', date: '2026-12-25', title: 'Name that flight',
    changes: [
      { kind: 'new',    text: 'Pass the mouse over a track to read which flight it is: in Tracks, in 3D, and in Replay with "Full tracks".' },
      { kind: 'new',    text: 'Select flights: draw a circle on the map, beside the rectangle, the square and the free shape.' },
      { kind: 'new',    text: 'Version of the site and what changed in it, from the View menu.' },
      { kind: 'better', text: 'Whole day in 3D: click a track to choose its flight.' },
    ],
  },
  {
    version: '0.6.0-alpha', date: '2026-12-25', title: 'Find a station',
    changes: [
      { kind: 'new',    text: 'Find a noise station on the map, from the Stations menu or the noise of an aircraft: the map flies to it and lights it, in 2D and 3D.' },
      { kind: 'new',    text: 'Drop-down menus over the whole top bar, also on small screens.' },
      { kind: 'new',    text: 'Every floating window closes, and the View menu opens it again.' },
      { kind: 'new',    text: 'The window of an aircraft lists the stations that it triggered.' },
      { kind: 'new',    text: 'Dark, light and gray looks for any base map.' },
      { kind: 'better', text: 'Stations listen in a cone of 80° instead of 70°.' },
      { kind: 'fixed',  text: 'Flights missing from the daily archive are rebuilt from the positions received, when there are enough of them.' },
      { kind: 'fixed',  text: 'The setting that hides the stations had no effect.' },
    ],
  },
  {
    version: '0.5.0-alpha', date: '2026-12-25', title: 'The map in 3D',
    changes: [
      { kind: 'new',    text: 'The map in 3D, with relief, aerial photos and buildings.' },
      { kind: 'new',    text: 'Five cameras, among them the cockpit and the view from the ground at any address.' },
      { kind: 'new',    text: 'Noise laid on the relief, altitude curtains and station columns.' },
      { kind: 'new',    text: 'Real light, recorded weather, and a whole day in motion.' },
      { kind: 'new',    text: 'Real shapes and airline colours for the Boeing 737 and Airbus A320 families.' },
      { kind: 'better', text: 'The calculation uses the height of the ground at each station.' },
    ],
  },
  {
    version: '0.4.0-alpha', date: '2026-12-24', title: 'Labels, pins and faster maps',
    changes: [
      { kind: 'new',    text: 'A label beside every aircraft: callsign, flight level and heading.' },
      { kind: 'new',    text: 'Windows of aircraft and stations can be pinned to the screen.' },
      { kind: 'better', text: 'Pieces of map already seen stay in the browser.' },
      { kind: 'better', text: 'Sessions are shared between tabs, and end when the password changes.' },
    ],
  },
  {
    version: '0.3.0-alpha', date: '2026-12-24', title: 'Noise, in detail',
    changes: [
      { kind: 'new',    text: 'Select flights by airline, type, time, altitude and zones of the map.' },
      { kind: 'new',    text: 'Noise of a station second by second, with Lden, passes and statistics, and its PDF report.' },
      { kind: 'new',    text: 'Lden of the past days, computed every morning.' },
      { kind: 'new',    text: 'Your own noise points, private; temporary with a free account.' },
      { kind: 'new',    text: 'Address search.' },
    ],
  },
  {
    version: '0.2.0-alpha', date: '2026-12-24', title: 'The past flights of Charleroi',
    changes: [
      { kind: 'new',    text: 'Tracks: every flight of a past day, with filters.' },
      { kind: 'new',    text: 'Replay: the flights again, with the noise at each station and the weather of that moment.' },
    ],
  },
];

export const SITE_VERSION = SITE_RELEASES[0].version;
