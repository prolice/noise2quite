# Bilan de nuit et indicateurs de calme

> **But :** dire à un riverain, en une phrase puis en détail, combien d'avions ont été entendus la nuit à une station, le plus fort, et la plus longue période sans avion.
> **Rédigé :** 2 janvier 2027. **État :** PR 1 et 2 codées (version 0.57.0-alpha) ; PR 3 et 4 à faire. Les quatre propositions de la fin sont acceptées (2 janvier 2027).
> **Issues :** #183 (bilan de nuit), #184 (indicateurs d'événements et de calme).

## Ce qui existe, ce qui manque

| Sujet | Aujourd'hui | Conséquence |
|---|---|---|
| Passages | `StationNoise.Levels.Passes` : heure, LAmax, SEL, distance, durée de chaque avion | Rien à recalculer : tout se déduit de ce qui est enregistré |
| Chaque seconde | `StationNoise.Runs`, et les trous dans `Gaps` ; gardés comme les trajectoires (`KeptDays`) | Donne les minutes au-dessus d'un seuil |
| Résumé d'un jour | `NoiseDay` : énergie par heure, Lden, nombre de passages ; 400 jours | À compléter, pour garder les indicateurs plus d'un an |
| Comptage par seuil | 60 à 80 dB par période, en C# (`AirportReportService.Sum`) et dans le navigateur (`noise-report.ts`) | Existe dans les deux PDF ; absent de l'onglet Lden |
| Repères de l'OMS | 45 dB Lden et 40 dB Lnight, dans le guide et le rapport d'aéroport | À reprendre dans le graphique de l'onglet |
| Calme | Rien | À créer |

## Trois contraintes trouvées dans le code

**1. « La nuit qui vient de finir » n'est pas disponible le matin.** Les vols sont enregistrés par jour UTC. Le 2 janvier au matin, l'archive s'arrête au mieux au 1er janvier à minuit UTC, soit 1 h à Charleroi en hiver (2 h en été). La dernière nuit complète est donc celle du 31 décembre au 1er janvier. L'écran doit dire « dernière nuit complète » avec ses deux dates, jamais « cette nuit ».

**2. Une nuit chevauche deux jours enregistrés.** De 23 h à 7 h, elle prend la fin d'un jour et le début du suivant. Il faut lire les deux, et recoller un passage coupé à minuit (le navigateur le fait déjà dans `joinPasses`, pas le serveur). Ce n'est pas la nuit du Lnight d'un jour civil (0 h à 7 h, puis 23 h à 24 h) : les deux chiffres peuvent différer, et l'aide doit l'expliquer.

**3. Un visiteur sans compte ne voit que la veille.** La nuit commence une heure avant cette limite. Voir la décision 1.

## Définitions

- **Nuit du J au J+1 :** de 23 h le jour J à 7 h le lendemain, heure de l'aéroport. Elle dure 7 ou 9 heures aux changements d'heure.
- **NA60, NA65, NA70 :** nombre de passages dont le LAmax atteint 60, 65, 70 dB(A). Un passage compte à l'heure de son maximum.
  - Le seuil de passage d'une station se règle de 35 à 80 dB, et sa durée minimale de 1 à 60 s. Au-dessus de 60 dB, le NA60 serait sous-compté : il est alors « non disponible », pas zéro.
- **Minutes au-dessus d'un seuil :** secondes où le niveau total atteint le seuil, divisées par 60.
- **Plus long calme :** plus long intervalle sans aucun passage compté.
  - Un trou de données l'interrompt : on ne sait pas, ce n'est pas du calme.
  - Il se dit « sans avion entendu », jamais « silence » : le modèle ne connaît que les avions, dans le cône de la station.
- **Heures sans avion :** heures entièrement couvertes par des données, sans aucun passage, même en partie.
- **Nuit incomplète :** sous 90 % de données, les chiffres sont affichés avec la part couverte, et la nuit ne compte ni dans une moyenne ni dans un classement.

### Écarté : le ratio d'intermittence

Il compare l'énergie des événements à celle du bruit **total**. Le modèle ne calcule que les avions, sans bruit de fond : le ratio serait presque toujours proche de 100 % et ne distinguerait rien. Il demanderait une mesure du bruit ambiant. À noter dans #184. Ce raisonnement n'a pas été vérifié sur des données, et la définition d'origine reste à relire.

Écartée aussi, comme le demande #183 : toute probabilité de réveil.

## PR 1 : le calcul et la route

- `NoiseEvents` (`Noise2Quite.Api/Services`) : fonctions pures, de `StationNoise` vers les indicateurs, avec recollage des passages à minuit. `AirportReportService.Sum` garde son propre comptage par seuil ; à réunir dans la PR 4.
- `GET /api/history/points/{id}/night?date=J` ; sans `date`, la dernière nuit complète.
  - Réponse : dates, part de données, Leq de la nuit, NA60/65/70, minutes au-dessus, passages, le plus fort, plus long calme (début et fin), heures sans avion, trous.
- **Station publique :** `SavedDayAsync` des deux jours, sans calcul. Si un jour manque, la réponse le dit ; elle ne lance pas un calcul sur le petit serveur.
- **Point privé :** `StationAsync` sur les 8 heures seulement, mis en cache, sous `RateLimits.Expensive`. Le point privé d'un autre reste un 404 (`Find(id, user.Id())`).
- Route publique : `.AllowAnonymous()` sur la route elle-même, et dans `RouteAccessTests`.

**Tests :** passage à cheval sur minuit compté une fois ; trou au milieu d'un calme ; nuit sans avion ; nuits de 7 et 9 heures ; seuil de station au-dessus de 60 dB ; limite d'un visiteur ; point privé d'autrui.

## PR 2 : l'écran

- Onglet **Nuit** dans la fenêtre d'une station (`noise-point-popup`), composant `noise-night` à côté de `noise-period`. La barre a déjà cinq onglets : vérifier la largeur sur téléphone et en allemand.
- Dans cet ordre :
  1. Une phrase : « Nuit du 31 au 1er : 7 avions entendus, le plus fort à 71 dB(A) à 5 h 42. Plus long moment sans avion : 3 h 10, à partir de 1 h 05. » (chiffres d'exemple)
  2. Une frise de 23 h à 7 h : un trait par passage, haut comme son LAmax ; calme le plus long souligné ; trous hachurés.
  3. NA60, NA65, NA70 et minutes au-dessus, avec le choix du seuil de la liste.
  4. La liste des passages ; un clic ouvre le rejeu à cette heure.
  5. « Calculé, non mesuré » et la part de données.
- Onglet Lden : lignes de repère de l'OMS à 45 dB, appelées « recommandation », jamais « limite ».
- Aide (`app-help`), textes en quatre langues, lecture au clavier, note de version du site.

## PR 3 : plus d'un an de nuits

- `NoiseDay` et `DayDocument` reçoivent un champ facultatif `Events` : par période, NA60/65/70, minutes au-dessus, plus long calme ; et la nuit qui se termine ce matin-là.
- L'agent le remplit en enregistrant un jour. Pour les jours déjà là, il le déduit du détail enregistré, **sans recalculer le bruit**, comme il le fait pour `NoiseLinks`. Les jours dont le détail a déjà expiré restent vides.
- Si le jour précédent manque, la nuit reste vide et se complète à un passage suivant.
- **Ne pas** augmenter `CosmosTrackStore.Version` (tous les vols seraient relus) ni `ModelVersion` (tout le bruit serait recalculé).
- `GET …/levels` renvoie ces champs ; l'onglet Nuit montre les 7, 30 ou 365 dernières nuits, et l'onglet Lden les NA par jour.
- Notes de version du site **et** de l'agent. L'agent se déploie à part : le site doit accepter des champs absents.

## PR 4 : les rapports

- PDF d'une station, d'une adresse et de l'aéroport : plus long calme, heures sans avion, minutes au-dessus, noms NA60/65/70.
- `noise-report.ts` calcule dans le navigateur, pour une période libre : mêmes exemples de test que `NoiseEvents`, pour que les deux donnent les mêmes chiffres.
- Mettre à jour `EQUATIONS`, le texte de `noise-report-pdf.ts`, la documentation publique et `CLAUDE.md`.

## Vérifications avant la mise en ligne

- Sur sept nuits d'une station de Charleroi, recompter à la main depuis l'onglet Historique : même nombre de passages, même maximum.
- Comparer le Leq des heures de nuit avec celui du PDF pour la même période.
- Une nuit avec un trou ne paraît jamais calme.
- Temps de réponse de la route sur le serveur gratuit, à froid et en cache.

## Ordre

| PR | Utile seule ? | Agent à déployer ? |
|---|---|---|
| 1 + 2 | **Oui : première version en ligne** | Non |
| 3 | Oui : historique des nuits | Oui |
| 4 | Oui | Non |

#183 se ferme après la PR 2, #184 après la PR 4.

## Décisions prises

1. **Visiteurs sans compte ?** Proposition : la dernière nuit complète pour tous, les autres avec un compte. Cela ouvre une exception d'une heure à `GuestDays`, limitée à cette route.
2. **Ratio d'intermittence ?** Proposition : l'écarter, pour la raison donnée plus haut.
3. **Seuil de la liste par défaut ?** Proposition : 60 dB(A) à l'extérieur, avec le nombre total de passages toujours visible.
4. **Points privés dès la PR 1 ?** Proposition : oui, la dernière nuit seulement. Les stations publiques seules si le temps mesuré en ligne est trop long.
