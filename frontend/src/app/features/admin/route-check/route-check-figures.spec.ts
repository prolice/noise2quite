import { CorridorSettings, RouteCheckFlight, RouteExcursion } from '../../../core/models/route-check.models';
import { bins, byHour, byRoute, confidenceOf, explain, followedShare, groups, median, operatorOf, routeName, severity, tally, ticks, toCsv, whyAssigned } from './route-check-figures';

const settings = {
  halfWidthNm: 1, marginNm: .15, minSeconds: 10, ceilingFt: 5000, approachNm: 6, gapSeconds: 20, gapShare: .25, floorFtPerNm: 200, slopeDeg: 3,
  assignNm: 30, sameRouteNm: .15, skipNm: .25, minPositions: 5, startHalfWidthNm: .25, splay: .15, coneDeg: 3, coneBaseNm: .08,
} as CorridorSettings;
const stay = (over: Partial<RouteExcursion> = {}): RouteExcursion =>
  ({ vertical: false, kept: true, fromUtc: 100, toUtc: 140, seconds: 40, fromNm: 2.8, toNm: 4, max: 2.1, over: .95, side: 1, heightFt: 4200, lat: 50, lon: 4, ...over });
const flight = (over: Partial<RouteCheckFlight> = {}): RouteCheckFlight => ({
  id: '1_abc', icao24: 'abc', callsign: 'TST12A ', aircraftType: 'B738', kind: 'Departure', startUtc: 1798182000, endUtc: 1798182600, verdict: 'Followed', reason: null,
  route: 'ALFA 1A', runway: '27', benefitOfDoubt: false,
  assignment: { route: 'ALFA 1A', runway: '27', offsetNm: .04, confidence: .9, same: [], next: 'BRAVO 2B', nextOffsetNm: 2.4, trackNm: 24, positions: 130 },
  sampleCount: 200, firstHeightFt: 600, lastHeightFt: 12000, judged: 66, meanOffsetNm: .02, gapShare: 0, candidates: [], excursions: [], gaps: [], path: null, positions: null, track: null, ...over,
});

describe('route check figures', () => {
  it('names a route with the ones that cannot be told from it', () => {
    expect(routeName(null)).toBe('—');
    expect(routeName({ route: 'ALFA 1A', same: [] })).toBe('ALFA 1A');
    expect(routeName({ route: 'ALFA 1A', same: ['BRAVO 2B', 'CHARLIE 3C'] })).toBe('ALFA 1A or BRAVO 2B (+1)');
    expect(routeName({ route: 'ALFA 1A', same: ['BRAVO 2B', 'CHARLIE 3C'] }, 3)).toBe('ALFA 1A or BRAVO 2B or CHARLIE 3C');
    expect([.9, .6, .59, .3, .1].map(confidenceOf)).toEqual(['high', 'high', 'medium', 'medium', 'low']);
  });

  it('gives the share of the flight inside the corridor, when the day has it', () => {
    expect(whyAssigned({ ...flight().assignment!, share: .874 }, settings)).toContain('87 % of the miles compared are inside its corridor');
    const none = flight({ verdict: 'NoRoute', reason: 'off-routes', assignment: null, candidates: [{ id: 'A', runway: '27', meanOffsetNm: 1, positions: 9, trackOffsetNm: 2, trackPositions: 9, trackNm: 3, share: .12 }] });
    expect(explain(none, settings)[0]).toContain('no corridor holds more than 12 %');
  });

  it('says what the assignment rests on', () => {
    const text = whyAssigned({ ...flight().assignment!, same: ['CHARLIE 3C'] }, settings);
    expect(text).toContain('24.0 NM recorded');
    expect(text).toContain('0.04 NM from its axis');
    expect(text).toContain('One other route follows the same line');
    expect(text).toContain('BRAVO 2B, is 2.40 NM away');
    expect(whyAssigned({ ...flight().assignment!, next: null, nextOffsetNm: null }, settings)).toContain('No other route of this kind is within reach.');
  });

  it('explains a flight that followed its route', () => {
    expect(explain(flight(), settings)).toEqual(['Stayed inside the corridor from the runway up to 5,000 ft: 66 positions, 0.02 NM from the axis on average.']);
    expect(explain(flight({ kind: 'Arrival' }), settings)[0]).toContain('on the last 6 NM before the threshold');
    expect(explain(flight({ benefitOfDoubt: true, route: 'CHARLIE 3C' }), settings)[1]).toContain('stayed inside CHARLIE 3C');
  });

  it('explains each stay outside, and says which were too short to count', () => {
    const lines = explain(flight({ verdict: 'Deviated', excursions: [stay(), stay({ vertical: true, max: 280, over: 180, side: -1, seconds: 52 }), stay({ kept: false, seconds: 4 })] }), settings);
    expect(lines[0]).toBe('Left the corridor to the right 2.8 NM after the runway and stayed outside for 40 s: up to 2.10 NM from the axis at 4,200 ft, 0.95 NM beyond the limit.');
    expect(lines[1]).toContain('Climbed under the floor of 200 ft per NM');
    expect(lines[2]).toBe('1 shorter stay outside (under 10 s) was not counted.');
    expect(explain(flight({ kind: 'Arrival', verdict: 'Deviated', excursions: [stay({ vertical: true, side: 1, max: 400, over: 250, seconds: 100 })] }), settings)[0])
      .toBe('Above the 3° slope from 2.8 NM before the threshold, for 1 min 40 s: up to 400 ft off, 250 ft beyond the tolerance.');
  });

  it('explains why a flight was not judged', () => {
    const why = (over: Partial<RouteCheckFlight>) => explain(flight({ verdict: 'NoRoute', assignment: null, ...over }), settings)[0];
    expect(why({ reason: 'rebuilt', verdict: 'NotAssessable' })).toContain('scattered positions');
    expect(why({ reason: 'not-in-reach', firstHeightFt: 6200 })).toContain('the track starts at 6,200 ft');
    expect(why({ reason: 'not-in-reach', kind: 'Arrival', lastHeightFt: 2900 })).toContain('the track ends at 2,900 ft');
    expect(why({ reason: 'off-routes', candidates: [{ id: 'ALFA 1A', runway: '27', meanOffsetNm: 5, positions: 40, trackOffsetNm: 4.94, trackPositions: 46, trackNm: 2 }] })).toContain('4.9 NM from the nearest one');
    expect(why({ reason: 'no-route', kind: 'Arrival' })).toBe('No approach is loaded for this airport.');
    expect(why({ reason: 'holes', verdict: 'NotAssessable', gapShare: .32, gaps: [{ fromUtc: 1, toUtc: 59, fromNm: 2, toNm: 5 }] })).toContain('32 % of the stretch judged has no position (1 hole over 20 s), more than the 25 % accepted.');
  });

  it('counts verdicts, and the share followed among the flights judged', () => {
    const list = [flight(), flight(), flight({ verdict: 'Deviated' }), flight({ verdict: 'NotAssessable' }), flight({ verdict: 'NoRoute' })];
    expect(tally(list)).toEqual({ total: 5, Followed: 2, Deviated: 1, NotAssessable: 1, NoRoute: 1 });
    expect(followedShare(tally(list))).toBeCloseTo(2 / 3);
    expect(followedShare(tally([flight({ verdict: 'NoRoute' })]))).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('orders deviations by how far beyond the limit, a mile for a thousand feet', () => {
    expect(severity(flight())).toBe(0);
    expect(severity(flight({ excursions: [stay({ over: .4 }), stay({ vertical: true, over: 900 }), stay({ over: 3, kept: false })] }))).toBe(.9);
  });

  it('groups by route, operator and hour', () => {
    const list = [flight(), flight({ verdict: 'Deviated', meanOffsetNm: .5 }), flight({ callsign: 'OOABC', assignment: { ...flight().assignment!, route: 'BRAVO 2B', confidence: .2 } }), flight({ assignment: null, verdict: 'NoRoute', callsign: null })];
    const routes = byRoute(list);
    expect(routes.map(r => [r.name, r.total, r.Deviated])).toEqual([['ALFA 1A', 2, 1], ['BRAVO 2B', 1, 0]]);
    expect(routes[0].note).toBe('Departure · runway 27');
    expect(routes[0].offsetNm).toBeCloseTo(.26);
    expect(routes[1].confidence).toBeCloseTo(.2);
    expect(list.map(operatorOf)).toEqual(['TST', 'TST', null, null]);
    expect(groups(list, operatorOf).map(r => [r.name, r.total])).toEqual([['TST', 2]]);
    // 1798182000 is 25 Dec 2026, 07:00 UTC: 08:00 in Brussels.
    const hours = byHour(list, 'Europe/Brussels');
    expect(hours[8].total).toBe(4);
    expect(hours.reduce((sum, h) => sum + h.total, 0)).toBe(4);
  });

  it('bins and ticks', () => {
    expect(bins([0, .04, .05, .3, 9], .05, 4).map(b => b.count)).toEqual([2, 1, 0, 2]);
    expect(ticks(0, 10, 5)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(ticks(-6, 0, 6)).toEqual([-6, -5, -4, -3, -2, -1, 0]);
  });

  it('writes one line per flight', () => {
    const csv = toCsv([flight({ verdict: 'Deviated', excursions: [stay()], assignment: { ...flight().assignment!, same: ['CHARLIE 3C'] } })], 'UTC', utc => `t${utc}`).split('\n');
    expect(csv[0].split(';')).toHaveLength(20);
    expect(csv[1]).toBe('t1798182000;TST12A;abc;B738;Departure;Deviated;;ALFA 1A;CHARLIE 3C;27;;0.9;0.04;66;0.02;1;40;2.1;;0');
    const back = { status: 'Below' as const, utc: 1, lat: 43.6, lon: 7.1, altitudeFt: 7240, seaLevelFt: 7300, limitFt: 10000, seaNm: 18.5 };
    const coast = toCsv([flight({ landReturn: back }), flight()], 'UTC', String, true).split('\n');
    expect(coast[0]).toMatch(/;holes_share;land_return;land_return_ft;land_return_limit_ft$/);
    expect(coast[1]).toMatch(/;0;Below;7240;10000$/);
    expect(coast[2]).toMatch(/;0;;;$/);
  });
});
