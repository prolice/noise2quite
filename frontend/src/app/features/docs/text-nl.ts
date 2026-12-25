import { DocsText } from './docs-text';

export const DOCS_NL: DocsText = {
  title: 'Vliegtuiggeluid begrijpen',
  lead: 'Hoe deze site het geluid berekent, wat de cijfers betekenen en hoe ver u erop kunt vertrouwen.',
  lead2: 'Elke stip is een plek op de grond. Hoe verder weg, hoe later het geluid er aankomt.',
  fly: 'U bent de piloot: beweeg over het landschap.', pause: 'Pauze', play: 'Afspelen',
  back: 'Naar de kaart', contents: 'Hoofdstukken', search: 'Zoeken in de documentatie', nothing: 'Niets gevonden.',
  example: 'Voorbeeld met een Boeing 737-800, alleen volgens de tabel van de Europese richtlijn: zonder het weer of het effect van de grond. Dit is niet het niveau op een echte plaats.',
  replay: 'Herhaling openen', tracks: 'Trajecten openen', method: 'De volledige beoordeling van het model (in het Frans)',
  chapters: {
    start: {
      title: 'Uw weg vinden', lead: 'De kaart speelt echte vluchten opnieuw af en toont bij elk station op de grond hoeveel geluid ze er maakten.',
      points: [
        ['Herhaling', 'Een voorbije dag wordt opnieuw afgespeeld, zo snel als u wilt. Klik op een vliegtuig of een station om het venster ervan te openen.'],
        ['Trajecten', 'Alle vluchten van een dag tegelijk. Behoud die van een maatschappij, een type, een uur, een hoogte, of die door een zone gaan die u tekent.'],
        ['3D', 'Dezelfde vluchten boven het reliëf. Verschillende camera’s, waaronder de cockpit en het zicht vanaf de grond op een adres.'],
        ['Vensters', 'Verplaats ze met hun kop; een dubbelklik zet ze terug. Het menu Weergave opent opnieuw wat u gesloten hebt. De speld 📌 houdt het venster van een vliegtuig of station op het scherm.'],
        ['Toetsenbord', 'Met de pijltjes loopt u door de menu’s. Tab gaat van station naar station, Enter opent er een, Escape sluit.'],
      ],
      note: 'De vluchten van een dag komen de volgende ochtend binnen. Met een account gaat u 30 dagen terug.',
    },
    calculation: {
      title: 'Van het vliegtuig tot het geluidsniveau', lead: 'Nergens een microfoon. Vijf stappen leiden van een radiobericht naar een cijfer op de kaart.',
      points: [
        ['Het vliegtuig zegt waar het is', 'Het zendt zijn positie uit via de radio (ADS-B). Vrijwilligers op de grond ontvangen en delen die.'],
        ['Het traject wordt opgeschoond', 'Onmogelijke posities worden verwijderd. Ontbreekt het laatste stuk, dan wordt het geschat tot aan de baan en een veronderstelde standplaats.'],
        ['Het type geeft het geluid', 'Tabellen van de Europese richtlijn zeggen hoe luid een type is, voor elke stuwkracht en afstand. De stuwkracht wordt geschat uit de manier waarop het vliegt.'],
        ['Het geluid reist', 'Het verzwakt met de afstand. De lucht slorpt een deel op, naargelang de temperatuur en de vochtigheid op de luchthaven, en de grond ook. Het doet ongeveer 3 seconden over een kilometer.'],
        ['Het station telt op', 'De niveaus van alle vliegtuigen die op hetzelfde moment gehoord worden, worden als energie opgeteld. Niets anders telt mee: geen weg, geen wind, geen stemmen.'],
      ],
      note: 'De vloeiende trajecten zijn voor het oog. Het geluid komt altijd uit de ontvangen posities en hun geschatte uiteinden.',
    },
    levels: {
      title: 'Decibels lezen', lead: 'Decibels tel je niet op zoals meters. Twee vliegtuigen van 60 dB samen geven 63, geen 120.',
      points: [
        ['dB(A)', 'Decibels gewogen zoals het oor hoort: minder voor zeer lage en zeer hoge tonen.'],
        ['3 dB meer', 'Twee keer zoveel geluidsenergie: twee gelijke vliegtuigen in plaats van een. Een kleiner verschil merkt het oor nauwelijks.'],
        ['10 dB meer', 'Tien keer zoveel energie, en een geluid dat ongeveer twee keer zo luid lijkt.'],
        ['LAmax', 'Het hoogste niveau terwijl een vliegtuig voorbijkomt. Het cijfer op de kaart is het niveau op het getoonde moment.'],
      ],
      note: 'De grenzen 45, 60 en 75 zijn die van deze kaart, geen wettelijke. Een streepje is geen stilte: geen vliegtuig gehoord, of geen gegevens.',
    },
    cone: {
      title: 'De luisterkegel', lead: 'Een station telt alleen de vliegtuigen in zijn deel van de hemel: een kegel, standaard 80° open aan elke kant van de verticaal en 5 km lang.',
      points: [
        ['Wat hij doet', 'Hij kiest welke vliegtuigen meetellen. Hij verandert nooit het niveau van een vliegtuig dat erin zit.'],
        ['Waarom een kegel', 'Dicht bij de horizon zouden huizen, bomen en andere geluiden het vliegtuig verbergen voor een echte microfoon.'],
        ['Sommige verschillen', 'Het venster van een station toont de hoek en de lengte van zijn eigen kegel.'],
      ],
    },
    lden: {
      title: 'Dag, avond en nacht', lead: 'De Lden vat hele dagen samen in één cijfer. De avond telt 5 dB meer en de nacht 10 dB meer, omdat geluid dan meer stoort.',
      points: [
        ['Dag, 7 tot 19 u', 'Elke passage telt één keer.'],
        ['Avond, 19 tot 23 u', 'Elke passage telt als drie overdag.'],
        ['Nacht, 23 tot 7 u', 'Elke passage telt als tien overdag.'],
        ['Een heel jaar', 'De officiële Lden gaat over een jaar. Met minder dagen zegt de site hoeveel het er zijn. Uren zonder gegevens worden weggelaten, niet als stil geteld.'],
      ],
    },
    stations: {
      title: 'Stations en uw eigen punten', lead: 'De stations van de luchthaven zijn voor iedereen dezelfde. U kunt de plek toevoegen waar u woont.',
      points: [
        ['Een station vinden', 'Het menu Stations toont de lijst en vliegt naar het station dat u kiest. De tabel geeft alle niveaus in cijfers en in woorden.'],
        ['Uw eigen punt', 'Meld u aan, open Hulpmiddelen en dan Sensoren, en plaats het op de kaart. Alleen u en de beheerders zien het. Het venster zegt hoeveel u er mag hebben.'],
        ['Tijdelijk punt', 'Bij sommige accounts verdwijnt het punt als u zich afmeldt, of een uur nadat u de site sluit.'],
        ['Rapport', 'Het venster van een station maakt een pdf voor de gekozen periode: niveaus, passages, formules en beperkingen. Het is in het Engels.'],
      ],
    },
    reliability: {
      title: 'Hoe ver u erop kunt vertrouwen', lead: 'Rond deze luchthaven weten we nog niet hoe nauwkeurig de niveaus zijn: ze zijn niet vergeleken met de officiële geluidsmeters.',
      points: [
        ['62 types', 'hebben eigen tabellen in de Europese richtlijn.'],
        ['29 types', 'lenen die van een gelijkaardig vliegtuig. Typische fout: 1 tot 2 dB.'],
        ['De andere', 'vertrekken van hun geluidscertificaat en kunnen tot 5 dB te laag zijn.'],
        ['Niet meegeteld', 'Wind, gebouwen, wegen en, op de luchthaven, straalomkering, taxiën en motortesten. Evenmin vliegtuigen die hun positie niet uitzenden.'],
      ],
      note: 'Dit zijn geen officiële waarden. Ze vervangen geen meting en ook niet de geluidskaart van de overheid. Hecht geen belang aan een verschil van 1 dB.',
    },
    words: {
      title: 'Woordenlijst', lead: 'De afkortingen die de site gebruikt.',
      points: [
        ['ADS-B', 'Het radiobericht waarin een vliegtuig zijn positie, hoogte en snelheid geeft.'],
        ['FL', 'Vliegniveau: de hoogte in honderden voet, bij een standaarddruk. FL055 is ongeveer 5.500 ft, of 1.700 m.'],
        ['ft, kt', 'Voet: 0,305 m. Knoop: 1,852 km/u.'],
        ['LAmax', 'Hoogste niveau tijdens een passage, in dB(A).'],
        ['Lden', 'Gemiddeld niveau van dag, avond en nacht, met 5 dB meer ’s avonds en 10 ’s nachts.'],
        ['Leq', 'Constant niveau dat over dezelfde tijd evenveel geluidsenergie zou geven als het echte geluid.'],
        ['METAR', 'Weerbericht van een luchthaven, meestal elk halfuur.'],
        ['QNH', 'Luchtdruk herleid tot zeeniveau. Piloten stellen er hun hoogtemeter mee in.'],
        ['UTC, Z', 'Universele tijd: in de winter een uur vroeger dan in België, in de zomer twee.'],
        ['VFR, MVFR, IFR, LIFR', 'Vliegweer, van goed tot zeer slecht zicht of wolken.'],
      ],
    },
  },
  scale: ['Rustig', 'Matig', 'Luid', 'Intens'],
  sum: { count: 'Vliegtuigen van 60 dB(A) op hetzelfde moment', result: 'Samen:', one: 'Eén vliegtuig alleen.', more: '{0} vliegtuigen: {1} dB meer dan één alleen.' },
  lab: { height: 'Hoogte van het vliegtuig', side: 'Afstand opzij', departure: 'Opstijgen', arrival: 'Landing', distance: 'Tussen het vliegtuig en het station', delay: 'Het geluid doet erover', heard: 'Telt mee', outside: 'Telt niet mee',
    angle: 'Te laag boven de horizon: buiten de kegel.', far: 'Verder dan 5 km: buiten de kegel.', drawing: 'Zijaanzicht van de kegel, met het vliegtuig en het station' },
  day: { day: 'Dag', evening: 'Avond', night: 'Nacht', result: 'Lden van deze dag:', none: 'Geen vliegtuig', say: 'Alle nachtvluchten tellen even zwaar als {0} vluchten overdag.', dial: 'De 24 uren van de dag, met een streepje voor elke vlucht', example: 'Voorbeeld waarin elke vlucht evenveel geluidsenergie geeft, 85 dB(A) herleid tot één seconde (SEL). Echte vluchten verschillen.' },
  gap: { title: 'Vergeleken met metingen elders, voor de Boeing 737-800', departures: 'Gemiddelde van 19 vertrekken', arrivals: 'Gemiddelde landing', low: 'te laag berekend', high: 'te hoog berekend' },
};
