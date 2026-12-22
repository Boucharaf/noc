# 11. Les données affichées : origine, fraîcheur, calcul

Ce chapitre répond, pour chaque chiffre du NOC, à trois questions :
**d'où vient-il**, **quand change-t-il**, **comment est-il calculé**. C'est la
référence à consulter quand un utilisateur demande « pourquoi ce chiffre ? »
ou « pourquoi n'a-t-il pas bougé ? ».

Pour le détail des formules du catalogue KPI, y compris les indicateurs qui
ne sont pas encore calculables faute de données sources, voir
[Formules des métriques et KPI](14-formules-des-metriques.md).

## Les trois rythmes

Toute donnée affichée suit l'un de ces trois rythmes.

| Rythme | Source | Quand la donnée change | Où elle vit |
|---|---|---|---|
| **① À chaque collecte** | Instantané écrit par le collecteur | Toutes les `COLLECT_INTERVAL_S` secondes (60 par défaut ; iTop : 300) | Redis, expire après 3 cycles |
| **② Une fois par jour** | Bilans journaliers `kpi_daily` | Chaque nuit à `ROLLUP_HOUR` (1 h par défaut), pour **la veille** | PostgreSQL |
| **③ À la demande** | L'outil source (iTop, ou Zabbix/Centreon/NetXMS pour les courbes) | À l'ouverture de l'écran, puis gardée en cache (5 min pour iTop) | Cache Redis |
| **④ Journal historique** | Périodes d'état et alertes, écrites par le collecteur | À chaque cycle, mais seulement quand un état change | PostgreSQL (`hist_state`, `hist_alert`, `hist_alert_event`, `hist_tool_health`) |

Le navigateur relit l'API à son propre rythme (`REFRESH` dans
`frontend/src/hooks/queries.js`) : 20 s pour les vues en direct, 60 s pour
l'inventaire et les opérations, 5 min pour les tendances, jamais
automatiquement pour les courbes. Une nouvelle alerte reçue par WebSocket
déclenche un rafraîchissement immédiat. **Relire plus souvent ne rend pas la
donnée plus fraîche** : une donnée ① ne change qu'au cycle suivant, une
donnée ② qu'au lendemain.

### ① À chaque collecte

À chaque cycle, le collecteur lit tous les outils, fusionne et écrit dans
Redis (chapitre 2, flux 1) :

- l'état de chaque équipement et ses faits de fiche (inventaire, interfaces,
  disponibilité calculée par l'agence, panne en cours, dernier démarrage) ;
- les alertes actives des outils et les tickets iTop **ouverts** ;
- les maintenances en cours et à venir, les ordres de travail iTop ;
- les dernières mesures du parc (latence, pertes, débits, CPU…) ;
- la santé de chaque outil et le rapport de fusion ;
- un point d'**historique court** (24 h glissantes) : disponibilité,
  équipements hors service, alertes, incidents.

Si un outil ne répond pas, sa dernière collecte réussie est reprise et
marquée « périmée » ; si le collecteur s'arrête, l'instantané expire au bout
de 3 cycles (3 min) et les écrans affichent « collecte interrompue ».

### ② Une fois par jour

À chaque cycle, le collecteur ajoute ses observations à des compteurs **en
mémoire**, par jour et par localité (le parc entier, chaque région, chaque
province, chaque site) : équipements, en service, hors service, dégradés, en
maintenance, alertes, alertes critiques. Chaque nuit à `ROLLUP_HOUR`, il
écrit **une ligne par localité pour la veille** dans `kpi_daily`, avec des
moyennes sur le nombre de cycles réellement exécutés (`samples`).

Conséquences à connaître :

- **La journée en cours n'apparaît jamais** dans ces vues : il faut attendre
  le lendemain matin.
- **Pas de rattrapage du passé** : un NOC qui vient d'être installé n'a pas
  d'historique ; les vues sur 6 et 12 mois se remplissent jour après jour.
- **Un redémarrage du collecteur** en cours de journée reprend les compteurs
  du jour, sauvegardés dans Redis à chaque cycle.
- **Une écriture de nuit en échec** (base indisponible) est réessayée toutes
  les 15 minutes jusqu'à réussir ; un collecteur arrêté à l'heure du bilan
  l'écrit à son redémarrage. Un jour resté malgré tout sans bilan est
  recalculé depuis le journal historique, pondéré par le temps.
- Les heures où le collecteur était arrêté manquent à la moyenne du jour :
  elle porte sur les cycles réellement exécutés.
- `ROLLUP_ENABLED=false` coupe complètement ces bilans.

### ③ À la demande

Les tickets iTop **clos** ne sont jamais copiés : pour les SLA, les
indicateurs d'incidents et le rapport, le backend demande à iTop les tickets
ouverts sur la période, et garde la réponse **5 minutes**. Les engagements
contractuels iTop (SLT) suivent la même règle. Les **courbes** d'un
équipement ou du réseau sont lues dans Zabbix, Centreon ou NetXMS à
l'ouverture, puis mises en cache. Si l'outil ne répond pas, l'écran le dit
au lieu d'afficher zéro.

## Périmètre et période : une seule barre de filtres

Tous les tableaux de bord lisent le MÊME périmètre et la MÊME période, choisis
dans la barre de filtres en haut de l'écran (`ScopeBar`, chapitre 8). Aucun
écran n'a de filtre ni de période qui lui soit propre.

| Filtre | Valeurs | Règle |
|---|---|---|
| Région › Province › Site | lieux du parc réel, avec leur nombre d'équipements | Province et Site désactivés tant que le niveau au-dessus n'est pas choisi ; changer de région efface province et site |
| Site | recherche sans accents ni casse sur **tout** le parc, résultats groupés par région | choisir un site d'une autre province repositionne tout le chemin |
| Organisation, Type | valeurs du parc ; le type est la catégorie normalisée (voir « Type, rôle et modèle ») | appliqués par le backend comme la localité |
| Période | 6 h · 24 h · 7 j · 30 j · 90 j · 12 mois | pilote tous les blocs « sur une durée » : courbes, disponibilité, SLA, incidents, MTTA |

- Chaque bloc porte une **pastille** « périmètre · période » : `instantané`
  pour l'état à l'instant, la période choisie sinon, « cet équipement » ou le
  nom du site quand le bloc porte sur un objet précis. Un bloc calculé par
  localité seulement (bilans journaliers, journal) signale en orange
  « org./type non appliqués » si ces filtres sont actifs.
- Les données comptées **au jour près** (tickets iTop, journal historique) lisent
  6 h comme 24 h ; leur libellé le dit (« 24 h »).
- **Nouvelle connexion** : la barre repart de « Tout le réseau » et 24 h. Le
  dernier périmètre de chaque utilisateur est retenu et n'est rétabli que sur
  demande (bouton « Reprendre : … » de la barre).
- **Badges du menu** : « périmètre / tout le réseau » (`0 / 228`) dès qu'un
  filtre est actif ; « tout le réseau » seul sinon. Une ligne en bas du menu le
  rappelle.

## Écran par écran

Légende : ① collecte · ② journalier · ③ à la demande.

Les mentions « 30 j » ci-dessous sont la période par défaut de l'écran SLA ;
partout, c'est la **période de la barre** qui s'applique.

### Pilotage — Directeur (`/direction`)

| Panneau | Rythme | Contenu |
|---|---|---|
| Tuile « Disponibilité du réseau » | ① | Disponibilité instantanée du périmètre |
| Moyenne du mois, écart avec le mois précédent | ② | Moyenne des disponibilités journalières |
| Tuiles « Équipements en panne », « Incidents iTop ouverts » | ① | |
| Tuile « Respect des SLA (30 j) », « Engagements par gravité (30 j) » | ③ | Tickets iTop des 30 derniers jours |
| Classement par région / province / site (« clic pour descendre ») | ① | État à l'instant |
| Points d'attention | ① et ③ | Disponibilité et incidents à l'instant, engagements SLA sur 30 j |
| **Évolution sur 6 mois** | ② | Disponibilité moyenne quotidienne |
| KPI incidents (grille de l'agence), Principales causes, Équipements récurrents, Top 10 des sites les plus incidentés | ③ (et ① pour la file en cours) | Tickets iTop des 30 derniers jours |
| Disponibilité par organisation | ① et ③ | Disponibilité des CI de l'organisation à l'instant ; incidents et SLA sur 30 j |

### Salle de supervision — Chef NOC (`/supervision`)

| Panneau | Rythme |
|---|---|
| Tuiles, Parc supervisé, Alertes ouvertes, Heure d'apparition des alertes | ① |
| Tendance réseau (24 h) | ① — un point par cycle |
| Collecte ETL, Maintenances en cours, Équipements hors service, Équipements les plus alertants | ① |
| **Sites les plus touchés sur 30 j** | ② — moyennes journalières |
| Alertes en cours | ① |

### Console d'exploitation — Technicien (`/console`)

Tout est ① : tuiles (critiques, majeurs, à traiter, sites touchés,
équipements hors service), file de traitement, répartition des alertes,
réseau sur 24 h (historique court), équipements hors service.

### Incidents iTop (`/incidents`)

| Panneau | Rythme |
|---|---|
| Tickets ouverts, ancienneté, circuit de traitement, par région, par organisation, SLA en cours | ① |
| Historique des tickets (période choisie) | ③ |
| Fiche d'incident : ticket, équipement chez chaque outil, alertes liées, événement Zabbix d'origine | ① |

### Alertes outils (`/alertes`)

Tout est ① : alertes actives de Zabbix, Centreon, NetXMS, Nagios et NSP,
répartition par outil, ancienneté. La fiche d'une alerte montre le contexte
de l'outil (tags, donnée opérationnelle, cause, commentaires
d'acquittement) tel qu'il était au dernier cycle.

### Territoire (`/territoire`)

| Panneau | Rythme |
|---|---|
| Carte, fil d'Ariane, disponibilité, équipements en panne, alertes, incidents par localité, fiche d'un site | ① |
| Respect des SLA par localité (période de la barre) | ③ |

La **fiche d'un site** donne : état général (même règle que la carte), région,
province, coordonnées GPS, équipements (dont hors service et en maintenance),
parc en service, alertes (dont critiques), incidents iTop, structures, et les
**contacts d'intervention** : les personnes actives d'iTop dont le **lieu**
(`location_id`) est celui des équipements du site (nom, fonction, organisation,
téléphone, courriel ; 10 au plus, le reste annoncé). Sans personne rattachée,
la fiche dit pourquoi. Énergie secteur/batterie, température du shelter et
liaison PTP sont affichés « Non disponible », avec la raison
(`geo_service.SITE_FACILITIES`) : aucune source ne les publie aujourd'hui, et
rien n'est estimé.

### Équipements et fiche d'équipement (`/equipements`)

| Donnée | Rythme |
|---|---|
| Inventaire, état, état chez chaque outil, outil muet, conflits | ① |
| Dernières mesures (tuiles) | ① |
| Fiche technique : inventaire, interfaces, disponibilité calculée par l'agence, hors service depuis, dernier démarrage | ① |
| **Télémétrie (courbes)** | ③ — lue dans l'outil source |
| Historique de disponibilité (période de la barre) : disponibilité, temps hors service, pannes, durée moyenne d'une panne, MTBF, MTTR des alertes, frise des états, liens surveillés | ④ |
| Bande d'état (une case par heure jusqu'à 7 j, 168 cases au plus au-delà) | ③ |
| Organisation, dernière mesure | ① |

### Performance réseau (`/performance`)

| Donnée | Rythme |
|---|---|
| Tuiles (parc en service, latence p95, pertes, débit entrant / sortant, utilisation, CPU, mémoire, disque) | ① — dernières valeurs ; un clic ouvre l'écran sur la mesure (`?mesure=`) |
| Liens et interfaces, capacité installée **et** capacité utilisée, disponibilité calculée par l'agence | ① |
| Courbe agrégée (multi-séries : entrant + sortant, latence + gigue ; période précédente), classement p95 | ③ — échantillon stable de 15 équipements (50 au maximum par requête) |
| Liens surveillés hors service, liens les plus chargés | ① |
| Les moins disponibles sur la durée (équipements ou liens) | ④ |

### SLA & disponibilité (`/sla`)

| Donnée | Rythme |
|---|---|
| Respect des SLA, évolution par semaine, délais de résolution, par localité, par gravité | ③ |
| Incidents à risque | ① |
| MTTA des alertes | ④ — acquittements de la période de la barre, alertes closes comprises ; ① (alertes actives) tant que le journal n'en a aucun |
| Contrat iTop (SLT) | ③ |
| Objectifs du NOC | Base du NOC, modifiés à la main |

### Rapports (`/rapports`)

| Donnée | Rythme |
|---|---|
| Historique sur 12 mois, disponibilité et sites du rapport | ② |
| Incidents, délais, causes et dépassements du rapport | ③ — tickets iTop du mois |
| Rapports figés | Base du NOC : enregistrés une fois, ne changent plus |

### Autres écrans

| Écran | Rythme |
|---|---|
| Maintenances, Interventions | ① (changements et ordres de travail iTop, maintenances Zabbix) |
| Collecte ETL | ① ; disponibilité des outils : ④ ; la courbe de couverture vient de l'historique court |
| Mur d'écrans (`/mur`) | ① |
| Utilisateurs, Journal d'audit | Base du NOC, à chaque action |

## Comment chaque indicateur est calculé

### Disponibilité

| Indicateur | Formule | Code |
|---|---|---|
| **Parc en service** (instantané, KPI-02) | équipements « en service » ÷ équipements supervisés (en service + dégradés + en panne) | `live_service.fleet_summary` |
| Santé du parc | équipements « en service » ÷ équipements, maintenance comprise | idem |
| **Disponibilité journalière** (KPI-01) | temps où les équipements répondent ÷ temps supervisé | `collector/rollup.py`, `collector/history.py` |
| Disponibilité du mois | disponibilités journalières **pondérées par le temps supervisé** (`kpi_daily.supervised_s`) | `kpi_service.monthly_summary` |
| Écart avec le mois précédent | publié seulement si le mois précédent a **au moins 15 jours** de bilans ; sinon « — » | idem |

**Règle de l'agence (KPI-01)** : un équipement est disponible quand il
**répond**. Dégradé (Warning/Minor NetXMS, perte partielle Zabbix) : il répond,
il est disponible — mais il ne compte pas dans le « parc en service ». Muet,
inconnu, en maintenance, ou injoignable derrière une panne en amont
(`UNREACHABLE` Centreon/Nagios) : hors du calcul. Un statut NetXMS Major ou
Critical n'est une panne que si NetXMS dit l'équipement hors de portée (panne
ouverte dans `downtime_log` ou `down_since`), quand il est lu par la base ;
sinon l'équipement est dégradé.

Seuils (proposés par l'agence, **à valider par la direction**) :

| Indicateur | Vert | Orange | Réglage |
|---|---|---|---|
| Disponibilité, cœur | ≥ 99,9 % | ≥ 99 % | `AVAILABILITY_THRESHOLDS_CORE` |
| Disponibilité, accès | ≥ 99 % | ≥ 97 % | `AVAILABILITY_THRESHOLDS_ACCESS` |
| Parc en service | ≥ 98 % | ≥ 90 % | `FLEET_THRESHOLDS` |

Cœur : équipements d'un groupe de `NOC_CORE_GROUPS` (`core` par défaut, la
catégorie NetXMS de l'agence). Un chiffre qui mélange les deux est coloré aux
seuils d'accès, et leurs valeurs séparées sont affichées à côté. Le score Santé
(KPI-26) utilise la disponibilité des `HEALTH_AVAILABILITY_DAYS` derniers jours
(1), ou le parc en service si le journal est vide ; l'infobulle le dit.

### MTTA des alertes

Moyenne de (premier acquittement − ouverture) pour les alertes techniques
acquittées sur la période, closes ou non (`availability_service.alert_response`).
Un acquittement sans date connue (`undated`) n'est pas compté ; une alerte non
acquittée non plus. `alerts_mtta_basis` dit sur quoi repose le chiffre.

La fenêtre est la **période de la barre** : `GET /overview?mtta_days=` (1 à 365,
30 par défaut pour les écrans qui ne la passent pas), et le KPI-05 du catalogue
suit la période évaluée. `alerts_mtta_days` rappelle la fenêtre utilisée.

### Disponibilité des outils

Temps `up` ÷ temps observé (`up` + `partial` + `down`) ; le temps sans collecte
n'entre pas (`availability_service.tools_health`). « Disponible » veut dire que
l'outil **répond**, pas que ses données sont récentes : une base restaurée
depuis un dump répond toujours.

### Disponibilité sur la durée (journal historique)

| Indicateur | Définition |
|---|---|
| **Disponibilité d'un équipement ou d'un lien** | temps où il répond ÷ temps supervisé sur la période |
| Non observé | temps sans observation (avant la mise en service du journal, collecteur arrêté, outil muet plus de 3 cycles et d'au moins 5 min) : publié à part, ni pour ni contre |
| Pannes | épisodes commencés dans la période ; des coupures séparées par moins de `FAILURE_MERGE_S` (15 min), ou seulement par du temps inconnu ou non observé, sont **une** panne |
| Durée moyenne d'une panne | moyenne des épisodes clos |
| MTBF | temps où il répond ÷ nombre de pannes |
| Source maître (NetXMS…) | fait foi jusqu'à sa dernière donnée (`hist_source_sync.horizon_at`) ; ensuite, les observations du NOC |
| MTTR des alertes | durée moyenne des alertes techniques closes dans la période |
| Lien surveillé | interface activée que NetXMS attend active (NetXMS seulement) |

Un changement d'état est daté du cycle où il est vu : précision de
`COLLECT_INTERVAL_S` (1 min). L'ouverture d'une alerte est la date donnée
par l'outil.

### Délais et SLA (tickets iTop)

| Indicateur | Définition |
|---|---|
| **TTO** (prise en charge) | date d'affectation − date d'ouverture du ticket |
| **TTR** (résolution) | date de résolution − date d'ouverture |
| **MTTO / MTTR** | moyennes des TTO / TTR sur les tickets qui ont ces dates ; la médiane et le nombre de tickets sont affichés à côté |
| État d'un ticket | **tenu** (résolu dans l'objectif), **dépassé** (résolu hors objectif, ou encore ouvert et déjà hors objectif), **en cours** (ouvert, dans l'objectif), **sans objectif** |
| **Respect des SLA** | (tickets évalués − dépassés) ÷ tickets évalués ; « évalués » = tenus + dépassés, les tickets en cours n'y entrent pas |
| **Incidents à risque** | tickets ouverts dont l'objectif de résolution est dépassé ou à **moins de 25 %** du délai restant |

Objectifs installés par défaut (`backend/sql/schema.sql`, modifiables par le
Directeur ou le Chef NOC sur l'écran SLA, chaque modification est tracée
dans le journal d'audit) :

| Gravité | Prise en charge | Résolution |
|---|---|---|
| Critique | 15 min | 4 h |
| Majeure | 30 min | 8 h |
| Moyenne | 2 h | 24 h |
| Mineure | 8 h | 3 j |

La gravité d'un ticket vient de sa **priorité iTop** (1 critique, 2 majeure,
3 moyenne, 4 mineure). Les engagements contractuels iTop (SLT) sont affichés
à côté, sans remplacer ces objectifs.

### Indicateurs d'incidents (`/kpi/incidents`, 30 jours)

| Indicateur | Définition |
|---|---|
| Incidents | tickets iTop **ouverts** pendant la période, clos ou non |
| Résolus, taux de résolution | tickets avec date de résolution **et** statut « résolu » ou « clos », ÷ incidents |
| Réouverts | tickets avec une date de résolution mais un statut ni résolu ni clos (iTop ne compte pas les réouvertures) |
| Causes | code de résolution iTop des tickets résolus |
| Sans cause identifiée | tickets résolus sans code de résolution, ÷ résolus ; « — » si le champ n'existe pas dans l'instance |
| **Équipements récurrents** | équipements visés par **au moins 3 tickets** sur la période |
| Top des sites, par organisation | tickets de la période regroupés par site, puis par organisation du CI iTop |

La **grille de l'agence** (tableau Direction) compare ces valeurs à des
cibles fixées dans `frontend/src/components/domain/IncidentInsights.jsx` :
conforme si la cible est tenue, « à surveiller » si l'écart reste dans 10 %
de la cible (au moins une unité), non conforme au-delà. Les cibles en nombre
de tickets sont définies **pour 30 jours** : sur une autre période, la ligne
affiche la valeur de la période mais « cible sur 30 j » au lieu d'un verdict.

| Indicateur | Cible |
|---|---|
| Incidents ouverts sur 30 j | ≤ 100 |
| Incidents en cours | ≤ 20 |
| Incidents critiques / majeurs (30 j) | ≤ 5 / ≤ 10 |
| Taux de résolution | ≥ 95 % |
| Incidents en retard | ≤ 5 |
| Incidents récurrents | ≤ 10 |
| MTTA / MTTR | ≤ 15 min / ≤ 4 h |
| Respect des SLA | ≥ 95 % |
| Incidents sans cause, réouverts | ≤ 5 % |
| Incidents non affectés | ≤ 5 |
| Critiques non traités | 0 |

### Réseau et liens

| Indicateur | Définition |
|---|---|
| Moyennes du parc (pertes, débits, CPU, mémoire, disque) | dernière valeur de chaque équipement qui mesure la métrique, chaque équipement compté une fois ; le nombre d'équipements mesurés est affiché |
| **Latence p95** (KPI-19) | 95e percentile des dernières latences du périmètre ; la moyenne reste publiée (`avg_latency_ms`) mais n'est plus affichée en tuile |
| **Gigue** (KPI-21) | écart absolu entre deux mesures de latence successives d'un équipement (RFC 3550), daté de la seconde ; une seule mesure ne donne aucune gigue, et non une gigue nulle (`metrics_service._jitter_points`) |
| **Utilisation de la bande passante** (KPI-22) | débit du sens le plus chargé ÷ capacité installée du **même** équipement ; calculée seulement là où les deux sont connus (débit : Zabbix, Centreon ; capacité : NetXMS) |
| **Capacité utilisée** | somme, sur ces mêmes équipements, du débit du sens le plus chargé ; affichée à côté de la capacité installée, jamais extrapolée au parc |
| Courbe réseau | échantillon stable de 12 équipements par défaut (15 sur l'écran Performance, 50 au maximum par requête ; 12 pour les KPI 21 et 22), moyenné par minute et par équipement, puis entre équipements |
| Classement | p95 sur la période pour une mesure où « plus haut est pire », moyenne pour la disponibilité ; chaque ligne est colorée aux seuils de **sa** classe de liaison |
| **Liens surveillés actifs** | interfaces que NetXMS attend actives et qui le sont ÷ interfaces attendues actives |
| Interfaces activées actives | interfaces activées par l'administrateur qui transmettent ÷ interfaces activées (ports libres compris) |
| Capacité installée | somme des débits nominaux des interfaces actives |
| Liens hors service | liens surveillés (NetXMS) à l'état `down`, un par un, les plus gros d'abord (`GET /network/links`) |
| Liens les plus chargés | utilisation par **équipement** : les outils publient le débit par équipement, pas par interface |
| Disponibilité calculée par l'agence | moyenne des attributs NetXMS `perAvailability`, `mttr`, `mtbf`, `NumFailures`, calculés par un script de l'agence, sur les équipements qui les portent |

Un équipement dont l'état des liens n'est pas mesuré (non supervisé, ou NetXMS
sans réponse) est **exclu et compté à part** : jamais « 0 lien en panne ».

Le **taux d'erreurs d'interface** en % n'est pas calculé (KPI-23) : les outils
publient des nombres d'erreurs, pas le nombre de paquets transmis.

Un graphique vide dit pourquoi (`history_status` de `/network/series`) :

| Statut | Message | Sens |
|---|---|---|
| `not_published` | Mesure non publiée | aucun équipement du périmètre n'est vu par un outil qui publie cette mesure |
| `building` | Historique en construction | la mesure est publiée, mais les outils n'en ont pas encore d'historique sur la période |
| `partial` | bandeau « Historique en construction » | les mesures couvrent moins de la moitié de la période |
| `source_error` | Historique indisponible | les outils sources n'ont pas répondu |

#### Seuils de performance

Proposés par l'agence, **à valider par les responsables techniques**. Deux
bornes « orange, rouge » : vert sous l'orange, rouge au-delà du rouge. Ils
dépendent de la **classe de liaison**, tirée du rôle normalisé de
l'équipement : « Faisceau hertzien » → radio, « Terminal VSAT » → vsat, tout
le reste → fibre / LAN. Les valeurs radio et VSAT sont des points de départ, à
confirmer sur les mesures réelles.

| Mesure | Fibre / LAN | Faisceau hertzien | VSAT |
|---|---|---|---|
| Latence p95 | 50 / 150 ms | 80 / 200 ms | 700 / 1 000 ms |
| Pertes | 0,5 / 2 % | 1 / 3 % | 1 / 3 % |
| Gigue | objectif < 30 ms | < 30 ms | < 50 ms |
| Utilisation bande passante | 70 / 85 % | idem | idem |
| CPU, mémoire, disque | 80 / 90 % | idem | idem |

Réglage : `THRESHOLD_<MESURE>="orange,rouge"` pour la valeur par défaut,
`THRESHOLD_<MESURE>_<CLASSE>` pour une classe (`RADIO`, `VSAT`), par exemple
`THRESHOLD_LATENCY_MS_VSAT="700,1000"`. Une valeur invalide (rouge sous
l'orange) est ignorée. Le backend les publie dans `/overview`
(`metric_thresholds`) ; le frontend n'a que des valeurs de repli
(`lib/vocabulary.js`, `METRIC_BANDS`).

### Couleur d'une zone (carte, fiche site)

Une seule règle, `zoneMeta` (`lib/vocabulary.js`), sur le verdict du backend
(`formulas.zone_state`) — le **pire état** prime sur la moyenne :

| État | Couleur | Condition |
|---|---|---|
| Panne en cours / Alerte critique en cours | rouge | au moins un équipement hors service ou une alerte critique confirmée |
| Non supervisé | gris | aucun équipement supervisé |
| Nominal / Dégradé / Critique | vert / orange / rouge | seuils du parc en service (`FLEET_THRESHOLDS`) |

Les tickets iTop n'entrent **jamais** dans la couleur : leur absence ne prouve
pas qu'un site fonctionne. En mode « Incidents », « Alertes » ou « Hors
service », une zone à 0 est grise (neutre), pas verte. Au niveau du site, les
équipements sont colorés selon leur état, et la légende l'indique. Les points
proches sont **regroupés** (`MapClusters.jsx`) en une pastille qui porte leur
nombre et la couleur du **pire** d'entre eux ; un clic zoome ; les équipements
d'un même site sont disposés en couronne.

### Type, rôle et modèle d'un équipement

Normalisés par le collecteur (`collector/curate.py`, `normalize.classify_type`)
en trois champs distincts :

| Champ | Valeurs | Origine |
|---|---|---|
| Type | Hôte · Équipement réseau · Serveur · Machine virtuelle ; Onduleur, Imprimante, Stockage, Poste de travail pour le matériel hors de ces catégories | type publié par l'outil, sinon déduit (voir ci-dessous) |
| Rôle | Routeur · Commutateur · Pare-feu · Borne Wi-Fi · Faisceau hertzien · Terminal VSAT | type publié (« Router », « Routeur de site (fibre) »), sinon nom SITE-RÔLE-NN, sinon famille du modèle |
| Modèle | référence matérielle | inventaire de l'outil, ou « type » qui était en fait un modèle (« 7750 SR-7 », « Wavence UBT-SA ») |

- Un libellé libre qui **commence** par un rôle est reconnu (« Commutateur de
  distribution »).
- Familles de modèles reconnues : Cisco `WS-C`, `C1300`, Catalyst
  (commutateur) ; `ASR`, `ISR`, `CISCO29xx/39xx`, MikroTik `CCR`, Nokia
  `7705 SAR` / `7750 SR` (routeur) ; Nokia Wavence (faisceau hertzien) ;
  FortiGate, ASA (pare-feu) ; VirtualBox, VMware, KVM, Hyper-V (machine
  virtuelle) ; PowerEdge, ProLiant (serveur).
- Un type **déduit** du nom ou du modèle est marqué comme tel (« * » dans
  l'inventaire) et ne compte pas dans « Inventaire complet ».
- Le nom ou le modèle ne **contredit jamais** un type déclaré : `PA-SW-03`
  déclaré serveur reste un serveur, sans rôle « Commutateur ».
- Un modèle qui ne dit rien (« V2 ») laisse l'équipement sans type.
- La convention SITE-RÔLE-NN (`NODE_NAME_PATTERN`) est **contrôlée**, pas
  appliquée : le nombre de noms non conformes est publié (Qualité des données).

## Cas particuliers

- **Données figées** : avec le dump NetXMS ou l'export du journal Centreon,
  chaque cycle produit le même instantané ; les bilans journaliers répètent
  la même disponibilité jour après jour et aucune notification ne part.
- **Outil muet** : ses équipements restent affichés avec leur dernier état
  connu (fiche équipement : « muet — dernier état … »), sans contredire les
  outils qui répondent.
- **Conflit entre outils** : deux outils qui voient un même équipement dans
  deux états différents le rendent « inconnu » ; la fiche montre ce que voit
  chacun.
- **Équipement sans localité** : compté sous « Région non renseignée »,
  visible et classé en dernier.
