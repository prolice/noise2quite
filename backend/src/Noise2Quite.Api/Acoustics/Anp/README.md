# Noise tables of the European directive

- `anp_aircraft.csv`: weight, maximum thrust and thrust ratings of each aircraft (tables I-2, I-6 and I-7).
- `anp_lamax.csv`: LAmax in dB(A) by thrust and distance (table I-9).

Source: Commission Directive (EU) 2015/996, appendix I, read from
<https://www.legislation.gov.uk/eudr/2015/996/annex/appendix/I>. The 7378MAX, A350-941 and ATR72 rows come from
Delegated Directive (EU) 2021/1226, read from <https://lawplayer.com/eu/act/32021L1226>: only the Official Journal is
authentic, so check them against it before any official use. The changes that directive makes to the 737-700 and 737-800
rows of table I-2 are not included.

© European Union. Reuse is allowed with credit and a note of the changes (Decision 2011/833/EU). Changes made here: decimal
points instead of commas, and only the aircraft and columns used by the model.

Choices: the ICAO designator does not say which engine is fitted, so one variant stands for all (A320: CFM56; A321: V2500;
A330-300: Trent 700; 757-200: RB211). The departure weight is the one of stage length 2, 500 to 1,000 nautical miles. A type
that is not listed keeps the levels deduced from its noise certificate.
