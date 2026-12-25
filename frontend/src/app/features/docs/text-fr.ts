import { DocsText } from './docs-text';

export const DOCS_FR: DocsText = {
  title: 'Comprendre le bruit des avions',
  lead: 'Comment ce site calcule le bruit, ce que veulent dire ses chiffres et jusqu’où s’y fier.',
  lead2: 'Chaque point est un endroit au sol. Plus il est loin, plus le son y arrive tard.',
  fly: 'C’est vous qui pilotez : promenez-vous sur le paysage.', pause: 'Pause', play: 'Lecture',
  back: 'Vers la carte', contents: 'Chapitres', search: 'Chercher dans la documentation', nothing: 'Rien trouvé.',
  example: 'Exemple avec un Boeing 737-800, d’après la seule table de la directive européenne : sans la météo ni l’effet du sol. Ce n’est pas le niveau d’un lieu réel.',
  replay: 'Ouvrir le replay', tracks: 'Ouvrir les trajectoires', method: 'La revue complète du modèle',
  chapters: {
    start: {
      title: 'Se repérer', lead: 'La carte rejoue de vrais vols et montre, à chaque station au sol, le bruit qu’ils y ont fait.',
      points: [
        ['Replay', 'Une journée passée se rejoue, à la vitesse de votre choix. Cliquez sur un avion ou une station pour ouvrir sa fenêtre.'],
        ['Trajectoires', 'Tous les vols d’une journée à la fois. Gardez ceux d’une compagnie, d’un type, d’une heure, d’une altitude, ou ceux qui traversent une zone que vous dessinez.'],
        ['3D', 'Les mêmes vols au-dessus du relief. Plusieurs caméras, dont le cockpit et la vue depuis le sol à une adresse.'],
        ['Fenêtres', 'Déplacez-les par leur en-tête ; un double-clic les remet en place. Le menu Affichage rouvre celles que vous avez fermées. L’épingle 📌 garde à l’écran la fenêtre d’un avion ou d’une station.'],
        ['Clavier', 'Les flèches parcourent les menus. Tab passe d’une station à l’autre, Entrée en ouvre une, Échap ferme.'],
      ],
      note: 'Les vols d’une journée arrivent le lendemain matin. Avec un compte, vous remontez à 30 jours.',
    },
    calculation: {
      title: 'De l’avion au niveau sonore', lead: 'Aucun microphone. Cinq étapes mènent d’un message radio à un chiffre sur la carte.',
      points: [
        ['L’avion dit où il est', 'Il envoie sa position par radio (ADS-B). Au sol, des bénévoles la reçoivent et la partagent.'],
        ['La trajectoire est nettoyée', 'Les positions impossibles sont retirées. Quand la fin manque, elle est estimée jusqu’à la piste et à un parking supposé.'],
        ['Le type donne le bruit', 'Les tables de la directive européenne disent combien un type est bruyant, pour chaque poussée et chaque distance. La poussée est estimée d’après la façon dont il vole.'],
        ['Le son voyage', 'Il faiblit avec la distance. L’air en absorbe une partie, selon la température et l’humidité à l’aéroport, et le sol aussi. Il met environ 3 secondes par kilomètre.'],
        ['La station additionne', 'Les niveaux de tous les avions entendus au même moment s’additionnent, en énergie. Rien d’autre n’est compté : ni route, ni vent, ni voix.'],
      ],
      note: 'Les trajectoires lissées sont là pour l’œil. Le bruit vient toujours des positions reçues et de leurs extrémités estimées.',
    },
    levels: {
      title: 'Lire les décibels', lead: 'Les décibels ne s’additionnent pas comme des mètres. Deux avions de 60 dB ensemble font 63, pas 120.',
      points: [
        ['dB(A)', 'Des décibels pondérés comme l’oreille entend : moins pour les sons très graves et très aigus.'],
        ['3 dB de plus', 'Deux fois plus d’énergie sonore : deux avions identiques au lieu d’un. En dessous, l’oreille remarque à peine la différence.'],
        ['10 dB de plus', 'Dix fois plus d’énergie, et un son qui semble environ deux fois plus fort.'],
        ['LAmax', 'Le niveau le plus haut pendant le passage d’un avion. Le chiffre de la carte est le niveau au moment affiché.'],
      ],
      note: 'Les limites de 45, 60 et 75 sont celles de cette carte, pas des limites légales. Un tiret n’est pas un silence : aucun avion entendu, ou pas de données.',
    },
    cone: {
      title: 'Le cône d’écoute', lead: 'Une station ne compte que les avions de sa partie du ciel : un cône ouvert à 80° de chaque côté de la verticale et long de 5 km, par défaut.',
      points: [
        ['Ce qu’il fait', 'Il choisit quels avions comptent. Il ne change jamais le niveau d’un avion qui est dedans.'],
        ['Pourquoi un cône', 'Près de l’horizon, les maisons, les arbres et les autres bruits cacheraient l’avion à un vrai microphone.'],
        ['Certains diffèrent', 'La fenêtre d’une station montre l’angle et la longueur de son propre cône.'],
      ],
    },
    lden: {
      title: 'Jour, soirée et nuit', lead: 'Le Lden résume des journées entières en un chiffre. La soirée compte 5 dB de plus et la nuit 10 dB de plus, parce que le bruit y gêne davantage.',
      points: [
        ['Jour, de 7 à 19 h', 'Chaque passage compte une fois.'],
        ['Soirée, de 19 à 23 h', 'Chaque passage compte comme trois en journée.'],
        ['Nuit, de 23 à 7 h', 'Chaque passage compte comme dix en journée.'],
        ['Une année entière', 'Le Lden officiel couvre une année. Avec moins de jours, le site dit combien il en a. Les heures sans données sont écartées, pas comptées comme silencieuses.'],
      ],
    },
    stations: {
      title: 'Les stations et vos propres points', lead: 'Les stations de l’aéroport sont les mêmes pour tous. Vous pouvez y ajouter l’endroit où vous habitez.',
      points: [
        ['Trouver une station', 'Le menu Stations en donne la liste et vole vers celle que vous choisissez. Son tableau donne tous les niveaux, en chiffres et en mots.'],
        ['Votre propre point', 'Connectez-vous, ouvrez Outils puis Capteurs, et placez-le sur la carte. Seuls vous et les administrateurs le voyez. La fenêtre dit combien vous pouvez en avoir.'],
        ['Point éphémère', 'Avec certains comptes, le point disparaît à votre déconnexion, ou une heure après la fermeture du site.'],
        ['Rapport', 'La fenêtre d’une station produit un PDF pour la période choisie : niveaux, passages, formules et limites. Il est en anglais.'],
      ],
    },
    reliability: {
      title: 'Jusqu’où s’y fier', lead: 'Autour de cet aéroport, la précision des niveaux n’est pas encore connue : ils n’ont pas été comparés à ses sonomètres officiels.',
      points: [
        ['62 types', 'ont leurs propres tables dans la directive européenne.'],
        ['29 types', 'empruntent celles d’un avion proche. Erreur typique : 1 à 2 dB.'],
        ['Les autres', 'partent de leur certificat de bruit et peuvent être jusqu’à 5 dB trop bas.'],
        ['Pas compté', 'Le vent, les bâtiments, les routes et, à l’aéroport, l’inversion de poussée, le roulage et les essais de moteurs. Ni les avions qui n’envoient pas leur position.'],
      ],
      note: 'Ce ne sont pas des valeurs officielles. Elles ne remplacent ni une mesure ni la carte de bruit des autorités. Une différence de 1 dB ne veut rien dire.',
    },
    words: {
      title: 'Lexique', lead: 'Les abréviations utilisées sur le site.',
      points: [
        ['ADS-B', 'Le message radio par lequel un avion donne sa position, son altitude et sa vitesse.'],
        ['FL', 'Niveau de vol : l’altitude en centaines de pieds, à une pression standard. FL055 vaut environ 5 500 ft, soit 1 700 m.'],
        ['ft, kt', 'Pied : 0,305 m. Nœud : 1,852 km/h.'],
        ['LAmax', 'Niveau le plus haut pendant un passage, en dB(A).'],
        ['Lden', 'Niveau moyen du jour, de la soirée et de la nuit, avec 5 dB de plus en soirée et 10 la nuit.'],
        ['Leq', 'Niveau constant qui apporterait la même énergie sonore que le bruit réel sur la même durée.'],
        ['METAR', 'Bulletin météo d’un aéroport, en général toutes les demi-heures.'],
        ['QNH', 'Pression de l’air ramenée au niveau de la mer. Les pilotes règlent leur altimètre avec elle.'],
        ['UTC, Z', 'Temps universel : une heure de moins qu’en Belgique en hiver, deux en été.'],
        ['VFR, MVFR, IFR, LIFR', 'Météo pour voler, de bonne à très mauvaise selon la visibilité et les nuages.'],
      ],
    },
  },
  scale: ['Calme', 'Modéré', 'Bruyant', 'Intense'],
  sum: { count: 'Avions de 60 dB(A) au même moment', result: 'Ensemble :', one: 'Un avion seul.', more: '{0} avions : {1} dB de plus qu’un seul.' },
  lab: { height: 'Hauteur de l’avion', side: 'Distance sur le côté', departure: 'Décollage', arrival: 'Atterrissage', distance: 'Entre l’avion et la station', delay: 'Le son met', heard: 'Compté', outside: 'Pas compté',
    angle: 'Trop bas sur l’horizon : hors du cône.', far: 'À plus de 5 km : hors du cône.', drawing: 'Le cône vu de côté, avec l’avion et la station' },
  day: { day: 'Jour', evening: 'Soirée', night: 'Nuit', result: 'Lden de cette journée :', none: 'Aucun avion', say: 'Tous les vols de nuit comptent autant que {0} vols en journée.', dial: 'Les 24 heures de la journée, avec une marque par vol', example: 'Exemple où chaque vol apporte la même énergie sonore, 85 dB(A) ramenés à une seconde (SEL). Les vrais vols diffèrent.' },
  gap: { title: 'Comparé à des mesures faites ailleurs, pour le Boeing 737-800', departures: 'Moyenne de 19 décollages', arrivals: 'Atterrissage moyen', low: 'calculé trop bas', high: 'calculé trop haut' },
};
