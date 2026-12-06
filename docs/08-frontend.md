# 8. Frontend (interface)

## Technologies

| Besoin | Bibliothèque |
|---|---|
| Interface | React, construit par Vite |
| Routage | React Router 7 |
| Données serveur, cache, rafraîchissement | TanStack Query 5 |
| État global (session, préférences) | Zustand |
| Styles | Tailwind CSS et variables CSS (thème sombre et clair) |
| Graphiques | Chart.js |
| Icônes | lucide-react |
| Application installable, notifications | PWA (vite-plugin-pwa, `src/sw.js`) |
| Qualité du code | oxlint (`npm run lint`) |

En production, les fichiers construits sont servis par un nginx interne au
conteneur `frontend`, lui-même derrière la passerelle `nginx`.

## Structure de `frontend/src/`

| Dossier / fichier | Contenu |
|---|---|
| `App.jsx` | Routes, écran d'accueil par rôle, gardes de permission |
| `api/client.js` | Client HTTP : ajoute le jeton, renouvelle la session sur une 401 |
| `api/noc.js` | **Tout le contrat d'API** en un fichier, miroir des routes du backend |
| `api/config.js` | URL de l'API (`/api`) et du WebSocket |
| `hooks/queries.js` | **Toutes les requêtes**, leurs cadences de rafraîchissement, et la couche de compatibilité |
| `hooks/useRealtime.js` | WebSocket : authentification, chien de garde, reconnexion |
| `hooks/useSession.js` | Restauration et maintien de la session |
| `store/auth.js` | Jeton (en mémoire) et utilisateur courant |
| `store/ui.js` | Thème, rafraîchissement automatique (réglé dans « Mon compte »), période globale (`useWindowStore` : 6 h à 12 mois) et mois consulté |
| `store/scope.js` | Périmètre global : région, province, site, organisation, type, recherche ; dernier périmètre de chaque utilisateur (`rememberScope`, `restoreLastScope`) |
| `lib/permissions.js` | Rôles, libellés, permissions d'affichage, écran d'accueil par rôle |
| `lib/vocabulary.js` | Libellés et couleurs : gravités, états, outils, statuts ; mesures (`METRICS`, onglets `PERFORMANCE_METRICS`) ; seuils de repli (`THRESHOLDS`, `METRIC_BANDS`, remplacés par ceux du backend) ; couleur d'une zone (`zoneMeta`) ; classe de liaison (`linkClassOf`) |
| `lib/format.js` | Formatage des nombres, dates, durées |
| `components/layout/` | Coque : barre latérale, bandeau d'état, ticker d'alertes, **barre de filtres unique** (`ScopeBar`) et son sélecteur de site avec recherche (`SitePicker`) |
| `components/ui/` | Briques génériques : panneaux, tableaux, modales, badges, états de chargement, pastille « périmètre · période » d'un bloc (`ScopePill`, via `<Panel scope={…}>`) |
| `components/domain/` | Briques métier : tableaux et fiches d'alerte (`AlertDrawer`) et d'incident iTop (`ItopIncidentDrawer`), carte (`TerritoryMap`) et regroupement de ses points (`MapClusters`), indicateurs réseau (`NetworkVitals`), liens dégradés (`DegradedLinks`), indicateurs d'incidents (`IncidentInsights`), incidents à risque (`SlaAtRisk`), fiche technique d'un équipement (`SourceFacts`) |
| `pages/` | Un fichier par écran |

## Les écrans

| Route | Fichier | Visible par |
|---|---|---|
| `/connexion` | `LoginPage.jsx` | tous |
| `/direction` | `DirectionView.jsx` | directeur |
| `/supervision` | `SupervisionView.jsx` | directeur, chef NOC |
| `/console` | `ConsoleView.jsx` | chef NOC, technicien |
| `/interventions` | `InterventionsPage.jsx` | tous (ordres de travail iTop, lecture seule ; `/terrain` y redirige) |
| `/incidents` | `IncidentsPage.jsx` — tickets iTop, historique, indicateurs | directeur, chef NOC, technicien |
| `/alertes` | `AlertsPage.jsx` — alertes des outils de supervision | tous |
| `/territoire` | `TerritoryPage.jsx` — carte, région → province → site → nœud (`/carte` y redirige) | tous |
| `/equipements`, `/equipements/:id` | `NodesPage.jsx`, `NodeDetailPage.jsx` | tous |
| `/performance` | `PerformancePage.jsx` — courbes multi-séries, classement p95, liens et interfaces, liens dégradés, disponibilité calculée par l'agence ; `?mesure=latency_ms` ouvre l'écran sur une mesure | tous |
| `/sla` | `SlaPage.jsx` — respect des SLA, incidents à risque, contrat iTop | tous |
| `/integrations` | `IntegrationsPage.jsx` — santé de la collecte, disponibilité des outils sur 30 jours, fusion, équipements vus par un seul outil, alertes sans équipement | directeur, chef NOC, technicien |
| `/maintenances` | `MaintenancePage.jsx` | tous (changements iTop et maintenances Zabbix, lecture seule) |
| `/rapports` | `ReportsPage.jsx` — rapports mensuel et hebdomadaire, rapports figés | directeur, chef NOC |
| `/utilisateurs` | `UsersPage.jsx` | chef NOC |
| `/audit` | `AuditPage.jsx` — journal d'audit, lecture seule | chef NOC |
| `/compte` | `AccountPage.jsx` | tous |
| `/mur` | `WallboardPage.jsx` | tous (plein écran, sans menu) |

La visibilité est gérée par `lib/permissions.js`. **Ce n'est qu'un confort** :
le vrai contrôle est fait par le backend (chapitre 5).

Aucun écran ne propose de geste de traitement (acquitter, affecter,
résoudre, signaler une panne) : ces gestes se font dans l'outil source ou
dans iTop, et les écrans en montrent le résultat.

## Périmètre et période : la barre de filtres

`ScopeBar` (sous l'en-tête des écrans de `SCOPED_ROUTES`, `AppShell.jsx`) est
le **seul** endroit où l'on choisit un périmètre ou une période. Elle écrit
dans `store/scope.js` et `store/ui.js` ; chaque requête lit ces stores
(`useScopeParams`, `useWindowStore`). Un nouvel écran ne doit pas créer son
propre filtre : il lit ces deux stores.

- **Cascade** garantie par le store : `setRegion` efface province et site,
  `setProvince` efface le site.
- **Site** : `SitePicker`, désactivé sans province ; la recherche (sans accents
  ni casse, `lib/locality.js` `localityKey`) porte sur tout le parc et range
  les résultats par région ; un choix hors de la province courante appelle
  `setPath` (région, province, site d'un coup).
- **Mémorisation** : le périmètre suit l'onglet (`sessionStorage`), la période
  aussi. `LoginPage` remet tout à zéro à chaque connexion ; le dernier
  périmètre de l'utilisateur (`localStorage`, clé `noc-last-scope:<login>`)
  n'est rétabli que par le bouton « Reprendre ». L'ancienne clé `noc-scope`
  (mémorisation par poste) est effacée au chargement.
- **Pastille de bloc** : `<Panel scope={{ period: "window" }}>` (période de la
  barre), `"live"` (instantané), une durée fixe en texte, ou
  `{ place: "cet équipement" }` pour un bloc qui ne porte pas sur le
  périmètre. `territorial: true` signale un bloc qui ignore organisation et type.
- **Badges du menu** (`SideNav.jsx`) : « périmètre / réseau » dès qu'un filtre
  est actif, organisation, type et recherche compris.

## Seuils et couleurs

Le frontend ne décide d'aucun seuil : `api/noc.js` (`withThresholds`) applique
à chaque `/overview` les seuils publiés par le backend — disponibilité
(`thresholds`) et performance par classe de liaison (`metric_thresholds`). Les
valeurs de `lib/vocabulary.js` ne servent qu'avant la première réponse.
`thresholdColor(mesure, valeur, classe)` et `thresholdText(mesure, classe)`
sont les seules fonctions à utiliser ; la classe d'un équipement se lit sur
son rôle (`linkClassOf(node.role)`). Pour la carte et la fiche site, la
couleur d'une zone vient de `zoneMeta` — jamais des tickets iTop (chapitre 11).

## Comment un écran obtient ses données

```mermaid
flowchart LR
    P[pages/*.jsx] -->|useAlerts, useNodes…| Q[hooks/queries.js]
    Q -->|api.alerts.list…| A[api/noc.js]
    A -->|axios + jeton| B[(backend /api)]
    W[hooks/useRealtime.js] -->|WebSocket /ws/alerts| B
    W -->|invalide le cache| Q
```

Les requêtes sont regroupées par **régime de rafraîchissement** (constantes
`REFRESH` de `queries.js`) :

| Régime | Cadence | Pour |
|---|---|---|
| LIVE | 20 s | Alertes, parc, synthèse (lecture Redis, sans coût) |
| OPERATIONAL | 60 s | Inventaire, interventions, maintenances |
| ANALYTIC | 5 min | Tendances et SLA (agrégats journaliers) |
| ON_DEMAND | jamais automatique | **Courbes** : elles interrogent les outils de production |

Le WebSocket ne remplace pas ce rafraîchissement : il le déclenche plus tôt
quand une alerte arrive. Si la socket tombe sans prévenir, les écrans restent
justes grâce au sondage. L'utilisateur peut couper le rafraîchissement
automatique dans *Mon compte* (utile sur une liaison de secours).

## La couche de compatibilité — à connaître absolument

Les écrans ont été écrits pour **l'ancienne API** (celle de l'entrepôt de
données). Quand le backend a été refondu, ils n'ont pas été réécrits : la fin
de `hooks/queries.js` contient des **hooks de compatibilité** qui
reconstituent les anciennes formes de données à partir des nouvelles.

Exemples :

| Ancien écran attend | L'API renvoie | Adaptation |
|---|---|---|
| un incident avec `id`, `detected_at`, `status`, `description`, `locality` | une alerte avec `key`, `since`, `acknowledged`, `message`, `site` | `toIncident()` |
| `useKpiLocalities(8)` avec `locality`, `total_incidents` | `/kpi/sites` avec `site`, `avg_alerts` | renommage des champs |
| une courbe sous forme de liste de points | un objet `{ points, sampled_nodes, … }` | `useNetworkSeries` rend la liste |

Conséquences pratiques :

- **Un écran qui plante avec « … is not a function » ou « Cannot read
  properties of undefined »** vient presque toujours d'un décalage entre ce que
  l'écran attend et ce que l'API renvoie. Comparer le champ lu par l'écran à la
  réponse réelle (onglet Réseau du navigateur), puis corriger l'adaptation dans
  `queries.js` ou l'écran.
- **Pour un nouvel écran, utiliser directement les hooks natifs** (en haut de
  `queries.js`) et les champs de la nouvelle API, pas les hooks de
  compatibilité.
- La cible à terme est de réécrire chaque écran sur les hooks natifs et de
  supprimer cette couche (chapitre 10).

Quand un écran plante, l'`ErrorBoundary` affiche « Cet écran n'a pas pu
s'afficher » et **le reste de l'application continue de fonctionner**.

## La session côté navigateur

- Le **jeton d'accès** ne vit qu'en mémoire (`store/auth.js`) : un script
  malveillant ne peut pas le lire dans le stockage local.
- Au chargement de la page, la session est **restaurée** par le cookie de
  rafraîchissement (`useSessionBootstrap`).
- Le jeton est **renouvelé 2 minutes avant son expiration** quand l'onglet est
  visible (`useSessionKeepAlive`), et sur toute réponse 401.

## Développer sur le frontend

**Boucle simple** (dans Docker) :

```bash
docker compose up -d --build frontend
```

**Avec rechargement instantané** (Node.js 20+ requis) :

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

Le serveur de développement relaie `/api` et `/ws` vers `http://localhost:8000`
(`vite.config.js`). Or le backend Docker publie un port **aléatoire** : le
trouver avec `docker compose port backend 8000` et adapter la cible du proxy,
ou publier `8000:8000` dans un `docker-compose.override.yml`.

Autres commandes : `npm run build` (construction), `npm run lint` (qualité).

## Ajouter un écran

1. Créer `src/pages/MonEcran.jsx`, en s'appuyant sur les briques de
   `components/ui/` (`Panel`, `QueryBoundary` pour les états chargement / erreur /
   vide, `DataTable`…). Règles à tenir :
   - jamais « — » ni case vide : une valeur absente prend un libellé de `MISSING`
     (`lib/format.js`), et un message vide dit la cause et l'action (`emptyHint`) ;
   - une tuile passe sa requête (`<Stat query={q} …>`) pour afficher un squelette au
     chargement plutôt qu'un faux « Non évaluable » ;
   - un graphique réserve sa hauteur (`minHeight` du `QueryBoundary`) ;
   - une aide passe par `HelpTip` (bouton), jamais par un simple `title`. Sa fiche
     (définition, calcul, source, période) est dans `lib/glossary.js`, retrouvée par le
     libellé de la tuile : ajouter un indicateur = ajouter une entrée, pas un texte dans
     l'écran. `help` sur une tuile ne sert qu'à une précision propre à l'écran (remarque).
     La tuile fournit la période réelle (`period`, sinon lue dans son pied) et l'heure de
     mise à jour (`updatedAt`, sinon tirée de sa `query` par `lib/queryMeta.js`) ;
   - un terme technique dans un texte ou un en-tête : `<Term name="MTTR" />` (pas dans
     un en-tête triable, qui est déjà un bouton) ;
   - un élément cliquable est un `button` ou un lien ; une ligne de tableau cliquable
     prend `tabIndex={0}` et `onKeyDown={rowKeyHandler(…)}` (`lib/a11y.js`).
2. Si une nouvelle donnée est nécessaire : route backend → fonction dans
   `api/noc.js` → hook dans `hooks/queries.js` avec la bonne cadence.
3. Déclarer la route dans `App.jsx`, avec une `Guard` si l'écran est réservé.
4. Ajouter la permission dans `lib/permissions.js` (copie exacte du tuple de
   rôles de la route backend) et l'entrée de menu dans
   `components/layout/SideNav.jsx`.
