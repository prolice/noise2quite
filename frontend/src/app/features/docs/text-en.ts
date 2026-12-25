import { DocsText } from './docs-text';

export const DOCS_EN: DocsText = {
  title: 'Understand the noise of aircraft',
  lead: 'How this site calculates the noise, what its figures mean, and how far to trust them.',
  lead2: 'Each dot is a place on the ground. The sound reaches it later when it is farther.',
  fly: 'You are the pilot: move over the landscape.', pause: 'Pause', play: 'Play',
  back: 'To the map', contents: 'Chapters', search: 'Search the documentation', nothing: 'Nothing found.',
  example: 'Example with a Boeing 737-800, from the table of the European directive only: no weather, no effect of the ground. It is not the level at a real place.',
  replay: 'Open the replay', tracks: 'Open the tracks', method: 'The full review of the model (in French)',
  chapters: {
    start: {
      title: 'Getting around', lead: 'The map plays real flights again and shows, at each station on the ground, the noise that they made.',
      points: [
        ['Replay', 'A past day plays again, at the speed you choose. Click an aircraft or a station to open its window.'],
        ['Tracks', 'All the flights of a day at once. Keep those of an airline, a type, a time, an altitude, or those that cross a zone you draw.'],
        ['3D', 'The same flights above the relief. Several cameras, among them the cockpit and the view from the ground at an address.'],
        ['Windows', 'Move them by their header; a double click puts them back. The View menu opens again those you closed. The pin 📌 keeps the window of an aircraft or a station on the screen.'],
        ['Keyboard', 'The arrows go through the menus. Tab goes from station to station, Enter opens one, Escape closes.'],
      ],
      note: 'The flights of a day arrive the next morning. An account goes back 30 days.',
    },
    calculation: {
      title: 'From the aircraft to the level', lead: 'No microphone anywhere. Five steps lead from a radio message to a figure on the map.',
      points: [
        ['The aircraft says where it is', 'It sends its position by radio (ADS-B). Volunteers on the ground receive it and share it.'],
        ['The track is cleaned', 'Impossible positions are removed. When the last part is missing, it is estimated up to the runway and an assumed stand.'],
        ['The type gives the noise', 'Tables of the European directive tell how loud a type is, for each thrust and distance. The thrust is estimated from the way it flies.'],
        ['The sound travels', 'It weakens with distance. The air absorbs part of it, depending on the temperature and humidity of the airport, and so does the ground. It takes about 3 seconds per kilometre.'],
        ['The station adds up', 'The levels of all the aircraft heard at the same moment are added, in energy. Nothing else is counted: no road, no wind, no voice.'],
      ],
      note: 'The smoothed tracks are for the eye. The noise always comes from the positions received and their estimated ends.',
    },
    levels: {
      title: 'Reading decibels', lead: 'Decibels do not add up like metres. Two aircraft of 60 dB together make 63, not 120.',
      points: [
        ['dB(A)', 'Decibels weighted the way the ear hears: less for the very low and very high sounds.'],
        ['3 dB more', 'Twice the sound energy: two identical aircraft instead of one. The ear hardly notices less than that.'],
        ['10 dB more', 'Ten times the energy, and a sound that seems about twice as loud.'],
        ['LAmax', 'The highest level while an aircraft passes. The figure on the map is the level at the moment shown.'],
      ],
      note: 'The limits of 45, 60 and 75 are those of this map, not legal ones. A dash is not silence: no aircraft was heard, or there is no data.',
    },
    cone: {
      title: 'The listening cone', lead: 'A station only counts the aircraft in its part of the sky: a cone, open 80° on each side of the vertical and 5 km long by default.',
      points: [
        ['What it does', 'It chooses which aircraft count. It never changes the level of an aircraft that is inside.'],
        ['Why a cone', 'Near the horizon, houses, trees and other noises would hide the aircraft from a real microphone.'],
        ['Some differ', 'The window of a station shows the angle and the length of its own cone.'],
      ],
    },
    lden: {
      title: 'Day, evening and night', lead: 'The Lden sums up whole days in one figure. The evening counts 5 dB more and the night 10 dB more, because noise disturbs more then.',
      points: [
        ['Day, 7 to 19 h', 'Each pass counts once.'],
        ['Evening, 19 to 23 h', 'Each pass counts as three in the day.'],
        ['Night, 23 to 7 h', 'Each pass counts as ten in the day.'],
        ['A whole year', 'The official Lden covers a year. With fewer days, the site says how many it has. Hours without data are left out, not counted as silent.'],
      ],
    },
    stations: {
      title: 'Stations, and your own points', lead: 'The stations of the airport are the same for everybody. You can add the place where you live.',
      points: [
        ['Find a station', 'The Stations menu lists them and flies to the one you choose. Its table gives all the levels in figures and in words.'],
        ['Your own point', 'Sign in, open Tools then Sensors, and place it on the map. Only you and the administrators see it. The window says how many you may have.'],
        ['Temporary point', 'With some accounts, the point disappears when you sign out, or an hour after you close the site.'],
        ['Report', 'The window of a station makes a PDF for the period you choose: levels, passes, formulas and limits. It is in English.'],
      ],
    },
    reliability: {
      title: 'How far to trust them', lead: 'Around this airport, we do not know yet how accurate the levels are: they have not been compared with its official sound level meters.',
      points: [
        ['62 types', 'have their own tables in the European directive.'],
        ['29 types', 'borrow those of a similar aircraft. Typical error: 1 to 2 dB.'],
        ['The others', 'start from their noise certificate, and can be up to 5 dB too low.'],
        ['Not included', 'Wind, buildings, roads, and at the airport reverse thrust, taxiing and engine tests. Nor aircraft that do not send their position.'],
      ],
      note: 'These are not official values. They replace neither a measurement nor the noise map of the authorities. Do not read anything into a difference of 1 dB.',
    },
    words: {
      title: 'Words', lead: 'The short forms used on the site.',
      points: [
        ['ADS-B', 'The radio message in which an aircraft gives its position, altitude and speed.'],
        ['FL', 'Flight level: altitude in hundreds of feet, at a standard pressure. FL055 is about 5,500 ft, or 1,700 m.'],
        ['ft, kt', 'Foot: 0.305 m. Knot: 1.852 km/h.'],
        ['LAmax', 'Highest level during a pass, in dB(A).'],
        ['Lden', 'Average level of day, evening and night, with 5 dB more in the evening and 10 at night.'],
        ['Leq', 'Constant level that would bring the same sound energy as the real noise over the same time.'],
        ['METAR', 'Weather report of an airport, usually every half hour.'],
        ['QNH', 'Air pressure brought to sea level. Pilots set their altimeter with it.'],
        ['UTC, Z', 'Universal time: one hour behind Belgium in winter, two in summer.'],
        ['VFR, MVFR, IFR, LIFR', 'Weather for flying, from good to very poor visibility or clouds.'],
      ],
    },
  },
  scale: ['Quiet', 'Moderate', 'Loud', 'Intense'],
  sum: { count: 'Aircraft of 60 dB(A) at the same time', result: 'Together:', one: 'One aircraft alone.', more: '{0} aircraft: {1} dB more than one alone.' },
  lab: { height: 'Height of the aircraft', side: 'Distance to the side', departure: 'Take-off', arrival: 'Landing', distance: 'Between the aircraft and the station', delay: 'The sound takes', heard: 'Counted', outside: 'Not counted',
    angle: 'Too low over the horizon: outside the cone.', far: 'Farther than 5 km: outside the cone.', drawing: 'Side view of the cone, with the aircraft and the station' },
  day: { day: 'Day', evening: 'Evening', night: 'Night', result: 'Lden of this day:', none: 'No aircraft', say: 'All the night flights count as much as {0} flights in the day.', dial: 'The 24 hours of the day, with one mark for each flight', example: 'Example where every flight brings the same sound energy, 85 dB(A) brought back to one second (SEL). Real flights differ.' },
  gap: { title: 'Compared with measurements made elsewhere, for the Boeing 737-800', departures: 'Average of 19 take-offs', arrivals: 'Average landing', low: 'calculated too low', high: 'calculated too high' },
};
