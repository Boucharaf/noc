# 14. Formules des métriques et KPI

Ce document explique comment les valeurs sont effectivement calculées dans le
code, et distingue les KPI disponibles de ceux dont les données sources ne
suffisent pas encore. Il complète le chapitre [Données et indicateurs](11-donnees-et-indicateurs.md),
qui décrit aussi les écrans, les rythmes de collecte et la fraîcheur des données.

Les formules sont fondées sur le catalogue et les fonctions d'évaluation du
backend (`backend/app/services/kpi_catalog.py`), les services de calcul, le
collecteur et les normalisateurs des outils. Les seuils cités sont des valeurs
proposées par l'agence et peuvent être configurés ; ils ne changent pas la
formule de la métrique.

## Règles de lecture

- **Instantané** : état courant construit à partir des outils et publié dans
  Redis. Une valeur évolue au cycle de collecte.
- **Période** : le périmètre et la période choisis filtrent les observations.
  Les tickets et les courbes proviennent des outils sources à la demande ; le
  journal d'états et d'alertes est conservé dans la base du NOC.
- Pourcentage : `100 × numérateur ÷ dénominateur`. Si la base est absente ou
  nulle, le résultat est **non évaluable** (`null`), jamais zéro.
- Les équipements `unknown` ou `silent`, les périodes non observées et, selon
  la métrique, la maintenance sont isolés ou exclus du dénominateur. Un chiffre
  doit donc toujours être lu avec sa **base** (nombre d'équipements, alertes,
  tickets, temps mesuré ou couverture).
- `p95` est le 95e percentile calculé par interpolation linéaire inclusive ;
  il n'est ni le maximum ni la moyenne.
- Un état mesuré (`up`, `degraded`, `down`) dont la mesure date de plus de
  **2 intervalles de mesure** devient `silent` (non supervisé). L'intervalle
  de mesure est la période de contrôle publiée par l'outil (sinon
  `DEFAULT_CHECK_INTERVAL_S`), jamais moins que `COLLECT_INTERVAL_S`
  (`integrations/formulas.py`, `confirmed_state`).
- Tendance d'une tuile : `dernier point − premier point` de la série affichée
  (période de la barre). Une variation nulle s'écrit « = stable » et la
  mini-courbe n'est pas dessinée ; sinon « ↗ +n » ou « ↘ −n », coloré selon
  le sens métier (vert si l'indicateur s'améliore, orange s'il se dégrade).

## Catalogue des 29 KPI

| KPI | Calcul réellement appliqué | Source / période | État |
|---|---|---|---|
| **01 — Disponibilité** | `100 × secondes où l'équipement répond ÷ secondes supervisées`. Le temps `up` et `degraded` compte comme répondant ; `down` comme supervisé mais non répondant. L'agrégat du périmètre est pondéré par le temps supervisé, pas par une moyenne simple des pourcentages par équipement. | Journal historique, ou bilan journalier ; période sélectionnée. | Disponible si du temps supervisé existe. |
| **02 — Parc en service** | `100 × équipements up ÷ (up + degraded + down)`. Ici, seul l'état `up` est « en service » ; `degraded` est supervisé, mais pas nominal. | États courants des outils, instantané. | Disponible si au moins un équipement est supervisé. |
| **03 — Équipements hors service** | Nombre d'équipements dont l'état courant est `down`, sur le nombre supervisé fourni comme base. | Supervision, instantané. | Disponible si le parc supervisé existe. |
| **04 — MTTD** | La définition métier est la moyenne de `heure de détection − début réel de panne`. | Il faudrait une heure de panne indépendante de sa détection (journal d'équipement horodaté ou sonde dédiée). | **Non calculé** : les outils ne fournissent pas actuellement le début réel requis. |
| **05 — MTTA** | Moyenne de `premier acquittement daté − ouverture` pour les alertes techniques dont l'acquittement tombe dans la période, alertes closes ou encore ouvertes. Un acquittement sans date est exclu. La période est arrondie au nombre de jours le plus proche (1 jour minimum). | Journal des alertes ; période choisie. Si le journal n'a aucun acquittement daté, repli sur les seules alertes actives acquittées et datées ; la réponse précise sa base (`journal` ou `active`). Le TTO iTop peut être fourni séparément, sans remplacer le MTTA des alertes. | Disponible si au moins une alerte acquittée et datée existe. |
| **06 — MTTR** | Moyenne du TTR des tickets iTop ouverts dans la période et résolus ; retournée en heures. TTR = `date de résolution − date d'ouverture`, ou, si iTop publie ses compteurs SLA pour le ticket, le temps compté par iTop (hors attente et hors heures de couverture). | Historique iTop à la demande. | Disponible si des incidents résolus et datés existent. |
| **07 — MTBF** | `secondes répondantes ÷ nombre d'épisodes de panne ÷ 3 600`. | Journal d'états, période sélectionnée. | Disponible si au moins un épisode de panne est compté. |
| **08 — Respect des SLA** | `100 × (tickets évalués − tickets dépassés) ÷ tickets évalués`. Sont évalués les tickets tenus et ceux qui ont dépassé ; un ticket encore dans son délai n'est pas encore évalué. | Tickets iTop et objectifs de SLA, période sélectionnée. | Disponible si au moins un ticket est évalué. |
| **09 — Incidents par priorité** | Compte des tickets ouverts iTop, répartis par gravité/priorité. C'est le stock courant, pas le total historique des tickets créés. | iTop, lecture courante. | Disponible après une collecte iTop. |
| **10 — Ancienneté du backlog** | Classe les tickets ouverts par âge (`< 4 h`, 4–24 h, 1–7 j, 7–30 j, `> 30 j`) et les alertes ouvertes (`< 1 h`, 1–24 h, 1–7 j, 7–30 j, `> 30 j`). Le KPI renvoie notamment le nombre de tickets ouverts depuis plus de 30 jours. | iTop et alertes des outils, instantané. | Disponible si les sources ont été collectées. |
| **11 — Taux d'acquittement** | `100 × alertes critiques ouvertes dans la période et acquittées en ≤ 15 min ÷ alertes critiques évaluables`. Les alertes acquittées sans horodatage sont rapportées à part et retirées du dénominateur. | Journal des alertes, fenêtre du KPI. | Non évaluable sans alerte critique évaluable ; le journal doit couvrir la période. |
| **12 — Ratio alerte / incident** | `100 × tickets incidents iTop de la période ÷ alertes techniques ouvertes dans la période`. | Journal des alertes et tickets iTop. | Non évaluable si aucune alerte n'a été ouverte ; le journal doit couvrir la période. |
| **13 — Bruit d'alerte** | `alertes ouvertes ÷ (équipements supervisés × nombre de jours de la période)`. Les équipements reconnus comme « flapping » durant la dernière heure sont exclus du compte d'alertes. | Journal, état courant du parc et fenêtre du KPI. | Non évaluable si aucun équipement supervisé n'existe ou si le journal ne couvre pas la période. |
| **14 — Flapping** | Nombre d'équipements avec au moins 5 nouvelles périodes d'état (changements) durant la dernière heure. Ce n'est pas le nombre de messages d'alerte. | Journal historique, une heure glissante. | Disponible lorsque le journal couvre l'heure. |
| **15 — Couverture de supervision CMDB** | `100 × équipements iTop ayant au moins une autre source de supervision et un état up, degraded, down ou maintenance ÷ équipements présents dans la CMDB iTop`. La maintenance est incluse parmi les équipements couverts ; les équipements sans état supervisé sont exclus du numérateur. | Inventaire CMDB et instantané de supervision. | Non évaluable si aucun équipement CMDB n'est connu. |
| **16 — Rattachement ticket → CI** | `100 × tickets ouverts rattachés à un équipement connu du NOC ÷ tickets ouverts`. Un ticket est rattaché par son CI iTop (`functionalci_id`) ou, à défaut, par le nom d'un équipement connu cité dans son titre. Calculé sur tous les tickets ouverts, avant le filtre de périmètre. | Tickets iTop et liens ticket-équipement. | Non évaluable sans ticket ouvert ; tickets iTop jamais collectés : indisponible. |
| **17 — Fraîcheur de collecte** | Âge en minutes de l'instantané du NOC : `maintenant − horodatage de collecte`. Jusqu'à 2 intervalles : frais ; au-delà de 2 et jusqu'à 5 : en retard ; au-delà de 5 : expiré. | Horodatage du collecteur et `COLLECT_INTERVAL_S`. | Non évaluable si aucun instantané n'a été publié. |
| **18 — Sources actives** | Nombre de sources en état opérationnel sur le nombre de sources configurées (`opérationnelles / configurées`). | Statut des connecteurs, instantané de statut. | Non évaluable si aucune source n'est configurée. |
| **19 — Latence p95** | Percentile 95 des dernières valeurs de latence, une valeur par équipement mesuré. Les équipements sans valeur ne sont pas ajoutés comme des zéros. | Zabbix/Centreon, instantané ; le KPI est un p95 de parc. | Non évaluable sans mesure. |
| **20 — Perte de paquets** | Moyenne arithmétique des dernières valeurs de perte publiées par équipement. Les outils calculent la perte à partir des paquets perdus et envoyés ; le NOC moyenne les pourcentages reçus. | Zabbix/Centreon, instantané. | Non évaluable sans mesure. |
| **21 — Gigue** | Pour un équipement, `|latence courante − latence précédente|`, calculé sur deux mesures successives ; moyenne des différences de chaque équipement, puis moyenne des équipements contributeurs. Une seule mesure ne produit pas une gigue nulle. | Historique de latence Zabbix/Centreon ; période arrondie à la fenêtre prédéfinie supérieure (1 h, 6 h, 24 h, 3 j, 7 j, 30 j, 90 j, 1 an) ; au plus 12 équipements échantillonnés de façon stable. | Non évaluable sans historique avec au moins deux points. |
| **22 — Utilisation de bande passante (p95)** | Pour chaque équipement mesuré : `100 × max(p95 débit entrant, p95 débit sortant) × 1 000 000 ÷ capacité totale des interfaces`. Le KPI renvoie le maximum d'utilisation parmi les équipements mesurés et ayant une capacité connue, et le nombre d'équipements au-delà de 70 %. Le débit et la capacité doivent appartenir au même équipement. | Séries Zabbix/Centreon (au plus 12 équipements échantillonnés, tirage distinct pour chaque sens ; période arrondie comme pour KPI-21) et capacité d'interfaces publiée par les outils (NetXMS). | Non évaluable si aucun équipement n'a à la fois débit et capacité. |
| **23 — Erreurs d'interface** | La formule visée est `100 × erreurs ÷ paquets transmis`. | Il faut les compteurs d'erreurs **et** de paquets par interface (par ex. compteurs SNMP). | **Non calculé** : le NOC n'a pas le dénominateur de paquets transmis. |
| **24 — Ressources** | Pour chaque mesure (CPU, mémoire, disque), calcule moyenne et p95 des dernières valeurs, une valeur par équipement mesuré. La valeur principale renvoyée par le KPI est le p95 CPU ; les trois mesures sont dans le détail. | Zabbix/Centreon, instantané. | Non évaluable si aucune des trois mesures n'existe. |
| **25 — Énergie / environnement des shelters** | L'indicateur attendu regroupe tension, autonomie de batterie et température ; ce n'est pas une formule composite implémentée. | Il faudrait brancher et rattacher au site des capteurs d'énergie/température. | **Non calculé** : aucune source de ces mesures n'est branchée. |
| **26 — Score Santé réseau** | Score composite sur 100 : disponibilité × 40 %, incidents × 20 %, alertes × 20 %, couverture × 20 %. Disponibilité = KPI-01 sur `HEALTH_AVAILABILITY_DAYS` jours (1 par défaut). Incidents = `max(0, 100 − 10 × incidents critiques ouverts)`, écartée si les données iTop ne sont pas à jour ; alertes = `max(0, 100 − 10 × alertes critiques non acquittées)`, sans les alertes « à revoir » (actives et non acquittées depuis plus de `ALERT_OBSOLETE_DAYS` jours, 30 par défaut) ; couverture = `100 × supervisés ÷ équipements hors maintenance`. Pondérations à valider (AM-03). | Calcul NOC, instantané ; composante disponibilité issue du journal (repli sur l'instantané si journal vide). | Non évaluable si la disponibilité manque. Une composante manquante est écartée et les autres poids renormalisés ; les composantes indisponibles sont indiquées. |
| **27 — Équipements non supervisés** | Nombre d'équipements `unknown` ou `silent`, également publié en part de tout le parc : `100 × non supervisés ÷ total`. | Instantané de supervision. | Le compte peut être zéro ; le ratio est non évaluable si le parc est vide. |
| **28 — Incidents critiques sans agent** | Nombre de tickets iTop critiques ouverts sans agent assigné. | iTop, stock courant. | Disponible après collecte iTop. |
| **29 — Nombre de pannes** | Nombre d'épisodes `down` dont le début tombe dans la période. Des périodes `down` séparées par une reprise répondante de 15 minutes ou moins (`FAILURE_MERGE_S`) (ou uniquement par du temps inconnu, non observé ou en maintenance) restent un même épisode. | Journal d'états et, si disponible, journal de panne de la source maître. | Non évaluable sans observation historique sur la période. |

### Précisions sur quelques calculs

**Disponibilité historique.** Chaque période d'état est découpée aux bornes de
la période demandée. `up` et `degraded` contribuent au temps répondant ; `down`
contribue au temps supervisé mais pas au temps répondant. `unknown`, `silent`,
`maintenance` et les trous sans observation sont visibles séparément, mais ne
font pas baisser le taux. Pour agréger plusieurs équipements, le backend
additionne leurs secondes répondantes et supervisées avant la division. Le
classement et le calcul des pannes partagent cette même méthode. Une source
maître de pannes (par exemple NetXMS) peut corriger les périodes observées par
le NOC jusqu'à son dernier horodatage fiable.

**Disponibilité journalière et mensuelle.** Le collecteur accumule, à chaque
cycle, les nombres d'équipements répondants et supervisés multipliés par
l'intervalle de collecte. Le bilan journalier divise les secondes répondantes
par les secondes supervisées effectivement accumulées. La moyenne mensuelle
pondère les jours par leurs secondes supervisées. Si le journal historique
fournit une disponibilité exploitable pour le mois, il est privilégié ; sinon,
le bilan journalier est utilisé. Un écart mensuel n'est publié que si le mois
précédent a au moins 15 jours de données et si les deux mois reposent sur la
même source de calcul.

**Épisodes de panne, MTTR et MTBF.** Le MTTR technique est la moyenne de durée
des épisodes `down` **clos** ; un épisode encore ouvert n'entre pas dans cette
moyenne. Le MTBF technique divise le temps répondant par le nombre d'épisodes
commencés dans la période. Ces métriques d'équipement ne doivent pas être
confondues avec le MTTR des tickets iTop (KPI-06), ni avec le
MTTR des alertes (durée ouverture − clôture).

**Séries et moyennes de parc.** Les tuiles d'instantané prennent la dernière
valeur disponible par équipement. Si plusieurs outils la publient, le backend
retient le premier selon son ordre de préférence, pour éviter de compter deux
fois le même équipement. Une moyenne porte uniquement sur les équipements qui
ont une valeur et affiche son nombre de contributeurs. Les graphiques
historiques sont différents : ils interrogent les sources à la demande,
échantillonnent de façon stable 12 équipements par défaut (15 sur l'écran
Performance, 50 au maximum par requête ; 12 pour les KPI 21 et 22), calculent la moyenne
par équipement et par minute, puis la moyenne entre équipements. Ils ne
représentent donc pas nécessairement tout le parc.

**Liens et interfaces.** Le taux d'interfaces activées actives est
`100 × interfaces activées up ÷ interfaces activées mesurées`. Le taux de liens
surveillés actifs est
`100 × (interfaces surveillées − interfaces surveillées down) ÷ interfaces
surveillées`. Les ports activés libres ne sont pas nécessairement surveillés.
Si NetXMS ne répond pas ou si l'équipement n'est pas supervisé, son inventaire
d'interfaces est déclaratif : il est exclu des ratios et compté comme non
mesuré.

**SLA iTop.** TTO = affectation − ouverture ; TTR = résolution − ouverture
(temps calendaire). Lorsque iTop publie les compteurs SLA d'un ticket, son
verdict et son temps compté (hors attente, hors heures de couverture)
remplacent ce calcul ; le temps calendaire reste publié à côté.
Les moyennes ne comprennent que les tickets ayant les dates nécessaires et le
backend publie aussi les médianes et le nombre de tickets contributeurs. Les
objectifs NOC varient selon la gravité ; lorsqu'un contrat SLT iTop est
disponible, il est utilisé comme source de SLA. Un ticket ouvert dont le délai
est dépassé compte comme dépassé ; un ticket ouvert encore dans le délai reste
en cours et n'entre pas dans le taux de respect.

## Fenêtres de temps des calculs

Chaque valeur suit l'une des quatre règles de temps ci-dessous. Les durées
citées sont les valeurs par défaut ; elles se règlent par variables
d'environnement.

| Règle | Fenêtre appliquée | KPI et chiffres concernés |
|---|---|---|
| **Instantané** | État publié au dernier cycle de collecte (`COLLECT_INTERVAL_S`, 300 s par défaut). Une mesure n'est retenue que si elle date de 2 intervalles de mesure au plus (période de contrôle de l'outil, sinon `DEFAULT_CHECK_INTERVAL_S` = 300 s, jamais moins que `COLLECT_INTERVAL_S`) ; au-delà, l'équipement devient `silent`. | KPI 02, 03, 09, 10, 15, 16, 17, 18, 19, 20, 24, 27, 28 ; tuiles d'instantané. |
| **Période de la barre** | De `maintenant − durée choisie` à maintenant. | KPI 01, 07, 29 : périodes du journal découpées aux bornes ; un épisode de panne compte s'il commence dans la période. KPI 11, 12, 13 : alertes dont l'**ouverture** tombe dans la période. KPI 06, 08 : tickets iTop **ouverts** dans la période. KPI 05 : acquittements datés dans la période, arrondie au nombre de jours le plus proche (1 jour minimum). KPI 21, 22 : fenêtre prédéfinie supérieure (1 h, 6 h, 24 h, 3 j, 7 j, 30 j, 90 j, 1 an). |
| **Fenêtre fixe** | Indépendante de la période choisie. | KPI 14 : 1 heure glissante (la même heure sert à exclure les équipements instables du KPI 13). KPI 26 : disponibilité sur `HEALTH_AVAILABILITY_DAYS` jours (1 par défaut). Alertes « à revoir » : plus de `ALERT_OBSOLETE_DAYS` jours (30). « Nouveaux » : 1 h. « Plus de 24 h » : 24 h. Maintenances terminées et interventions clôturées : 30 jours. |
| **Mois calendaire** | Du premier au dernier jour du mois du rapport. | Disponibilité mensuelle, alertes corrigées, alertes antérieures non corrigées, moyenne des alertes actives. |

### Source arrêtée (données figées)

Une source peut continuer à répondre alors que ses données sont figées : base
restaurée, export, conteneur NetXMS dont la base n'est plus alimentée. Les
données d'une telle source ne doivent pas être lues comme un état actuel.

**Détection.** À chaque cycle, le collecteur demande à la source la date de sa
dernière donnée (`data_horizon`). Pour NetXMS lu en base, c'est le dernier
changement d'alarme. Si cette date est plus ancienne que
`SOURCE_FROZEN_HOURS` (24 h par défaut ; 0 désactive la détection), la source
est déclarée **arrêtée**. Une source interrogée par API répond à l'instant
présent et n'est pas concernée. Une date illisible ne fige rien.

**Effets sur les calculs, dès la détection :**

| Élément | Traitement |
|---|---|
| États des équipements | L'état de la source arrêtée n'est plus un état actuel. Si un autre outil à jour observe l'équipement, son état est retenu ; sinon l'équipement devient `silent` (non supervisé) : il sort des dénominateurs des KPI 01, 02 et 03, il est compté par le KPI 27 et il fait baisser la composante couverture du KPI 26. |
| Mesures | Les dernières valeurs de la source sont ignorées : elles n'alimentent plus les tuiles ni les KPI 19, 20 et 24. |
| Alertes | Conservées à l'écran comme « non confirmées », hors de tous les compteurs ; elles n'entrent pas dans le journal comme nouvelles alertes (KPI 11, 12, 13, 26). |
| Journal d'états | L'équipement y est enregistré `silent`, qui ne compte ni comme disponible ni comme en panne. Les liens et interfaces de la source arrêtée ne sont plus enregistrés. |
| Journal de pannes de la source maître | Il ne corrige les périodes du NOC que jusqu'à son horizon (dernière panne ou dernière alarme connue). Après cet horizon, ou pour une période qui commence après lui, seules les observations du NOC comptent. Sans synchronisation réussie depuis 6 h, le NOC revient entièrement à ses propres observations. |
| Capacité des interfaces | Information d'inventaire, non de mesure : elle reste utilisée par le KPI 22 et la capacité utilisée. |

**Précautions.**

- Avant le seuil de `SOURCE_FROZEN_HOURS`, la source est considérée comme
  vivante. Ses états restent retenus, sauf si elle publie une date de mesure
  de plus de 2 intervalles (l'équipement devient alors `silent`). Réduire ce
  seuil raccourcit cette période.
- Les observations enregistrées avant la détection restent dans le journal.
  La commande `python -m collector.history purge-frozen` les compte ; avec
  `--apply`, elle les déplace dans la table `hist_state_frozen`. Recalculer
  ensuite les bilans journaliers (`rebuild-daily`).

## Autres chiffres visibles dans les écrans

| Valeur affichée | Règle de calcul |
|---|---|
| **Parc** | |
| Équipements (parc total) | Inventaire fusionné : un équipement vu par plusieurs outils est compté une fois. |
| Équipements supervisés | `up + degraded + down` ; base des taux instantanés. |
| Perturbé (`degraded`) | Équipement qui répond **et** porte une alerte de gravité moyenne ou plus. |
| En maintenance | Équipements couverts par une fenêtre de maintenance active (changement iTop, maintenance Zabbix) ; hors des taux. |
| Santé instantanée du parc | `100 × équipements up ÷ tous les équipements`, maintenance comprise. À distinguer du KPI-02, dont le dénominateur est seulement le parc supervisé. |
| Sites impactés / sites touchés | Nombre de sites distincts ayant au moins un équipement `down` (ou, selon l'écran, une alerte active) dans l'instantané. |
| **Incidents iTop** | |
| Incidents ouverts | Tickets iTop ni résolus ni clos (nouveau, affecté, escaladé, en attente, en approbation), dans le périmètre. |
| Critiques / majeurs | Tickets ouverts de la priorité correspondante (1 → critique, 2 → majeur). |
| Non affectés | Tickets ouverts sans agent affecté (pour les critiques : KPI-28). |
| Nouveaux (1 h) | Tickets ouverts depuis moins de 60 minutes. |
| Incidents (période) | Tickets dont la date d'ouverture est dans la période choisie. |
| Incidents résolus | Tickets dont la date de résolution est dans la période choisie. |
| SLA dépassé | Tickets dont le temps de résolution (ou, ouverts, le temps écoulé) dépasse l'objectif de leur gravité. |
| En cours, dans les délais | Tickets ouverts dont le temps écoulé est encore inférieur à l'objectif ; hors du taux de respect. |
| **Alertes** | |
| Alertes critiques non acquittées | Alertes techniques actives de gravité critique, non acquittées dans l'outil source. Les alertes « à revoir » y restent, signalées « dont n à revoir ». |
| À revoir (> 30 j) | Alertes actives non acquittées depuis plus de `ALERT_OBSOLETE_DAYS` jours (30 par défaut) ; comptées à part et exclues du score Santé. |
| À traiter | Alertes actives non acquittées dans l'outil source. |
| Plus de 24 h | Alertes actives dont la détection date de plus de 24 heures. |
| Alertes non confirmées | Alertes d'un outil dont la collecte est arrêtée : conservées à l'écran, hors des compteurs. |
| Alertes corrigées (rapport) | Alertes apparues dans le mois et fermées depuis. |
| Antérieures non corrigées (rapport) | Alertes actives dont la détection précède le mois. |
| Alertes actives (moyenne, rapport) | Nombre d'alertes actives, moyenné sur les points du mois. |
| **Maintenance et interventions** | |
| En cours / à venir / terminées (30 j) | Fenêtres de maintenance selon leur début et leur fin par rapport à maintenant ; terminées sur les 30 derniers jours. |
| Interventions ouvertes / clôturées (30 j) | Ordres d'intervention iTop ouverts, ou clos sur les 30 derniers jours. |
| **Qualité des données** | |
| Inventaire complet (type et site) | `100 × équipements ayant un type déclaré et un site ÷ équipements`. Un type seulement déduit du nom n'est pas compté comme déclaré. |
| Noms hors convention | Équipements dont le nom ne correspond pas au modèle `NODE_NAME_PATTERN`. |
| Sites écrits de plusieurs façons | Groupes de noms de site identiques une fois accents et casse retirés. |
| Équipements fusionnés | `vues brutes des outils − équipements après fusion` ; rapprochement par identité vérifiée, adresse IP ou nom. |
| Identités confirmées | Équipements fusionnés sur une identité vérifiée. |
| Correspondances ambiguës | Paires au nom ou à l'adresse proches sans identité commune : non fusionnées, signalées. |
| Conflits d'état | Équipements fusionnés dont les états par outil divergent (l'un en service, l'autre hors service). |
| Vus par un seul outil | Équipements qu'un seul outil observe : point de rupture si cet outil tombe. |
| Équipements sur un site de test | Équipements dont le site figure dans la liste des sites de test. |
| Couverture des mesures | Types de mesure réseau publiés par au moins un équipement ÷ types suivis par l'écran (latence, pertes, débits, CPU…) ; les types absents sont nommés. |
| **Autres** | |
| Répartition des alertes | Compte des alertes techniques ouvertes, ventilé par gravité ou par outil ; une gravité sans alerte est renvoyée à zéro dans le graphique. |
| Disponibilité d'un outil | `100 × temps up ÷ (temps up + partial + down)` ; le temps sans collecte est omis. |
| Disponibilité fournie par l'agence | Moyenne des attributs NetXMS `perAvailability`, `mttr`, `mtbf` pour les seuls équipements qui les publient ; nombre de pannes additionné. Ce sont des valeurs pré-calculées par l'agence, et non le calcul de disponibilité historique du NOC. |
| Capacité utilisée | Sur les équipements où débit et capacité sont tous deux connus, somme du débit du sens le plus chargé et somme des capacités d'interfaces. L'utilisation agrégée est `100 × débit utilisé ÷ capacité installée`. |
| Moyenne de ressources / pertes / débits | Moyenne des dernières valeurs de chaque équipement contributeur, un équipement compté une seule fois par métrique. |
| Seuils et couleurs | Les seuils classent le résultat (vert/orange/rouge), ils n'en modifient pas le calcul. Les seuils de disponibilité et de performance sont configurables et, pour les performances, dépendent de la classe de liaison. |

## Mesures de télémétrie

Les types ci-dessous sont les mesures normalisées que les connecteurs peuvent
fournir (`integrations/models.py`). Une mesure directe n'est pas forcément
recalculée par le NOC : les connecteurs traduisent les noms et unités des
outils, puis les valeurs sont affichées ou agrégées. Dans les séries, plusieurs
items du même équipement sont regroupés par intervalle ; trafic et erreurs
sont additionnés, disque, pertes et température prennent la valeur maximale.

| Type | Valeur et unité normalisées | Traitement / précaution |
|---|---|---|
| `availability_pct` | Disponibilité de la sonde, en % | Valeur issue de l'outil ; les valeurs Zabbix de type ping `0/1` sont converties en `0/100`. Ne pas confondre avec le KPI de disponibilité calculé sur les états et temps supervisé. |
| `latency_ms` | Temps aller-retour en ms | Zabbix convertit les secondes en millisecondes ; Centreon fournit le temps de réponse en ms (les secondes sont converties). |
| `packet_loss_pct` | Perte de paquets en % | Pourcentage fourni par la sonde ; l'agrégat instantané du parc est la moyenne des dernières valeurs des équipements mesurés. |
| `bandwidth_in_mbps`, `bandwidth_out_mbps` | Débit entrant ou sortant en Mb/s | Les unités b/s des sources sont converties en Mb/s ; les interfaces d'un même équipement sont additionnées. |
| `cpu_pct`, `ram_pct` | Utilisation CPU ou mémoire en % | Les sources dont l'unité est incompatible sont écartées plutôt qu'affichées avec une échelle incorrecte. |
| `disk_pct` | Utilisation disque en % | La série retient le maximum des systèmes de fichiers sur l'équipement, pour ne pas masquer un disque saturé derrière les autres. |
| `temp_cpu` | Température CPU en °C | Le maximum des sondes de température de l'équipement est retenu ; NetXMS cherche une DCI dont le nom contient « temp ». |
| `cpu_load` | Charge système (valeur sans unité) | Valeur de charge, distincte du pourcentage CPU ; Centreon mappe notamment `load1`. |
| `proc_count` | Nombre de processus | Valeur numérique de l'item source ; pas de ratio calculé par le NOC. |
| `uptime` | Temps depuis le démarrage, en jours | Les secondes publiées par Zabbix ou Centreon sont divisées par 86 400. La moyenne instantanée est calculée sur les équipements qui publient cette valeur. |
| `if_errors` | Nombre d'erreurs réseau | Les compteurs des items sont additionnés. Ce n'est pas un taux : sans nombre de paquets transmis, KPI-23 reste non calculé. |
| `rssi` | Niveau de signal radio en dBm | NetXMS sélectionne une DCI dont le nom contient « RSSI » ; aucune autre DCI n'est choisie par défaut. |
| `dci_custom` | Mesure personnalisée sans unité générique | Type prévu dans le vocabulaire, mais aucune DCI arbitraire n'est retenue : sans métrique et unité précises, il n'y a pas de valeur générique sûre à afficher. |

## Sources de vérité dans le code

- Catalogue et évaluation du référentiel : `backend/app/services/kpi_catalog.py`.
- État instantané, couverture et score Santé : `backend/app/services/kpi_service.py`
  et `backend/app/services/live_service.py`.
- Calculs d'historique, disponibilité, alertes acquittées et flapping :
  `backend/app/services/availability_service.py`.
- Alertes « à revoir », âges et filtres d'alertes :
  `backend/app/services/alerts_service.py`.
- Fusion, conflits d'état et équipements vus par un seul outil :
  `backend/app/services/interop_service.py`.
- Tickets, SLA et indicateurs d'incidents :
  `backend/app/services/incident_service.py`.
- Séries et agrégations réseau : `backend/app/services/metrics_service.py`.
- Définitions partagées des ratios et des états : `integrations/formulas.py`.
- Agrégats journaliers : `collector/rollup.py` et `collector/history.py`.
- Détection des sources arrêtées et fusion des états : `collector/cycle.py`
  (`_frozen_since`), `collector/merge.py` ; journal de pannes des sources
  maîtres : `collector/downtime.py`.
- Définitions affichées dans les aides « ? » des écrans :
  `frontend/src/lib/glossary.js` (doivent rester conformes à ce document).
