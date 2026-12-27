# Noise tables of the European directive

- `anp_aircraft.csv`: weight, maximum thrust and thrust ratings of each aircraft (tables I-2, I-6 and I-7).
- `anp_lamax.csv`: LAmax in dB(A) by thrust and distance (table I-9).
- `anp_substitutes.csv`: types without tables, such as the A320neo, and the type whose tables they borrow.
- `anp_classes.csv`: light propeller aircraft without tables, and the aircraft whose tables they use.

Source: Commission Directive (EU) 2015/996, appendix I, read from
<https://www.legislation.gov.uk/eudr/2015/996/annex/appendix/I>. The 7378MAX, A350-941 and ATR72 rows come from
Delegated Directive (EU) 2021/1226, read from <https://lawplayer.com/eu/act/32021L1226>: only the Official Journal is
authentic, so check them against it before any official use. The changes that directive makes to the 737-700 and 737-800
rows of table I-2 are not included. The BE58, C172, C182, PA30, GASEPF and GASEPV rows were read from the text of Directive
2015/996 on <https://publications.europa.eu/resource/celex/32015L0996>.

© European Union. Reuse is allowed with credit and a note of the changes (Decision 2011/833/EU). Changes made here: decimal
points instead of commas, and only the aircraft and columns used by the model.

Choices: the ICAO designator does not say which engine is fitted, so one variant stands for all (A320: CFM56; A321: V2500;
A330-300: Trent 700; 757-200: RB211). The departure weight is the one of stage length 2, 500 to 1,000 nautical miles. A type
in none of the lists keeps the levels deduced from its noise certificate.

## Substitutes

Method A of [ECAC Doc 29, 5th edition, volume 1](https://www.ecac-ceac.org/images/documents/ECAC-CEAC-DOC_29_5th_Edition-REPORT_ON_STANDARD_METHOD_OF_COMPUTING_NOISE_CONTOURS_AROUND_CIVIL_AIRPORTS-Volume_1-APPLICATIONS_GUIDE.pdf),
section 6.4.4: the tables of a similar aircraft, shifted by the difference between the certified levels, the mean of
flyover and lateral for departures and approach for arrivals. Weight and thrust stay those of the substitute.

The pairs are our own choice, not the list of the EASA, whose site refuses automated downloads. Its recent tables, A320neo
included, are only given on request and under conditions, so they cannot be copied here. Rules: jets of more than 30 t, same number and position
of engines, maximum weights within 30 %, certified levels as close as possible and within 5 dB, one substitute per family.

Tried on 43 jets of more than 30 t that have tables, each predicted from its closest neighbour: root mean square error of
1.1 dB on arrival (2.3 with the certificate), 1.2 in level flight (2.6) and 2.2 on departure at 650 m (2.7). It was no better
than the certificate for lighter jets and propeller aircraft, which are left out. So are the E190-E2 and E195-E2: 6 dB from the E190.

## Light propeller aircraft

They have no certificate in EPNdB: chapter 10 of Annex 16 gives them one level in dB(A), at a height that it does not say.
So nothing can be shifted, and the tables are used as they are.

- One piston engine: GASEPF (fixed-pitch propeller) or GASEPV (variable pitch), as point 2.7.20 of the directive recommends
  when the aircraft is unknown or not in the database. The list of the types with a variable pitch is ours, and not complete:
  the others count as fixed-pitch, the quieter one.
- One turboprop, such as the PC-12: CNA208 (Cessna 208). Our choice: the only single turboprop of the directive.
- Two piston engines, such as the DA42: BEC58P (Beech 58P). Our choice. The PA30 is the other candidate.
- Gliders, microlights and electric aircraft keep an assumed level (`FallbackNoiseReference.Light`); twin turboprops and
  helicopters keep that of a turboprop.

The directive gives BEC58P, CNA172, CNA182 and PA30 by power: `to_hp` and `cl_hp` are propeller efficiency times power, for
equation B-5. GASEPF and GASEPV have fixed-point profiles instead of ratings: `to_h` and `cl_h` hold a constant thrust, the
static one and the one near 1,000 ft. The drag of all these aircraft is that of a jet (`ThrustEstimate`), for want of better.

Compared with the sound level meters of EBCI on 26 December 2026, computed less measured LAmax, before and after:

| | passes | before | after |
|---|---|---|---|
| PC-12 arriving | 28 | -3.5 dB | -0.2 dB |
| PC-12 leaving, near the runway | 20 | +3.0 dB | +2.1 dB |
| PC-12 leaving, further away | 6 | -1.6 dB | +0.6 dB |
| DA42 arriving | 5 | -11.1 dB | +1.9 dB |

One day, twelve PC-12 flights and one DA42: enough to choose between two methods, not to state an accuracy. The SEL stays too
high, by 6 to 7 dB for a PC-12 leaving and 4 dB for the DA42. No single piston aircraft was measured.
