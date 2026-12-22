# Plan de mise à niveau de Noise2Quite

Date : 22 décembre 2026. Base : revue complète du code au commit `4d80021`.
Documents liés : [revue acoustique](../review/ACOUSTIC_REVIEW.md), [revue de code précédente](../review/CODE_REVIEW.md), [revue des trajectoires](../review/TRACKS_REVIEW.md).

## 1. Règles du plan

| Rang | Règle | Conséquence |
|---|---|---|
| 0 | Coût le plus proche possible de zéro | Aucune ressource facturée en permanence. Tout composant payant doit être justifié par écrit. |
| 1 | Architecture de production | Pas d'état en mémoire seulement, déploiement reproductible, secrets hors du code, supervision, sauvegarde. |
| 2 | Meilleur composant Azure pour chaque tâche | Un composant par besoin, choisi dans le tableau du §3. |
| 3 | Tout constat est une issue | 99 issues, classées par jalon, priorité et effort (§6). |

## 2. État des lieux

- **Azure** : toutes les ressources ont été supprimées le 22 décembre 2026. Rien n'est en ligne. Coût actuel : 0 €.
- **Dépôt** : public depuis le 22 décembre 2026, historique réécrit sans secret ni base de données.
- **CI** : le build backend et le build frontend ne peuvent pas passer en l'état (2 issues critiques).
- **Tests** : 314 cas backend et 300 cas frontend comptés statiquement. Ils n'ont pas été exécutés pendant la revue (SDK .NET 8 absent du poste).
- **Socle** : .NET 8 n'est plus supporté depuis le 10 novembre 2026.
- **Modèle acoustique** : il donne des atterrissages plus forts que les décollages de 20 à 27 dB sous l'axe de piste, à cause de cinq erreurs identifiées.
- **Sécurité** : plusieurs routes d'écriture sont anonymes. Sans gravité aujourd'hui, puisque rien n'est déployé ; à corriger avant toute remise en ligne.

## 3. Architecture cible

### Principe : calculer une fois, servir des fichiers

Aujourd'hui, un processus permanent garde tout en mémoire et chaque navigateur déclenche ses propres calculs (environ 115 requêtes par minute et par onglet). La cible inverse ce schéma : une fonction planifiée calcule un instantané pour tous les visiteurs, et le navigateur lit un fichier.

```mermaid
flowchart LR
    A[Source ADS-B<br/>OpenSky] -->|toutes les 30 s| F[Azure Functions<br/>déclencheur horaire<br/>Flex Consumption]
    M[METAR] --> F
    F -->|instantané JSON| B[(Blob Storage)]
    F -->|agrégats par minute<br/>survols LAmax / SEL| T[(Table Storage)]
    B --> W[Static Web Apps<br/>plan gratuit<br/>Angular]
    T --> H[Functions HTTP<br/>historique, administration]
    H --> W
    E[Entra External ID] -.->|jeton| H
    K[Key Vault] -.-> F
    F -.-> I[Application Insights<br/>plafonné]
```

### Choix des composants

| Besoin | Composant retenu | Pourquoi | Coût mensuel attendu |
|---|---|---|---|
| Interface web | Static Web Apps, plan gratuit | Hébergement statique, certificat et domaine personnalisé inclus | 0 € |
| Ingestion et calcul | Azure Functions, plan Flex Consumption, déclencheur horaire | Facturé à l'exécution, aucune instance permanente | 0 € dans le quota gratuit |
| Instantané temps réel | Blob Storage (un fichier JSON, cache de 15 s) | Lecture directe par le navigateur, sans calcul | quelques centimes |
| Historique | Table Storage (une entité par station et par heure) | Le stockage le moins cher pour des séries simples | quelques centimes |
| Lecture d'historique, administration | Functions HTTP dans la même application | Même quota gratuit | 0 € |
| Comptes | Microsoft Entra External ID | Supprime tout le code d'authentification maison | 0 € au volume attendu (à confirmer) |
| Secrets | Key Vault et identité managée | Aucun secret dans le code ni dans GitHub | quelques centimes |
| Supervision | Application Insights avec plafond journalier et échantillonnage | Plafond réglé sous le quota gratuit | 0 € |
| CI/CD | GitHub Actions avec OIDC | Gratuit pour un dépôt public | 0 € |
| Infrastructure | Bicep, déployé par la CI | Déjà présent, à réécrire | 0 € |

**Coût total visé : moins de 1 € par mois**, entièrement dû au stockage. Un budget Azure de 5 € avec alerte à 50 % sert de garde-fou.

### Vérification du quota gratuit des Functions

Chiffres confirmés sur la page de tarification : 250 000 exécutions et 100 000 Go-secondes gratuites par mois et par abonnement en Flex Consumption.

| Hypothèse | Exécutions par mois | Go-secondes par mois | Dans le quota |
|---|---|---|---|
| Toutes les 30 s, 24 h/24, 1 s à 512 Mo | 86 400 | 43 200 | oui |
| Toutes les 30 s, 24 h/24, 2 s à 512 Mo | 86 400 | 86 400 | oui, marge faible |
| Toutes les 30 s de 6 h à 23 h 30, toutes les 5 min la nuit, 2 s | environ 66 000 | environ 66 000 | oui |

La durée d'exécution est une hypothèse : elle doit être mesurée. Si elle dépasse 2 s, on allonge l'intervalle la nuit. Le quota gratuit ne s'applique pas aux instances « toujours prêtes » : ne pas en activer.

### Variantes écartées

| Variante | Raison de l'écart |
|---|---|
| App Service F1 (ancien choix) | Pas de maintien en activité, quota de processeur journalier, pas de garantie de service : incompatible avec un traitement permanent. |
| App Service B1 | Facturé chaque mois en permanence. |
| Container Apps avec une instance permanente | Le quota gratuit (180 000 vCPU-secondes par mois) ne couvre pas un quart de processeur allumé en continu. |
| Static Web Apps Standard | Payant ; inutile si l'authentification est validée dans les Functions. |
| Azure SQL ou Cosmos DB | Niveaux gratuits réels (100 000 vCore-secondes et 32 Go ; 1 000 RU/s et 25 Go), mais surdimensionnés pour des séries par station. À reconsidérer si des requêtes complexes apparaissent. |
| SignalR ou WebSocket | Les données changent toutes les 30 s : un fichier mis en cache suffit. |

### Points à confirmer avant de construire

- Quotas gratuits d'Entra External ID et d'Application Insights : non confirmés par la recherche du jour, à lire sur les pages de tarification.
- Limites du plan gratuit de Static Web Apps (bande passante, domaines) : idem.
- Conditions d'utilisation d'OpenSky pour un service public, et accès depuis les adresses Azure.
- Durée réelle d'une exécution de la fonction de calcul.

## 4. Phases

| Phase | Objectif | Critère de sortie | Issues | Effort indicatif |
|---|---|---|---|---|
| 0 | Hygiène du dépôt public | Identifiants renouvelés, licence, gouvernance | 5 | 2 jours |
| 1 | CI et build au vert | Les deux builds et tous les tests passent sur GitHub, .NET 10 | 10 | 1 à 2 semaines |
| 2 | Justesse acoustique, correctifs immédiats | Un départ est plus fort qu'une arrivée à distance égale ; la géométrie de certification redonne le niveau attendu | 19 | 2 semaines |
| 3 | Fiabilité du pipeline de données | Plus de valeur figée ni d'avion fantôme ; mémoire sous 200 Mo | 25 | 3 à 4 semaines |
| 4 | Sécurité de l'API et des comptes | Aucune route d'écriture anonyme ; politique de repli en place | 18 | 2 à 3 semaines |
| 5 | Architecture Azure cible | Service en ligne pour moins de 1 € par mois, déployé par la CI | 7 | 3 à 4 semaines |
| 6 | Méthode européenne Doc 29 / CNOSSOS-EU | `LAmax`, `SEL`, `Lden`, `Lnight` par station ; écart moyen aux sonomètres inférieur à 3 dB(A) | 6 | 6 à 8 semaines |
| 7 | Frontend, qualité et dette | Moins de 5 requêtes par minute et par onglet ; composant carte découpé | 9 | 4 semaines |

Les efforts sont des ordres de grandeur pour une personne, à affiner à l'ouverture de chaque phase.

### Ordre et dépendances

1. Les phases 0 et 1 passent en premier : sans CI, aucun correctif n'est vérifiable.
2. La phase 2 vient ensuite, parce qu'elle corrige le résultat visible du produit avec peu de code.
3. La phase 5 remplace une grande partie du code visé par les phases 3 et 4. Avant de corriger une issue de ces phases, vérifier si le composant survit à la cible :
   - **survit** : ingestion, découpage en vols, lissage, modèle acoustique, identification du type d'avion ;
   - **disparaît** : comptes et jetons maison, caches de niveau 1 et 2 pilotés par le client, historique en liste chaînée, routes de calcul déclenchées par le navigateur.
   Pour ce qui disparaît, l'issue se ferme par la suppression du code.
4. La phase 6 dépend de l'accès aux données ANP de l'AESA : faire la demande dès la phase 0.
5. La phase 7 se mène en parallèle de la phase 5, puisque le frontend doit de toute façon lire le nouvel instantané.

## 5. Risques

| Risque | Parade |
|---|---|
| OpenSky refuse l'usage ou les adresses Azure | Interface `IAdsbSource`, alternative adsb.lol ou récepteur local |
| Les données ANP ne peuvent pas être publiées | Les charger depuis un stockage privé au déploiement |
| La durée de calcul dépasse le quota gratuit | Intervalle adaptatif ; calcul limité aux avions sous 3 000 m dans la zone |
| Aucune mesure réelle pour valider | Demander les mesures des sonomètres officiels ; à défaut, valider sur les cas de certification |
| Régression pendant la migration | Tests de référence acoustiques écrits en phase 2, avant tout changement de structure |

## 6. Issues par phase

### Phase 0 – Hygiène du dépôt public

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#1](https://github.com/prolice/noise2quite/issues/1) | Renouveler les identifiants OpenSky et supprimer les secrets GitHub obsolètes | critique | S |
| [#2](https://github.com/prolice/noise2quite/issues/2) | Ajouter une licence et les attributions des jeux de données | haute | S |
| [#3](https://github.com/prolice/noise2quite/issues/3) | Ajouter SECURITY.md, CODEOWNERS, modèles d'issue et de PR, Dependabot | moyenne | S |
| [#4](https://github.com/prolice/noise2quite/issues/4) | Retirer du dépôt les fichiers qui n'ont pas à y être | basse | S |
| [#5](https://github.com/prolice/noise2quite/issues/5) | Corriger la documentation contradictoire et les commentaires périmés | moyenne | M |

### Phase 1 – CI et build au vert

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#6](https://github.com/prolice/noise2quite/issues/6) | CI backend : `dotnet restore` est lancé dans un dossier sans fichier solution | critique | S |
| [#7](https://github.com/prolice/noise2quite/issues/7) | CI frontend : `npm ci` échoue sous Linux à cause de binaires Windows déclarés en dépendances | critique | S |
| [#8](https://github.com/prolice/noise2quite/issues/8) | CI : `ng lint` n'a pas de cible et l'étape ignore les erreurs | moyenne | S |
| [#9](https://github.com/prolice/noise2quite/issues/9) | Durcir le workflow GitHub Actions | haute | M |
| [#10](https://github.com/prolice/noise2quite/issues/10) | Ajouter CodeQL, l'audit des dépendances et la couverture de tests à la CI | moyenne | S |
| [#11](https://github.com/prolice/noise2quite/issues/11) | Migrer de .NET 8 vers .NET 10 LTS | haute | M |
| [#12](https://github.com/prolice/noise2quite/issues/12) | Fixer les versions NuGet et mettre à jour la pile de tests | moyenne | S |
| [#13](https://github.com/prolice/noise2quite/issues/13) | Nettoyer les dépendances du frontend | basse | S |
| [#14](https://github.com/prolice/noise2quite/issues/14) | Tests backend : combler les zones non testées et fiabiliser l'existant | moyenne | L |
| [#15](https://github.com/prolice/noise2quite/issues/15) | Tests frontend : supprimer les tests tautologiques et couvrir les services critiques | moyenne | M |

### Phase 2 – Justesse acoustique (correctifs immédiats)

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#16](https://github.com/prolice/noise2quite/issues/16) | Acoustique : la distance de référence de l'approche vaut 2 000 m au lieu d'environ 120 m | critique | S |
| [#17](https://github.com/prolice/noise2quite/issues/17) | Acoustique : la phase de décollage utilise le niveau de survol après réduction de poussée | critique | S |
| [#18](https://github.com/prolice/noise2quite/issues/18) | Acoustique : la directivité retire 13,5 dB quand l'avion est à la verticale | critique | S |
| [#19](https://github.com/prolice/noise2quite/issues/19) | Acoustique : hauteurs et seuils de phase mesurés depuis le niveau de la mer | critique | M |
| [#20](https://github.com/prolice/noise2quite/issues/20) | Lire l'altitude géométrique d'OpenSky et supprimer l'altitude par défaut de 300 m | haute | M |
| [#21](https://github.com/prolice/noise2quite/issues/21) | Le frontend envoie vitesse et vitesse verticale à `null` au calcul de bruit | critique | S |
| [#22](https://github.com/prolice/noise2quite/issues/22) | Le roulage au décollage est exclu et les départs sont sous-échantillonnés | haute | M |
| [#23](https://github.com/prolice/noise2quite/issues/23) | Le calcul à 1 Hz recalcule 30 fois les mêmes positions | haute | M |
| [#24](https://github.com/prolice/noise2quite/issues/24) | Acoustique : la conversion EPNdB → niveau instantané de −23 dB n'est pas justifiée et la grandeur affichée n'est pas définie | haute | M |
| [#25](https://github.com/prolice/noise2quite/issues/25) | Acoustique : la correction de pression a un signe opposé dans le calcul d'empreinte | haute | S |
| [#26](https://github.com/prolice/noise2quite/issues/26) | Acoustique : deux modèles d'effet de sol différents pour les stations et pour l'empreinte | moyenne | M |
| [#27](https://github.com/prolice/noise2quite/issues/27) | Acoustique : la clé de cache de l'empreinte ignore le cap de l'avion | moyenne | S |
| [#28](https://github.com/prolice/noise2quite/issues/28) | Acoustique : le niveau de source saute brutalement aux changements de phase | moyenne | M |
| [#29](https://github.com/prolice/noise2quite/issues/29) | Acoustique : la source par défaut mélange puissance acoustique et pression acoustique | moyenne | S |
| [#30](https://github.com/prolice/noise2quite/issues/30) | Identification du type d'avion : correspondances approximatives qui attribuent un mauvais type | moyenne | S |
| [#31](https://github.com/prolice/noise2quite/issues/31) | Acoustique : les niveaux certifiés de toutes les variantes d'un type sont moyennés arithmétiquement | basse | S |
| [#32](https://github.com/prolice/noise2quite/issues/32) | Les statistiques d'historique font une moyenne arithmétique de décibels | haute | S |
| [#33](https://github.com/prolice/noise2quite/issues/33) | Le rayon d'influence et le METAR restent liés à Charleroi après un changement d'aéroport | moyenne | S |
| [#34](https://github.com/prolice/noise2quite/issues/34) | Afficher les unités et la signification des seuils de bruit | basse | S |

### Phase 3 – Fiabilité du pipeline de données

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#35](https://github.com/prolice/noise2quite/issues/35) | Valeurs de bruit figées quand OpenSky ne répond plus ou qu'il n'y a plus d'avion | haute | S |
| [#36](https://github.com/prolice/noise2quite/issues/36) | Les positions et les valeurs de bruit sont horodatées à l'heure de réception | haute | M |
| [#37](https://github.com/prolice/noise2quite/issues/37) | Pas de découpage en vols : le lissage traverse des trous de plusieurs heures | haute | M |
| [#38](https://github.com/prolice/noise2quite/issues/38) | Historique de bruit : 24 h à 1 Hz en mémoire, copié en entier pour un simple comptage | critique | M |
| [#39](https://github.com/prolice/noise2quite/issues/39) | Base avions OpenSky : 105 Mo dans git, chargée en entier en mémoire au démarrage | critique | M |
| [#40](https://github.com/prolice/noise2quite/issues/40) | La lecture du CSV avions n'est pas une vraie lecture CSV | basse | S |
| [#41](https://github.com/prolice/noise2quite/issues/41) | Les clients HTTP configurés sont remplacés par des singletons non configurés | haute | S |
| [#42](https://github.com/prolice/noise2quite/issues/42) | Les caches Planespotters et drapeaux sont recréés à chaque requête ; d'autres caches ne sont pas bornés | haute | S |
| [#43](https://github.com/prolice/noise2quite/issues/43) | Wikidata : chaque recherche relance la requête complète après un échec | haute | M |
| [#44](https://github.com/prolice/noise2quite/issues/44) | Avions fantômes : le cache de niveau 1 ne retire jamais un avion parti | haute | S |
| [#45](https://github.com/prolice/noise2quite/issues/45) | L'attente de limitation OpenSky bloque les requêtes HTTP entrantes | haute | S |
| [#46](https://github.com/prolice/noise2quite/issues/46) | Aucun budget de crédits OpenSky : interrogation permanente et sans repli | haute | M |
| [#47](https://github.com/prolice/noise2quite/issues/47) | Le cap est moyenné linéairement : 359° et 1° donnent 180° | moyenne | S |
| [#48](https://github.com/prolice/noise2quite/issues/48) | Le seuil de vitesse aberrante vaut 100 km/min, soit environ Mach 5 | moyenne | S |
| [#49](https://github.com/prolice/noise2quite/issues/49) | L'instantané lissé est un état global modifié par un paramètre du client | moyenne | M |
| [#50](https://github.com/prolice/noise2quite/issues/50) | Changement d'aéroport : état résiduel, opération non atomique, choix non persisté et commun à tous | moyenne | M |
| [#51](https://github.com/prolice/noise2quite/issues/51) | METAR : aucun contrôle de fraîcheur, aucune reprise après échec | moyenne | S |
| [#52](https://github.com/prolice/noise2quite/issues/52) | Enrichissement d'un vol : appels séquentiels et avertissement journalisé à chaque absence de résultat | moyenne | S |
| [#53](https://github.com/prolice/noise2quite/issues/53) | Le travail par interrogation croît avec la fenêtre de 24 h | moyenne | M |
| [#54](https://github.com/prolice/noise2quite/issues/54) | Clients HTTP conservés toute la vie du processus, réponses non libérées, aucune politique de résilience | basse | S |
| [#55](https://github.com/prolice/noise2quite/issues/55) | Les données modifiables sont écrites dans le dossier de l'application | moyenne | M |
| [#56](https://github.com/prolice/noise2quite/issues/56) | Supprimer le code mort et la configuration inutilisée du backend | basse | S |
| [#57](https://github.com/prolice/noise2quite/issues/57) | Regrouper les calculs géographiques dupliqués | basse | S |
| [#58](https://github.com/prolice/noise2quite/issues/58) | Minuteries et verrous jamais libérés, exceptions non interceptées, petites fragilités | basse | S |
| [#59](https://github.com/prolice/noise2quite/issues/59) | Journalisation, métriques et contrôle de santé | moyenne | S |

### Phase 4 – Sécurité de l'API et des comptes

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#60](https://github.com/prolice/noise2quite/issues/60) | Écriture de fichiers sans authentification par `POST /api/cache/flight-positions` | critique | S |
| [#61](https://github.com/prolice/noise2quite/issues/61) | Déni de service par le processeur sur `/api/tracks/{icao24}/interpolated` | haute | S |
| [#62](https://github.com/prolice/noise2quite/issues/62) | Routes de modification accessibles sans authentification et politiques d'autorisation inutilisées | critique | M |
| [#63](https://github.com/prolice/noise2quite/issues/63) | Compte administrateur par défaut créé dans tous les environnements | critique | S |
| [#64](https://github.com/prolice/noise2quite/issues/64) | Validation des entrées : annotations ignorées, identifiants non validés, corps de 200 Mo acceptés | haute | M |
| [#65](https://github.com/prolice/noise2quite/issues/65) | Le verrouillage de compte n'est jamais vérifié et la connexion révèle l'état du compte | haute | S |
| [#66](https://github.com/prolice/noise2quite/issues/66) | La limitation de débit est inopérante derrière un proxy et ne couvre que 5 routes | haute | S |
| [#67](https://github.com/prolice/noise2quite/issues/67) | OAuth : liaison de compte sur un e-mail non vérifié et flux fragile | haute | M |
| [#68](https://github.com/prolice/noise2quite/issues/68) | Élévation de privilèges par la gestion des utilisateurs | haute | S |
| [#69](https://github.com/prolice/noise2quite/issues/69) | Réinitialisation de mot de passe : jeton renvoyé en clair et « mot de passe oublié » sans effet | moyenne | M |
| [#70](https://github.com/prolice/noise2quite/issues/70) | Les sessions ne sont pas révoquées et les jetons expirés ne sont jamais purgés | moyenne | M |
| [#71](https://github.com/prolice/noise2quite/issues/71) | Abus de stockage : préférences, stations, avatars et téléversement CSV | moyenne | S |
| [#72](https://github.com/prolice/noise2quite/issues/72) | Un déploiement de production neuf ne peut pas démarrer : migrations refusées et chemin de base relatif | haute | M |
| [#73](https://github.com/prolice/noise2quite/issues/73) | En-têtes de sécurité, format d'erreur et données personnelles dans les journaux | moyenne | S |
| [#74](https://github.com/prolice/noise2quite/issues/74) | Découper `Program.cs` et typer les politiques d'autorisation | basse | M |
| [#75](https://github.com/prolice/noise2quite/issues/75) | Injection HTML par le nom renvoyé par le géocodeur | haute | S |
| [#76](https://github.com/prolice/noise2quite/issues/76) | Jetons dans `localStorage` et renouvellements concurrents | haute | M |
| [#77](https://github.com/prolice/noise2quite/issues/77) | Pas de politique de sécurité de contenu et dépendance à unpkg.com | moyenne | S |

### Phase 5 – Architecture Azure cible à coût quasi nul

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#78](https://github.com/prolice/noise2quite/issues/78) | Architecture cible : calculer une fois côté serveur, servir des fichiers statiques | critique | L |
| [#79](https://github.com/prolice/noise2quite/issues/79) | Authentification : remplacer Identity et les JWT maison par Microsoft Entra External ID | haute | L |
| [#80](https://github.com/prolice/noise2quite/issues/80) | Persistance cible : agrégats d'historique et état hors de la mémoire du processus | haute | M |
| [#81](https://github.com/prolice/noise2quite/issues/81) | Bicep : réglages OpenSky erronés, pas de coffre de secrets, noms fixes, URL supprimée en dur | haute | M |
| [#82](https://github.com/prolice/noise2quite/issues/82) | Valider et déployer l'infrastructure par la CI | moyenne | M |
| [#83](https://github.com/prolice/noise2quite/issues/83) | Observabilité à coût maîtrisé : plafond d'ingestion, échantillonnage, alertes, budget | moyenne | S |
| [#84](https://github.com/prolice/noise2quite/issues/84) | Source de données ADS-B : conditions d'utilisation, dépendance unique et alternatives | moyenne | M |

### Phase 6 – Méthode européenne Doc 29 / CNOSSOS-EU

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#85](https://github.com/prolice/noise2quite/issues/85) | Modèle acoustique : passer à la méthode européenne ECAC Doc 29 / CNOSSOS-EU avec tables NPD | haute | L |
| [#86](https://github.com/prolice/noise2quite/issues/86) | Estimer la poussée à partir de la trajectoire | haute | L |
| [#87](https://github.com/prolice/noise2quite/issues/87) | Produire les indicateurs réglementaires : LAmax, SEL, LAeq, Lden, Lnight | haute | M |
| [#88](https://github.com/prolice/noise2quite/issues/88) | Valider le modèle contre les sonomètres officiels et des cas de référence | haute | L |
| [#89](https://github.com/prolice/noise2quite/issues/89) | Vérifier les conditions d'utilisation de la base ANP avant de l'intégrer | moyenne | S |
| [#90](https://github.com/prolice/noise2quite/issues/90) | Acoustique : absorption atmosphérique fixe et effet du vent sans base publiée | moyenne | M |

### Phase 7 – Frontend, qualité et dette

| Issue | Titre | Priorité | Effort |
|---|---|---|---|
| [#91](https://github.com/prolice/noise2quite/issues/91) | Le navigateur envoie environ 115 requêtes par minute et par onglet | critique | M |
| [#92](https://github.com/prolice/noise2quite/issues/92) | Gestion des erreurs HTTP : chargement infini, pas de délai, pas de temporisation | haute | M |
| [#93](https://github.com/prolice/noise2quite/issues/93) | Découper le composant carte et supprimer le code mort du frontend | moyenne | L |
| [#94](https://github.com/prolice/noise2quite/issues/94) | Terminer la refonte des trajectoires | moyenne | L |
| [#95](https://github.com/prolice/noise2quite/issues/95) | Animation : travail lourd à chaque image, fuites et horloges mélangées | moyenne | M |
| [#96](https://github.com/prolice/noise2quite/issues/96) | Permissions de l'interface incohérentes avec celles du serveur | moyenne | S |
| [#97](https://github.com/prolice/noise2quite/issues/97) | Accessibilité de l'interface | moyenne | M |
| [#98](https://github.com/prolice/noise2quite/issues/98) | Traduire l'interface : français, néerlandais, allemand, anglais | moyenne | L |
| [#99](https://github.com/prolice/noise2quite/issues/99) | Origine de l'API en dur, routage par fragment, deux géocodeurs, typage lâche | basse | M |

## Sources

- [Tarification Azure Functions](https://azure.microsoft.com/en-us/pricing/details/functions/)
- [Plan Flex Consumption](https://learn.microsoft.com/en-in/azure/azure-functions/flex-consumption-plan)
- [Tarification Azure Container Apps](https://azure.microsoft.com/en-us/pricing/details/container-apps/)
- [Facturation Container Apps](https://learn.microsoft.com/azure/container-apps/billing)
- [Niveau gratuit Cosmos DB](https://learn.microsoft.com/azure/cosmos-db/free-tier)
- [Services gratuits du compte Azure](https://azure.microsoft.com/pricing/purchase-options/azure-account?cid=msft_learn)
- [API REST OpenSky, quotas](https://openskynetwork.github.io/opensky-api/rest.html)
- [API adsb.lol](https://github.com/adsblol/api)
