import { DocsText } from './docs-text';

export const DOCS_DE: DocsText = {
  title: 'Fluglärm verstehen',
  lead: 'Wie diese Website den Lärm berechnet, was ihre Zahlen bedeuten und wie weit man ihnen trauen kann.',
  lead2: 'Jeder Punkt ist ein Ort am Boden. Je weiter er entfernt ist, desto später kommt der Schall an.',
  fly: 'Sie fliegen selbst: Bewegen Sie sich über die Landschaft.', pause: 'Pause', play: 'Abspielen',
  back: 'Zur Karte', contents: 'Kapitel', search: 'Dokumentation durchsuchen', nothing: 'Nichts gefunden.',
  example: 'Beispiel mit einer Boeing 737-800, nur nach der Tabelle der europäischen Richtlinie: ohne Wetter und ohne Wirkung des Bodens. Das ist nicht der Pegel an einem wirklichen Ort.',
  replay: 'Replay öffnen', tracks: 'Flugspuren öffnen', method: 'Die vollständige Prüfung des Modells (auf Französisch)',
  chapters: {
    start: {
      title: 'Sich zurechtfinden', lead: 'Die Karte spielt echte Flüge noch einmal ab und zeigt an jeder Station am Boden den Lärm, den sie dort verursacht haben.',
      points: [
        ['Replay', 'Ein vergangener Tag läuft noch einmal ab, so schnell Sie möchten. Klicken Sie auf ein Flugzeug oder eine Station, um das Fenster zu öffnen.'],
        ['Flugspuren', 'Alle Flüge eines Tages auf einmal. Behalten Sie die einer Fluggesellschaft, eines Typs, einer Uhrzeit, einer Höhe oder die durch eine Zone, die Sie zeichnen.'],
        ['3D', 'Dieselben Flüge über dem Relief. Mehrere Kameras, darunter das Cockpit und der Blick vom Boden an einer Adresse.'],
        ['Fenster', 'Verschieben Sie sie an der Kopfzeile; ein Doppelklick setzt sie zurück. Das Menü Ansicht öffnet geschlossene Fenster wieder. Die Nadel 📌 hält das Fenster eines Flugzeugs oder einer Station auf dem Bildschirm.'],
        ['Tastatur', 'Die Pfeiltasten führen durch die Menüs. Tab geht von Station zu Station, Enter öffnet eine, Escape schließt.'],
      ],
      note: 'Die Flüge eines Tages kommen am nächsten Morgen. Mit einem Konto können Sie 30 Tage zurückgehen.',
    },
    calculation: {
      title: 'Vom Flugzeug zum Pegel', lead: 'Nirgends ein Mikrofon. Fünf Schritte führen von einer Funkmeldung zu einer Zahl auf der Karte.',
      points: [
        ['Das Flugzeug meldet, wo es ist', 'Es sendet seine Position per Funk (ADS-B). Freiwillige am Boden empfangen und teilen sie.'],
        ['Die Spur wird bereinigt', 'Unmögliche Positionen werden entfernt. Fehlt das letzte Stück, wird es bis zur Piste und einer angenommenen Parkposition geschätzt.'],
        ['Der Typ bestimmt den Lärm', 'Tabellen der europäischen Richtlinie sagen, wie laut ein Typ ist, für jeden Schub und jede Entfernung. Der Schub wird aus der Art geschätzt, wie er fliegt.'],
        ['Der Schall ist unterwegs', 'Er wird mit der Entfernung schwächer. Die Luft schluckt einen Teil, je nach Temperatur und Feuchtigkeit am Flughafen, und der Boden auch. Für einen Kilometer braucht er etwa 3 Sekunden.'],
        ['Die Station addiert', 'Die Pegel aller Flugzeuge, die im selben Moment zu hören sind, werden als Energie addiert. Sonst zählt nichts: keine Straße, kein Wind, keine Stimme.'],
      ],
      note: 'Die geglätteten Spuren sind für das Auge. Der Lärm kommt immer aus den empfangenen Positionen und ihren geschätzten Enden.',
    },
    levels: {
      title: 'Dezibel lesen', lead: 'Dezibel addiert man nicht wie Meter. Zwei Flugzeuge mit je 60 dB ergeben zusammen 63, nicht 120.',
      points: [
        ['dB(A)', 'Dezibel, gewichtet wie das Ohr hört: weniger für sehr tiefe und sehr hohe Töne.'],
        ['3 dB mehr', 'Doppelte Schallenergie: zwei gleiche Flugzeuge statt eines. Einen kleineren Unterschied bemerkt das Ohr kaum.'],
        ['10 dB mehr', 'Zehnfache Energie und ein Geräusch, das etwa doppelt so laut wirkt.'],
        ['LAmax', 'Der höchste Pegel beim Vorbeiflug. Die Zahl auf der Karte ist der Pegel im gezeigten Moment.'],
      ],
      note: 'Die Grenzen 45, 60 und 75 sind die dieser Karte, keine gesetzlichen. Ein Strich ist keine Stille: kein Flugzeug gehört oder keine Daten.',
    },
    cone: {
      title: 'Der Hörkegel', lead: 'Eine Station zählt nur die Flugzeuge in ihrem Teil des Himmels: einen Kegel, standardmäßig 80° zu jeder Seite der Senkrechten offen und 5 km lang.',
      points: [
        ['Was er tut', 'Er wählt aus, welche Flugzeuge zählen. Den Pegel eines Flugzeugs im Kegel ändert er nie.'],
        ['Warum ein Kegel', 'Nahe am Horizont würden Häuser, Bäume und andere Geräusche das Flugzeug vor einem echten Mikrofon verbergen.'],
        ['Manche sind anders', 'Das Fenster einer Station zeigt Winkel und Länge ihres eigenen Kegels.'],
      ],
    },
    lden: {
      title: 'Tag, Abend und Nacht', lead: 'Der Lden fasst ganze Tage in einer Zahl zusammen. Der Abend zählt 5 dB mehr und die Nacht 10 dB mehr, weil Lärm dann stärker stört.',
      points: [
        ['Tag, 7 bis 19 Uhr', 'Jeder Vorbeiflug zählt einmal.'],
        ['Abend, 19 bis 23 Uhr', 'Jeder Vorbeiflug zählt wie drei am Tag.'],
        ['Nacht, 23 bis 7 Uhr', 'Jeder Vorbeiflug zählt wie zehn am Tag.'],
        ['Ein ganzes Jahr', 'Der amtliche Lden gilt für ein Jahr. Bei weniger Tagen sagt die Website, wie viele es sind. Stunden ohne Daten werden weggelassen, nicht als still gezählt.'],
      ],
    },
    stations: {
      title: 'Stationen und eigene Punkte', lead: 'Die Stationen des Flughafens sind für alle gleich. Sie können den Ort hinzufügen, an dem Sie wohnen.',
      points: [
        ['Eine Station finden', 'Das Menü Stationen listet sie auf und fliegt zu der, die Sie wählen. Die Tabelle nennt alle Pegel in Zahlen und Worten.'],
        ['Ihr eigener Punkt', 'Melden Sie sich an, öffnen Sie Werkzeuge und dann Sensoren, und setzen Sie ihn auf die Karte. Nur Sie und die Administratoren sehen ihn. Das Fenster sagt, wie viele Sie haben dürfen.'],
        ['Vorübergehender Punkt', 'Bei manchen Konten verschwindet der Punkt beim Abmelden oder eine Stunde nach dem Schließen der Website.'],
        ['Bericht', 'Das Fenster einer Station erstellt ein PDF für den gewählten Zeitraum: Pegel, Vorbeiflüge, Formeln und Grenzen. Es ist auf Englisch.'],
      ],
    },
    reliability: {
      title: 'Wie weit man ihnen trauen kann', lead: 'Rund um diesen Flughafen wissen wir noch nicht, wie genau die Pegel sind: Sie wurden nicht mit den amtlichen Schallpegelmessern verglichen.',
      points: [
        ['62 Typen', 'haben eigene Tabellen in der europäischen Richtlinie.'],
        ['29 Typen', 'übernehmen die eines ähnlichen Flugzeugs. Typischer Fehler: 1 bis 2 dB.'],
        ['Die übrigen', 'gehen von ihrem Lärmzeugnis aus und können bis zu 5 dB zu niedrig sein.'],
        ['Nicht enthalten', 'Wind, Gebäude, Straßen und am Flughafen Schubumkehr, Rollen und Triebwerksproben. Auch keine Flugzeuge, die ihre Position nicht senden.'],
      ],
      note: 'Das sind keine amtlichen Werte. Sie ersetzen weder eine Messung noch die Lärmkarte der Behörden. Ein Unterschied von 1 dB sagt nichts aus.',
    },
    words: {
      title: 'Begriffe', lead: 'Die Abkürzungen auf dieser Website.',
      points: [
        ['ADS-B', 'Die Funkmeldung, in der ein Flugzeug Position, Höhe und Geschwindigkeit angibt.'],
        ['FL', 'Flugfläche: die Höhe in hundert Fuß bei einem Standarddruck. FL055 sind etwa 5.500 ft oder 1.700 m.'],
        ['ft, kt', 'Fuß: 0,305 m. Knoten: 1,852 km/h.'],
        ['LAmax', 'Höchster Pegel während eines Vorbeiflugs, in dB(A).'],
        ['Lden', 'Mittlerer Pegel von Tag, Abend und Nacht, mit 5 dB mehr am Abend und 10 in der Nacht.'],
        ['Leq', 'Gleichbleibender Pegel, der in derselben Zeit so viel Schallenergie brächte wie das wirkliche Geräusch.'],
        ['METAR', 'Wettermeldung eines Flughafens, meist jede halbe Stunde.'],
        ['QNH', 'Auf Meereshöhe umgerechneter Luftdruck. Piloten stellen damit ihren Höhenmesser ein.'],
        ['UTC, Z', 'Weltzeit: im Winter eine Stunde hinter Belgien, im Sommer zwei.'],
        ['VFR, MVFR, IFR, LIFR', 'Flugwetter, von guter bis sehr schlechter Sicht oder Bewölkung.'],
      ],
    },
  },
  scale: ['Ruhig', 'Mäßig', 'Laut', 'Intensiv'],
  sum: { count: 'Flugzeuge mit 60 dB(A) im selben Moment', result: 'Zusammen:', one: 'Ein Flugzeug allein.', more: '{0} Flugzeuge: {1} dB mehr als eines allein.' },
  lab: { height: 'Höhe des Flugzeugs', side: 'Seitliche Entfernung', departure: 'Start', arrival: 'Landung', distance: 'Zwischen Flugzeug und Station', delay: 'Der Schall braucht', heard: 'Zählt', outside: 'Zählt nicht',
    angle: 'Zu tief über dem Horizont: außerhalb des Kegels.', far: 'Weiter als 5 km: außerhalb des Kegels.', drawing: 'Seitenansicht des Kegels mit Flugzeug und Station' },
  day: { day: 'Tag', evening: 'Abend', night: 'Nacht', result: 'Lden dieses Tages:', none: 'Kein Flugzeug', say: 'Alle Nachtflüge zählen so viel wie {0} Flüge am Tag.', dial: 'Die 24 Stunden des Tages, mit einem Strich für jeden Flug', example: 'Beispiel, in dem jeder Flug dieselbe Schallenergie bringt, 85 dB(A) auf eine Sekunde bezogen (SEL). Wirkliche Flüge unterscheiden sich.' },
  gap: { title: 'Verglichen mit Messungen an anderen Orten, für die Boeing 737-800', departures: 'Mittel aus 19 Starts', arrivals: 'Mittlere Landung', low: 'zu niedrig berechnet', high: 'zu hoch berechnet' },
};
