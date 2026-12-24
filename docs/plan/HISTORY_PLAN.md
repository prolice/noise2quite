# Historique des trajectoires : chevelu et rejeu

> Réécrit le 23 décembre 2026. Remplace entièrement la version de mai 2026, dont aucun choix n'est repris d'office.
> Maquette interactive : [`docs/plan-rejeu/index.html`](../plan-rejeu/index.html).
> Les choix marqués **proposé** attendent une validation (voir [Décisions](#décisions-à-prendre)).

## But

1. Enregistrer tous les jours toutes les positions des avions passés à moins de 30 km de l'aéroport, sous 11 000 pieds.
2. **Chevelu** (mode `Tracks`) : toutes les trajectoires d'une période sur la carte actuelle, chacune cliquable en entier.
3. **Rejeu** (mode `Replay`) : la carte comme en direct, à partir de la base, la veille par défaut, ancienneté maximale réglable.
4. Les mêmes popups partout ; dans le chevelu, sans ce qui dépend d'une position.
5. Un choix de période, un curseur de temps et des vitesses de lecture.

Hors de ce plan : export, plusieurs aéroports enregistrés en même temps, chevelu coloré selon le bruit.

## Ce qui existe

Prototype sur la branche `feat/ebci-track-bundle` :

| Élément | Rôle |
|---|---|
| `TrackHistoryService` | Note les avions vus près de l'aéroport, puis demande leur trace à adsb.lol 90 min après le dernier passage |
| `AdsbLolService.GetTraceAsync` | `GET /1/trace/full/{hex}` : les 24 dernières heures d'un avion en une requête |
| `PassageFinder` | Coupe une trace en passages : arrivée, départ, survol |
| `TrackPoints` | Écrit et lit les points, compressés ; simplifie une ligne pour l'affichage |
| Tables `FlightTracks`, `NearbyAircraft` | Une ligne par passage ; les avions dont la trace reste à demander |
| `GET /api/tracks/history` | Chevelu simplifié, public, à remplacer par les routes ci-dessous |

Mesures (22 et 23 décembre 2026) :

| Mesure | Valeur |
|---|---|
| Avions distincts par jour, passages par jour | 90, environ 220 |
| Intervalle médian entre deux points, à moins de 30 km | 2,7 s |
| Taille d'un passage dans la base | 2,5 Ko, soit environ 17 Mo pour 30 jours |
| 24 h de trajectoires pour le navigateur | environ 0,5 Mo compressé |

Un seul jour d'hiver a été compté. À refaire un jour d'été.

## Hébergement

Rien ne tourne en permanence. L'agent travaille quelques minutes par jour ; le site s'endort sans visiteur.

```
 Une fois par jour                                    Visiteur
          |                                              |
 Agent : Azure Functions (Flex Consumption)     Site : Static Web Apps (Free)
          | écrit, seul                                  |
          v                                              v
 Cosmos DB (offre gratuite) <-------lit------- API : App Service F1 (Free)
```

| Élément | Offre | Consommation prévue | Coût par mois |
|---|---|---|---|
| Site | Static Web Apps Free | 100 Go de trafic inclus | 0 $ |
| API et direct | App Service F1 Linux | 60 min de processeur par jour incluses | 0 $ |
| Agent | Functions Flex, 512 Mo | 1 à 2 exécutions par jour ; environ 10 000 Go-s sur 100 000 gratuites (11 min par jour sur un quart de processeur, à mesurer) | 0 $ |
| Trajectoires | Cosmos DB, offre gratuite | 17 Mo sur 25 Go ; débit limité à 1 000 RU/s pour tout le compte | 0 $ |
| Code et état de l'agent | Blob Storage LRS | Moins de 1 Go, quelques écritures par jour | quelques centimes |
| Journaux | Log Analytics | 5 Go gratuits, plafond à 0,1 Go par jour | 0 $ |

Prix publics d'Europe de l'Ouest, relevés le 23 décembre 2026, hors taxes. La part gratuite de Flex exige un abonnement à l'usage et vaut pour tout l'abonnement. Le trafic entrant dans Azure est gratuit. Pour comparer : App Service B1 Linux, 0,018 $ de l'heure, soit environ 13 $ par mois.

Ce que F1 permet : mesuré sur un PC, un soir calme et pendant 90 s, le direct demande 0,25 s de processeur par relevé de 30 s, 20 s au démarrage et 360 Mo de mémoire sur 1 024. À vérifier sur Azure, dont les processeurs partagés sont plus lents.

Conséquence acceptée : le premier visiteur attend le réveil de l'API, puis 2 à 3 minutes avant de voir les avions en direct.

### Stockage : Cosmos DB

**Décidé** : un nouveau compte gratuit dans l'abonnement « Azure Noise2Quite ». L'offre gratuite est unique par abonnement et ne se choisit qu'à la création ; elle exclut le mode « serverless ».

- Une partition par aéroport et par jour UTC (`EBCI_2026-12-22`) : une journée se lit en une requête.
- Un document par passage, puis un document `day` avec la météo et les heures reçues. Il est écrit en dernier : sans lui, le jour est à refaire.
- Chaque document porte sa durée de vie (`ttl`), comptée depuis le jour des vols et non depuis l'enregistrement. Les jours récupérés au lancement disparaissent donc à la bonne date.
- Aucune clé : l'agent et l'API ouvrent la base avec leur identité Azure.
- Les comptes utilisateurs restent dans la base SQLite de l'API, hors du dossier de déploiement (`/home/data`).

## Enregistrement

**Décidé : l'agent tourne une fois par jour et récupère la veille au complet.**

Source : l'archive quotidienne d'adsb.lol, publiée sur GitHub vers 03:30 UTC (`globe_history_AAAA`, version `prod-0`, licence ODbL). Elle contient tous les avions du monde captés pendant un jour UTC. Ni clé, ni quota de l'API.

L'agent démarre à 04:30 UTC (05:30 en hiver, 06:30 en été à Charleroi) :

1. Il cherche les jours absents parmi les 31 derniers. S'il n'en manque aucun, il s'arrête. Le premier lancement les remplit donc tous.
2. Il lit `heatmap/` (0,84 Go), à la fin de l'archive ou, certains jours, au début : la position de chaque avion toutes les 20 à 30 s. Il en tire la liste des avions passés à moins de 35 km et sous 12 500 pieds.
3. Il lit `traces/` au fil du téléchargement (2,7 Go) et n'ouvre que les fichiers de ces avions.
4. Il garde les passages à moins de 30 km et sous 11 000 pieds, avec tous leurs points.
5. Il écrit la journée dans la base. La météo est demandée avant la lecture de l'archive : si elle manque, l'essai échoue tout de suite et reprend au réveil suivant.

Un second réveil à 10:30 UTC rattrape une archive en retard. Il ne fait rien si le jour est déjà là.

### Essai réel, archive du 22 décembre 2026

| Mesure | Valeur |
|---|---|
| Archive lue | 3,54 Go, 63 905 avions |
| Avions retenus, passages | 89, 216 (98 arrivées, 96 départs, 22 survols) |
| Avions attendus d'après `heatmap/` et sans trace | 0 sur 90 |
| Points gardés, intervalle médian | 27 279, 2,9 s |
| Durée, processeur, mémoire de l'agent | 5 à 8 min, 120 à 160 s, 160 Mo (sur un PC ; la durée dépend de la connexion) |

La première lecture s'est coupée à 1,9 Go **sans erreur**. L'agent doit donc comparer la taille reçue à la taille annoncée et reprendre avec `Range`.

### Au lancement : les 30 derniers jours

Rien de spécial à lancer : le premier réveil trouve 31 jours absents et les traite un par un, le plus récent d'abord. Interrompu, il reprend au réveil suivant. Les 31 archives existent (106 Go), et la météo aussi (48 bulletins par jour).

### Conséquences

- Le jour en cours n'apparaît que le lendemain matin. Le rejeu commence à la veille.
- Un jour manqué se récupère plus tard, et l'on peut remonter avant la mise en service : les archives existent depuis 2023.
- L'archive suit le jour UTC. La journée belge du 22 décembre commence dans l'archive du 21 : l'API lit deux fichiers et assemble les passages coupés à minuit UTC.
- Aucun point au sol n'a été reçu à Charleroi dans cet essai.

Règles :

- **Aucun point n'est simplifié dans la base.** Seul l'affichage du chevelu l'est.
- **Pas de trafic n'est pas un trou.** Un jour absent et une heure sans relevé doivent se voir à l'écran.

### Code

| Projet | Rôle |
|---|---|
| `Noise2Quite.Tracks` | `ReadsbArchive` (lecture et reprise), `Heatmap`, `TraceFile`, `PassageFinder`, `TrackPoints`, `TrackRecorder`, `CosmosTrackStore`. Commun à l'agent et à l'API |
| `Noise2Quite.TrackAgent` | La fonction `RecordTracks`, à 04:30 et 10:30 UTC. Sans Azure : `dotnet run -- record 2026-12-22 <dossier>`. La fonction `RunRequests` fait ce qu'un administrateur demande sur le site (`/admin/nights`) |
| `infra/tracks.bicep` | Base, agent, droits, journaux plafonnés, alerte de budget |

L'enregistrement du prototype (SQLite) est retiré : `TrackHistoryService` lit maintenant Cosmos DB. Les points au sol ne sont pas gardés.

## Routes

| Route | Réponse |
|---|---|
| `GET /api/history/days` | Par jour : nombre de passages, part enregistrée. Donne aussi la limite permise à l'utilisateur |
| `GET /api/history/tracks?from=&to=` | Passages avec tous leurs points et la liste des trous. 48 h au plus par appel |
| `GET /api/history/noise?from=&minutes=10` | `NoiseTimeline`, le même format que `/api/live` ; 204 sans données |
| `GET /api/history/points/{id}/noise?from=&to=` | Historique d'une station sur 24 h au plus |
| `GET /api/history/footprint?icao24=&at=` | Empreinte au sol d'un avion à cet instant |

- La limite d'ancienneté est contrôlée par le serveur, pas seulement par l'écran : `TrackHistory:GuestDays` (1, plus un jour tant qu'hier n'est pas chargé, vers 5 h 30) et `MemberDays` (30). Visiteur au-delà : 401. Compte au-delà : 403.
- Mesuré sur ce PC avec la vraie base : la veille complète en 0,6 s la première fois, 0,1 s ensuite, 831 Ko transmis.
- `RateLimits.Expensive` sur les trois. Les résultats d'une période passée et définitive peuvent rester en cache.
- Les routes publiques s'ajoutent à `RouteAccessTests`.

### Bruit rejoué

Fait. Un seul calcul, sur le serveur, comme pour le direct : `PastTrafficService` donne la position de chaque avion à chaque seconde, `PastNoiseService` les passe à `VirtualNoiseComputerService.Compute` avec la météo de l'époque. Les stations sont celles d'aujourd'hui.

- **Fin des arrivées** : le signal se perd vers 180 m de haut, environ 50 s avant la piste. La suite est estimée en ligne droite, sur la carte comme pour le bruit, et le popup l'indique. Même chose entre la piste et le premier point des départs. Le roulage au décollage n'est pas connu, donc pas rejoué.
- **Comparé au direct** : six heures du 22 décembre envoyées au calcul du direct, une position toutes les 30 s. Sans météo des deux côtés, l'écart médian du maximum par minute est de 0,05 dB. La météo de ce jour-là ajoute environ 2 dB.
- **Temps** mesuré sur ce PC : 0,1 s pour 10 minutes, 1 s pour 24 h d'une station.

Le même calcul est lancé chaque matin par l'agent pour les stations publiques, après l'enregistrement des vols (`NoiseRecorder`) :

- **Gardé** : les totaux par heure pendant 400 jours, pour un Lden sur 7 jours, 30 jours ou un an ; chaque seconde pendant 31 jours, pour ouvrir l'historique sans calcul.
- **Mesuré** sur un PC : 0,5 s par station et par jour, 252 Mo de mémoire ; environ 10 Ko par station et par jour, soit moins de 20 Mo en régime établi sur 25 Go.
- **Consommation** : environ 75 Go-s par jour estimés (attente du réveil de l'API comprise), en plus des 54 mesurés pour les vols. Le total reste sous 5 % des 100 000 Go-s gratuits par mois.

Le résultat peut différer du chiffre affiché en direct ce jour-là : la trajectoire est plus fine, et va jusqu'à la piste.

## Écran

### L'heure du rejeu

`ReplayService` tient l'heure affichée (départ, vitesse, pause, saut) et place chaque avion directement sur ses points enregistrés. La boucle d'affichage de la carte reçoit ces positions à la place de celles du direct : icônes, traînées et popups sont donc les mêmes.

Le premier plan était de partager une horloge `MapClock` avec le direct. Ce n'est pas fait : `AircraftInterpolationService` estime, attend et recale ce que le direct ne sait pas encore, ce dont un vol déjà connu n'a pas besoin. Le direct n'a pas été touché.

- Entre deux points : courbe selon les vitesses et les caps reçus. Plus de 60 s sans point : l'avion n'est pas affiché.
- Traînée : les 90 dernières secondes de l'enregistrement, quelle que soit la vitesse et même après un saut.
- Altitude : `seaLevelM`, corrigée par le serveur comme en direct, avec la météo de l'heure du vol.
- Page cachée : le rejeu se met en pause.

Tout le chargement de 24 h se fait en une fois : le curseur répond sans requête. Seul le bruit arrivera par tranches de 10 min, demandées en avance selon la vitesse.

### Nouveaux composants

Hors de `map.component.ts`, déjà très long :

| Composant | Contenu |
|---|---|
| Sélecteur `Live / Replay / Tracks` | Dans la barre du haut, avec une étiquette qui dit la date et la vitesse |
| `period-picker` | Hier par défaut, ou un autre jour ; barres du nombre de vols ; heures de début et de fin |
| `replay-bar` | Lecture, −1 et +1 min, vol précédent et suivant, heure à saisir, 0,5× à 60×, curseur de 24 h, 6 h ou 1 h avec densité du trafic et trous |
| `track-bundle` | Chevelu, filtres, couleur, liste et recherche des vols, choix quand plusieurs vols se superposent |

L'état est dans l'adresse : `#/map?mode=replay&t=2026-12-22T12:34&speed=1`.

### Popups

`aircraft-popup` reçoit un mode `position` (direct et rejeu, identiques) ou `track` (chevelu).

| Contenu | `position` | `track` |
|---|---|---|
| Photo, fiche, compagnie, origine et destination, bruit certifié | oui | oui |
| Altitude, vitesse, cap, qualité, onglet Position, empreinte au sol | oui | non |
| Heures d'entrée et de sortie, altitude la plus basse, `Replay this flight` | non | oui (ajout proposé) |

Popup des stations : en rejeu, tout suit l'heure affichée ; `History` montre la période chargée avec un repère à cette heure. Pas d'onglet `Lden`, qui est un chiffre d'aujourd'hui. Dans le chevelu, pas de niveau instantané.

## Étapes

L'agent passe en premier : le reste a besoin de ses fichiers.

| # | Étape | Terminée quand |
|---|---|---|
| 1 | **Agent** : projet commun, fonction, fichiers par jour, modèle Bicep, alerte de budget | Le 22 décembre redonne 216 passages ; une coupure en cours de lecture ne perd rien ; trois jours enregistrés seuls sur Azure ; coût relevé |
| 2 | **Ouvrir l'historique** : jours et trajectoires, droits | 24 h chargées en moins d'une seconde en local ; accès refusé au-delà de la limite |
| 3 | **Chevelu** : mode, période, filtres, liste, popup `track` | Chaque vol s'ouvre d'un clic, sur la carte et dans la liste |
| 4 | **Rejeu** : `Replay this flight` dans le popup du chevelu, positions prises dans l'enregistrement, barre et curseur | À 12:34, chaque avion est où la base le place, à toutes les vitesses ; les tests du direct passent |
| 5 | **Bruit rejoué** : stations et avions entendus | Une heure récente redonne les niveaux du direct, aux écarts de trajectoire près |
| 6 | **Vraie journée** : essai complet en ligne | Nombre de vols comparé à l'archive d'adsb.lol du même jour |

## Risques

| Risque | Réponse |
|---|---|
| Des avions manquent dans l'archive (18 décembre : 21 sur 191) | Jour gardé jusqu'à un quart d'avions manquants, avec leur nombre à l'écran ; refusé au-delà |
| L'archive est en retard ou incomplète | Second réveil, rattrapage sur 31 jours, contrôle de la taille et des 48 fichiers de `heatmap/` |
| F1 dépasse 60 min de processeur : l'API s'arrête jusqu'au lendemain | L'enregistrement continue ; mesurer, puis passer à B1 si les visites le justifient |
| La base des comptes est aujourd'hui dans le dossier de déploiement, qu'une mise en ligne peut vider | La placer dans `/home/data`, avec une copie par jour |
| Arrivées coupées vers 1 100 pieds, départs connus vers 950 pieds | Fait : prolongées jusqu'à la piste, puis jusqu'à un poste supposé, avec la mention `Estimated` ; le bruit y est moins sûr |
| adsb.lol cesse de publier ses archives | Revenir au prototype, qui demande les traces avion par avion |
| Usage commercial | L'API d'adsb.lol demande un parrainage ; les données sont sous ODbL, source à citer |
| Avions privés reconnaissables sur une longue période | À examiner avant d'ouvrir plus de 24 h au public |

## Décisions à prendre

| Question | Proposé |
|---|---|
| Où tourne l'enregistrement ? | **Décidé** : une fonction Azure, une fois par jour. Quelques centimes par mois |
| Qui voit l'historique ? | La veille pour tous ; au-delà, compte obligatoire. Réglages réservés aux administrateurs |
| Combien de temps garder les vols ? | 30 jours, réglable jusqu'à un an (environ 200 Mo) |
