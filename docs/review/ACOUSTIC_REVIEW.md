# Revue du modèle acoustique

Date : 22 décembre 2026. Code relu au commit `4d80021` (contenu identique à l'ancien `2a80ecc`).
Périmètre : `backend/src/Noise2Quite.Api/Acoustics/`, `VirtualNoiseComputerService`, `FootprintProfileService`, `NoiseDataService`, et le chemin de données qui les alimente.
Méthode : lecture du code et calcul à la main des formules. L'application n'a pas été exécutée et aucune mesure réelle n'a été comparée.

> **État au 22 décembre 2026.** Cette revue décrit le code avant correction. Les points 1, 2 et 4 de l'étape A sont corrigés, ainsi que l'altitude de l'aéroport (point 3) et la transmission de la vitesse et de la vitesse verticale (point 5). Le roulage au décollage et l'échantillonnage des départs (point 7) le sont aussi. Restent à faire : altitude géométrique, calcul uniquement côté serveur et modèle de sol unique.
>
> **23 décembre 2026.** A6 et A7 sont corrigés, avec le point 8 de l'étape A : la conversion passe de −23 à −12 dB, et les niveaux affichés sont des dB(A) instantanés, dont le maximum pendant un passage est le LAmax. La montée utilise une poussée de montée estimée (1,5 dB sous la pleine poussée) au lieu du niveau certifié après réduction. La directivité de ±6 dB est retirée en vol, où des mesures de 737-800 la contredisent, et remplacée au roulage par celle de Doc 29. Les niveaux publiés servant de repère sont dans `MeasuredLevelTests`. Reste ouvert : le vol en palier, encore trop bas de 5 dB ou plus.
>
> **23 décembre 2026, suite.** L'absence de directivité en vol décrite ci-dessus était une erreur : seules des formes en cosinus, maximales droit derrière l'avion, avaient été essayées. Les avions à réaction en montée suivent maintenant la directivité de l'AzB 2008 (facteurs {1, −1, 1}), maximale 106° après le nez, donc une fois l'avion passé. Elle reproduit mieux les mêmes départs de Manchester que l'absence de directivité (écart de 0,8 dB au lieu de 2,4 dB). Elle s'applique jusqu'à 5 000 ft et s'efface à 10 000 ft : cet effacement est une hypothèse. Aucune en approche ni pour les avions à hélices. Le temps que met le son à arriver est aussi pris en compte : l'avion est entendu là où il était, pas là où il est.
>
> **23 décembre 2026, palier.** La poussée d'un avion à réaction en palier ou en descente est maintenant estimée avec sa vitesse, sa vitesse verticale et sa hauteur (`ThrustEstimate`, équation B-12 de la directive 2015/996). En palier, elle ajoute 1,7 dB en médiane sur 14 vols réels, 3,2 dB au plus. L'écart de « 5 dB ou plus » cité plus haut venait d'un seul vol d'essai, mesuré 3 à 4 dB au-dessus du calcul officiel. Par rapport à la méthode officielle, le modèle reste 0,5 à 5,3 dB plus bas selon le type, autant à 600 m qu'à 3 000 m : ce reste vient du niveau d'approche de départ, pas de la poussée. L'annexe I de la directive publie les tables par type (LAmax et SEL), ce qui permettrait de le corriger. La poussée en montée reste une estimation fixe.
>
> **23 décembre 2026, tables de la directive.** Pour 62 types, le niveau vient maintenant des tables LAmax de la directive 2015/996 (annexe I), selon la poussée et la distance (`AnpAircraft`). La poussée est estimée aussi en montée, avec la trajectoire, entre 80 % de la poussée de montée et la poussée de décollage nominales. Les autres types gardent leurs niveaux certifiés, en général 1 à 5 dB plus bas en approche et en palier : la comparaison entre un type avec table et un type sans table est donc biaisée. Reste à faire pour Doc 29 : le calcul du SEL par segment et la correction d'installation des moteurs.
>
> **23 décembre 2026, types sans table.** 29 types de plus de 30 t, dont l'A320neo, l'A321neo, l'A330-200 et le 787-9, reprennent les tables d'un avion proche, décalées de l'écart entre leurs certificats (Doc 29, 5e éd., vol. 1, § 6.4.4). Essayée sur 43 types qui ont leur table, la méthode se trompe de 1,1 dB en approche, contre 2,3 avec le certificat. Voir `backend/src/Noise2Quite.Api/Acoustics/Anp/README.md`.

## 1. Réponse courte : pourquoi les atterrissages sortent plus forts que les décollages

À distance égale, un avion au décollage est plus bruyant qu'à l'atterrissage. Les niveaux certifiés du Boeing 737-800 présents dans `noise_raw.csv` le montrent une fois ramenés à la même distance de 300 m :

| Point de certification | Niveau moyen du fichier | Distance réelle avion–micro | Ramené à 300 m |
|---|---|---|---|
| Approche | 96,3 EPNdB | environ 120 m (avion à la verticale) | 88,3 |
| Latéral, pleine poussée | 93,7 EPNdB | environ 450 m | 97,2 |

Le décollage à pleine poussée est donc environ 9 dB plus fort que l'approche à distance égale. Le modèle actuel donne l'inverse. Pour un 737-800 qui survole une station placée sous l'axe de piste (altitude de l'aéroport 187 m, pente d'approche 3°, montée de 10 %) :

| Station à | Arrivée (calcul serveur) | Départ (calcul serveur) | Écart |
|---|---|---|---|
| 2 km | 74,9 dB | 54,1 dB | −20,8 dB |
| 4 km | 71,9 dB | 47,5 dB | −24,4 dB |
| 6 km | 69,7 dB | 43,8 dB | −25,9 dB |
| 8 km | 67,9 dB | 41,1 dB | −26,8 dB |

Cinq causes s'additionnent. Les trois premières suffisent à expliquer l'inversion.

### Cause 1 : la distance de référence de l'approche est fausse (+24,4 dB sur les arrivées)

`AircraftAcousticCalibrator.cs:177` fixe `ApproachRef_m = 2000`. Le commentaire confond la distance entre le micro et le seuil de piste (2 000 m, au sol) avec la distance entre le micro et l'avion. Au point de certification d'approche, l'avion passe à la verticale du micro, à environ 120 m de hauteur. Le modèle considère donc que le niveau certifié est reçu à 2 000 m, alors qu'il l'est à 120 m. Erreur : `20·log10(2000/120) = 24,4 dB` de trop sur toute la phase d'approche.

### Cause 2 : le décollage utilise le plus faible des trois niveaux certifiés

`AircraftAcousticCalibrator.cs:339-344` associe la phase « Takeoff » au niveau de survol (`TakeOff_EPNdB`, 85,1 pour le 737-800). Ce niveau est mesuré à 6,5 km du lâcher des freins, après réduction de poussée, avec un avion déjà haut. Le niveau à pleine poussée est le niveau latéral (93,7). Un avion qui vient de quitter le sol reçoit donc une source 8,6 dB trop faible, associée à une distance de référence de 450 m qui ne correspond pas à la hauteur réelle de survol du point de certification.

### Cause 3 : la directivité retire 13,5 dB à la verticale

`AircraftNoiseModel.cs:37-45` applique une directivité qui va de +6 dB derrière l'avion à −20 dB devant. À la verticale (angle de 90°), elle vaut −13,5 dB. Or les niveaux certifiés sont justement mesurés au passage de l'avion : le modèle ne restitue donc jamais le niveau certifié, même dans la géométrie de certification. Pour l'approche, l'erreur de la cause 1 masque cette perte (+24,4 − 13,5 = +10,9 dB). Pour le décollage, rien ne la compense.

### Cause 4 : la hauteur est mesurée depuis le niveau de la mer

`AircraftNoiseModel.cs:206-209` place l'avion à son altitude au-dessus du niveau de la mer et le récepteur à 4 m. L'altitude du terrain (187 m à Charleroi) n'est jamais retirée. Un avion à 120 m du sol est modélisé à 307 m. Les seuils de phase (`900 m`, `1500 m`, `AircraftAcousticCalibrator.cs:466-469`) sont eux aussi comparés à l'altitude mer.

### Cause 5 : le chemin de données efface la vitesse verticale et sous-échantillonne les départs

- Sur le chemin piloté par le navigateur (celui qui alimente la carte), `traffic-orchestration.service.ts:204-215` envoie `velocity: null` et `verticalRate: null`. Sans vitesse verticale, `PhaseSelector` (`AircraftAcousticCalibrator.cs:499-508`) classe tout avion sous 600 m en « approche », départs compris, puis tout avion entre 600 et 900 m en « décollage ». Sans vitesse, la directivité vaut 0.
- La phase de roulage est exclue (`VirtualNoiseComputerService.cs:229, 344, 649`). La poussée maximale au sol n'est jamais modélisée.
- Les positions arrivent toutes les 30 s. Un départ qui monte vite quitte le rayon d'influence d'une station (1 à 5 km en distance oblique) entre deux échantillons ; une arrivée, basse et lente, y reste plusieurs échantillons.

### Ce qui reste vrai dans la réalité

Sous l'axe d'approche, loin de la piste, les arrivées peuvent réellement dominer : l'avion y est bas (520 m à 10 km) alors qu'un départ est déjà haut. Un modèle correct doit donc donner des départs plus forts près de la piste et sur les côtés, et des arrivées plus présentes dans l'axe à grande distance. Le modèle actuel donne des arrivées plus fortes partout.

## 2. Autres défauts relevés dans le code

| # | Défaut | Où | Effet |
|---|---|---|---|
| A6 | Conversion EPNdB vers niveau instantané de −23 dB, justifiée par une « correction de durée » de +13 dB | `AircraftAcousticCalibrator.cs:57-83, 191` | La correction de durée d'un survol est proche de zéro, pas de +13 dB. Il n'existe pas de conversion simple entre EPNL et LAmax (thèse TU Delft citée en §4). Tous les niveaux sont probablement trop bas d'une dizaine de dB. À confirmer avec des données NPD. |
| A7 | Grandeur calculée non définie : ni pondération A, ni LAmax, ni Leq | tout le modèle, et l'affichage | Les seuils de couleur 45/60/75 ne correspondent à aucun indicateur réglementaire. |
| A8 | Correction de pression de signe opposé entre stations et empreinte | `VirtualNoiseComputerService.cs:829-837` (correct) contre `FootprintProfileService.cs:222-236` (inversé) | Environ 385 m d'écart d'altitude à 990 hPa entre la valeur affichée et le contour dessiné. |
| A9 | Deux modèles de sol différents | `AircraftNoiseModel.GroundEffect_dB` (stations) contre `GroundAbsorptionModel` (empreinte) | 6,5 dB d'écart à 8 km entre la station et le contour. |
| A10 | La clé de cache de l'empreinte ignore le cap de l'avion, alors que le vent est tourné selon ce cap | `FootprintProfileService.cs:294-300, 497-511` | Un contour calculé pour un cap est réutilisé pour un autre. |
| A11 | Saut de source aux changements de phase | `PhaseSelector` | +8,6 dB en franchissant 900 m en montée, +15,6 dB en passant sous 1 500 m en descente (737-800). |
| A12 | Altitude par défaut de 300 m si l'altitude manque | `VirtualNoiseComputerService.cs:233, 348, 419, 653` | Un avion sans altitude devient un survol bas. |
| A13 | Source par défaut de 140 dB en puissance acoustique pour un type inconnu, alors que les types connus utilisent un niveau de pression à une distance de référence | `VirtualNoiseComputerService.cs:89-95` | Deux échelles différentes dans la même somme. |
| A14 | Type d'avion déduit du préfixe de l'indicatif par recherche de sous-chaîne | `VirtualNoiseComputerService.cs:729-737`, `PlanesDatService.cs:63-81` | « BA » peut devenir un BAe 146 : mauvais niveau de source. |
| A15 | Absorption atmosphérique fixe de 0,5 dB/km, sans température ni humidité | `AircraftAcousticCalibrator.cs:279` | Le METAR fournit pourtant température et point de rosée. |
| A16 | Effet du vent linéaire, jusqu'à ±5 dB, sans base publiée | `AircraftNoiseModel.cs:77-89` | Terme absent de la méthode européenne. |
| A17 | Moyenne arithmétique des niveaux certifiés de toutes les variantes d'un type | `NoiseDataService.cs:140-142` | Mélange des masses et motorisations différentes. |
| A18 | Statistiques d'historique : moyenne arithmétique de décibels | `noise-point-popup.component.ts:770-784` | La moyenne correcte est énergétique (Leq). |
| A19 | Horodatage des valeurs à l'heure du calcul, alors que les positions ont 60 à 90 s | `NoiseTickerService.cs:101-123` | Comparaison impossible avec un sonomètre ou une plainte. |
| A20 | Section de configuration `Acoustics:GroundAbsorption` jamais lue | `appsettings.json:39-48` | Réglages sans effet. |

## 3. Cadre européen applicable

- **Directive 2002/49/CE** (bruit dans l'environnement) : définit les indicateurs `Lden` et `Lnight` et impose des cartes de bruit autour des grands aéroports.
- **Directive (UE) 2015/996** : remplace l'annexe II de la directive 2002/49/CE par les méthodes communes CNOSSOS-EU. Sa section 2.6 traite du bruit des avions et son appendice I fournit les données de bruit et de performance. Le module avion repose sur la méthode ECAC Doc 29.
- **Directive déléguée (UE) 2021/1226** : met à jour cette annexe II ; application au plus tard le 31 décembre 2021.
- **Directive (UE) 2020/367** : modifie l'annexe III (méthodes d'évaluation des effets nuisibles).
- **ECAC Doc 29, 5e édition** : endossée le 19 mai 2026, elle remplace la 4e édition de 2016. Le volume 2 décrit le calcul : tables bruit-puissance-distance (NPD), correction d'installation moteur, atténuation latérale, correction de segment fini, directivité au début du roulage.
- **Règlement (UE) n° 598/2014** : charge l'AESA de collecter et publier les données de bruit et de performance des avions (base ANP).
- **Wallonie** : le plan d'exposition au bruit définit quatre zones par leur `Lden` (A' ≥ 70 dB(A), B' 66–70, C' 61–66, D' 56–61). Un arrêté ministériel fixe l'emplacement des sonomètres officiels.

Conséquence : pour être comparable aux cartes officielles et aux sonomètres wallons, Noise2Quite doit produire `LAmax` et `SEL` par survol, puis `LAeq`, `Lden` et `Lnight` par station.

## 4. Ce que dit la littérature récente

- **Pretto, Dorbolò, Giannattasio, Zanon (2024)**, *Transportation Research Part D* : reconstruit les opérations et prédit le bruit d'aéroport à partir de données de suivi de vol à haute résolution, avec une méthode Doc 29 modifiée. C'est le cas d'usage de Noise2Quite.
- **Soares Roque et Reichmuth (2024-2025)**, *Journal of Open Aviation Science* : chaîne automatique ADS-B vers bruit, validée à Cologne-Bonn. Écart moyen de 0 à 3 dB(A) avec les stations de mesure.
- **Travaux de TU Delft sur Doc 29 à Schiphol (2024)** : des tables NPD recalées sur les mesures alignent les niveaux moyens des départs et réduisent l'écart-type de 25 %. Une étude note que la résolution temporelle de l'ADS-B public (15 s) limite la précision.
- **Estimation de la poussée** : une méthode ADS-B + BADA atteint 11 % d'écart absolu moyen ; une méthode acoustique par les raies de soufflante atteint 4 %.
- **Sun, Hoekstra, Ellerbroek (2020)**, *Aerospace* : OpenAP, modèle de performance ouvert, avec un module de poussée au décollage et en montée.
- **Simons et al. (2022)**, *Transportation Research Part D* : comparaison modèle–mesures autour de Schiphol de 2012 à 2018 ; l'écart se réduit au fil des années.
- **Thèse TU Delft** sur les relations entre EPNL, LA et SEL : il n'existe pas de conversion directe entre EPNL et niveau pondéré A.

### Ce qu'une station de mesure écoute

Le micro capte de tous les côtés. Ce qui est limité, c'est la partie du ciel où sa mesure est fiable. Les textes la décrivent par un angle au-dessus de l'horizon, donc par un cône vertical dont la pointe est au micro :

| Source | Hauteur minimale au-dessus de l'horizon | Demi-angle du cône | Ce qui est demandé |
|---|---|---|---|
| CAA britannique (2018), d'après ISO 20906 § 4.2 | 20° | 70° | Vue dégagée pendant que l'avion approche et s'éloigne |
| Bulletin officiel français (2016), avions légers | 15° | 75° | Aucun obstacle dans ce cône |
| Airservices Australia, d'après ISO 20906 | 30°, idéalement 60° | 60°, idéalement 30° | Avion à cette hauteur |
| CAA britannique, pratique courante | 60° | 30° | Passages plus bas rejetés, au point le plus proche |

Le texte de la norme ISO 20906, payant, n'a pas été lu : ces valeurs viennent de documents qui la citent. Aucun texte de l'ACNUSA ou de l'ACNAW sur ce cône n'a été trouvé.

Depuis le 23 décembre 2026, chaque station du logiciel a un cône (`ListeningCone`) au lieu d'un rayon :

- demi-angle de 80° (70° jusqu'au 25 décembre 2026) et longueur de 5 km par défaut (`TrafficPoller:AirportReference`), modifiables station par station dans l'administration, onglet « Stations » ; 90° redonne l'ancien comportement ;
- l'angle est celui d'où le son arrive, donc de l'endroit où l'avion était quand il l'a émis ;
- un avion hors du cône n'est pas compté ; le niveau d'un avion dans le cône ne change pas.

Exception : la station F119 (Ransart) a un cône de 90°. Elle est à 360 m de l'axe de la piste ; avec le trafic simulé, les avions y passent à moins de 7° au-dessus de l'horizon, jusqu'à 69 dB(A). Avec 70°, elle n'entendrait plus rien ; avec 80°, elle passerait de 4 458 à 270 passages sur 30 jours.

Pourquoi 80° : les 70° de la norme valent pour un vrai microphone, gêné par les bâtiments et les autres bruits. Une station calculée n'a pas ces gênes. Essai sur 30 jours (25 novembre au 24 décembre 2026) : avec 70°, F102 n'entendait aucun des 83 passages du 6 décembre (Lden 8 dB au lieu de 49,6). Le Lden moyen des 16 stations change de 0 à +0,5 dB avec 80° ; 85° n'ajoute que 0,1 dB environ.

Réglages avancés d'une station (`StationSettings`) : hauteur du microphone, part de sol absorbant, correction en dB, niveau et durée à partir desquels un avion compte comme un passage. Avec les valeurs par défaut, les niveaux ne changent pas.

## 5. Changements proposés

### Étape A : corrections immédiates, sans nouvelle donnée (quelques jours)

1. Distance de référence de l'approche : 120 m au lieu de 2 000 m.
2. Décollage : utiliser le niveau latéral (pleine poussée, référence 450 m) du lâcher des freins jusqu'à la réduction de poussée, puis le niveau de survol avec une distance de référence égale à la hauteur réelle au point de certification (à calibrer par classe d'avion).
3. Hauteurs au-dessus du sol : soustraire l'altitude de l'aéroport ; utiliser l'altitude géométrique d'OpenSky (champ 13) quand elle existe.
4. Directivité : la ramener à 0 dB à la verticale et borner son amplitude, en attendant l'étape B.
5. Transmettre vitesse, vitesse verticale et état au sol jusqu'au calcul, et faire le calcul côté serveur uniquement.
6. Un seul modèle de sol et une seule correction de pression pour les stations et l'empreinte.
7. Interpoler la trajectoire à 1–4 s avant d'appliquer le rayon d'influence ; inclure le roulage au décollage.
8. Nommer la grandeur affichée (provisoirement « niveau instantané estimé, dB ») tant que l'étape B n'est pas faite.

### Étape B : méthode européenne (Doc 29 / CNOSSOS-EU)

1. Remplacer la source ponctuelle par les tables NPD de la base ANP de l'AESA : `LAmax` et `SEL` en fonction de la poussée et de la distance, par type d'avion et par mode (arrivée, départ).
2. Estimer la poussée à partir de la trajectoire (profils par défaut de l'ANP, ou OpenAP).
3. Appliquer les corrections du volume 2 : installation moteur, atténuation latérale, segment fini, vitesse, directivité au début du roulage.
4. Calculer par station et par survol `LAmax` et `SEL`, puis `LAeq`, `Lden`, `Lnight`.
5. Calculer l'absorption atmosphérique avec la température et l'humidité du METAR.

Point d'attention : la base ANP est distribuée par l'AESA sous conditions d'utilisation, sur demande. Ces conditions sont à lire avant toute redistribution ; les fichiers ne doivent pas être ajoutés au dépôt public sans vérification.

### Étape C : validation

1. Jeux d'essai de référence : la géométrie de certification doit redonner le niveau attendu, et un départ doit être plus fort qu'une arrivée à distance égale.
2. Comparer aux sonomètres officiels wallons : plusieurs stations virtuelles portent déjà un identifiant de sonomètre (par exemple « F103 »). Objectif réaliste d'après la littérature : écart moyen inférieur à 3 dB(A) sur `LAmax` par survol.
3. Publier l'incertitude à côté de chaque valeur.

## Sources

- [Directive (UE) 2015/996, texte et appendices](https://www.legislation.gov.uk/eudr/2015/996/introduction)
- [Directive déléguée (UE) 2021/1226](https://eur-lex.europa.eu/eli/dir_del/2021/1226/oj/eng)
- [Directive 2002/49/CE, page de la Commission](https://environment.ec.europa.eu/topics/noise/environmental-noise-directive_en)
- [ECAC Doc 29, 5e édition, volume 2](https://ecac-ceac.org/images/documents/ECAC-CEAC-DOC_29_5th_Edition-REPORT_ON_STANDARD_METHOD_OF_COMPUTING_NOISE_CONTOURS_AROUND_CIVIL_AIRPORTS-Volume_2-TECHNICAL_GUIDE.pdf)
- [AESA, données ANP](https://www.easa.europa.eu/en/domains/environment/policy-support-and-research/aircraft-noise-and-performance-anp-data/anp-legacy-data)
- [OACI, points de mesure de la certification acoustique](https://www.icao.int/environmental-protection/Pages/Reduction-of-Noise-at-Source.aspx)
- [Pretto et al., 2024](https://air.uniud.it/retrieve/eecc357d-4460-4d82-9d84-e1b58313d4cc/1-s2.0-S1361920924003547-main.pdf)
- [Soares Roque et Reichmuth, JOAS](https://journals.open.tudelft.nl/joas/article/view/7901)
- [TU Delft, poussée et masse pour les modèles Doc 29](https://repository.tudelft.nl/record/uuid:85eaf1b8-0022-4d38-9cd5-6dc3421cd6c4)
- [Simons et al., 2022](https://repository.tudelft.nl/record/uuid:4bf41282-9905-46f7-b01c-ca829f163e41)
- [OpenAP](https://github.com/junzis/openap)
- [CAA britannique, comparer les niveaux calculés aux mesures (2018)](https://zoek.officielebekendmakingen.nl/blg-875159.pdf)
- [Airservices Australia, mesure du bruit des avions](https://www.airservicesaustralia.com/community/environment/aircraft-noise/monitoring-aircraft-noise/)
- [Bulletin officiel, protocole CALIPSO (2016)](https://www.bulletin-officiel.developpement-durable.gouv.fr/documents/Bulletinofficiel-0029303/met_20160013_0000_0027.pdf)
- [Loi wallonne relative à la lutte contre le bruit](https://wallex.wallonie.be/files/pdfs/23/10598_Loi_relative_%c3%a0_la_lutte_contre_le_bruit_01-01-2026-.pdf)
- [Arrêté de localisation des sonomètres wallons](https://wallex.wallonie.be/files/pdfs/14/70235_Arr%c3%aat%c3%a9_minist%c3%a9riel_modifiant_l'arr%c3%aat%c3%a9_minist%c3%a9riel_du_29_mars_2019_de_localisation_des_sonom%c3%a8tres_sur_les_a%c3%a9roports_wallons_17-06-2022-.pdf)
