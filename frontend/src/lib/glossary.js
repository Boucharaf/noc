/**
 * Glossaire des indicateurs et des termes techniques — l'aide « ? » de chaque
 * tuile et de chaque terme (INC-37, AM-24, AM-33), rédigée pour un décideur.
 *
 * Chaque aide présente CINQ rubriques, toujours dans le même ordre :
 *   1. définition simple ;
 *   2. calcul (formule) ;
 *   3. source ;
 *   4. période — `period` : "instant" (état au dernier cycle de collecte),
 *      "window" (période choisie dans la barre du haut), "month" (mois
 *      sélectionné) ou un texte fixe (« 30 derniers jours ») ;
 *   5. dernière mise à jour — fournie par l'écran (heure de calcul des
 *      données), jamais écrite ici.
 * Plus, si utile, une remarque (`note`) et un exemple (`example`).
 *
 * Une tuile trouve son entrée par son libellé (`glossaryEntry`). Le libellé
 * est normalisé : casse, accents et précision de période entre parenthèses
 * (« Respect des SLA (30 j) ») n'y comptent pas. Ajouter un indicateur =
 * ajouter une entrée ici, pas un texte dans chaque écran.
 *
 * `term` : l'entrée est aussi un terme technique du lexique (légende et
 * composant <Term>).
 */
const ENTRIES = [
  /* ---------------- Termes techniques (lexique) ---------------- */
  {
    term: "MTTD",
    labels: ["mttd"],
    definition: "Mean Time To Detect : délai moyen entre le début réel d'une panne et le moment où le NOC la détecte.",
    formula: "moyenne de (heure de détection − heure réelle de début de panne)",
    source: "aucune aujourd'hui : les outils ne publient que l'heure de détection",
    period: "window",
    note: "Non mesurable tant qu'aucune source (sondes, journaux d'équipement) ne donne l'heure réelle de la coupure.",
    example: "Coupure réelle à 10 h 00, alerte reçue à 10 h 06 : 6 min de détection.",
  },
  {
    term: "MTTA",
    labels: ["mtta", "mtta alertes"],
    definition: "Mean Time To Acknowledge : délai moyen pour qu'un agent prenne en compte (acquitte) une alerte.",
    formula: "moyenne de (heure d'acquittement − heure de détection), sur les alertes acquittées",
    source: "outils de supervision, via le journal du NOC",
    period: "30 derniers jours",
    note: "Sans date fournie par l'outil, l'acquittement est daté du cycle de collecte qui le constate. Cible : moins de 15 min pour une alerte critique.",
    example: "Alerte à 14 h 00, acquittée à 14 h 09 : 9 min.",
  },
  {
    term: "MTTR",
    labels: ["mttr", "mttr moyen", "mttr des alertes", "mttr equipements", "duree moyenne d'une panne"],
    definition: "Mean Time To Repair : temps moyen pour rétablir le service après une panne.",
    formula: "somme des durées de panne closes ÷ nombre de pannes closes",
    source: "journal historique du NOC (pannes d'équipement) ou iTop (tickets)",
    period: "window",
    note: "Une panne = un épisode continu : des coupures rapprochées sont fusionnées.",
    example: "3 pannes de 1 h, 2 h et 3 h : MTTR de 2 h.",
  },
  {
    term: "MTBF",
    labels: ["mtbf", "mtbf moyen", "mtbf equipements", "entre deux pannes (mtbf)"],
    definition: "Mean Time Between Failures : temps moyen de bon fonctionnement entre deux pannes.",
    formula: "temps en service ÷ nombre de pannes",
    source: "journal historique du NOC",
    period: "window",
    note: "Plus il est élevé, plus le parc est fiable. Non évaluable sans au moins une panne sur la période.",
    example: "30 jours en service et 3 pannes : MTBF de 10 jours.",
  },
  {
    term: "SLA",
    labels: ["sla", "respect des sla", "conformite sla", "sla respecte"],
    definition: "Service Level Agreement : engagement de délai de traitement des incidents. Le taux dit la part des incidents traités dans ce délai.",
    formula: "incidents dans les délais ÷ incidents évalués (résolus avec un objectif, ou ouverts mais déjà hors délai)",
    source: "iTop (objectifs de délai par gravité, verdict iTop quand il le calcule)",
    period: "window",
    note: "Cible : 95 % ou plus. Un incident encore ouvert et dans les délais n'est pas compté.",
    example: "19 incidents dans les délais sur 20 évalués : 95 %.",
  },
  {
    term: "TTO",
    labels: ["tto", "prise en charge moy."],
    definition: "Time To Own : temps entre l'ouverture d'un ticket et son affectation à un agent.",
    formula: "moyenne de (heure d'affectation − heure d'ouverture)",
    source: "iTop",
    period: "window",
  },
  {
    term: "TTR",
    labels: ["ttr", "resolution moy."],
    definition: "Time To Resolve : temps entre l'ouverture d'un ticket et sa résolution.",
    formula: "moyenne de (heure de résolution − heure d'ouverture)",
    source: "iTop",
    period: "window",
  },
  {
    term: "CI",
    labels: ["ci"],
    definition: "Configuration Item : un élément de l'inventaire iTop (CMDB) — un équipement, un lien, un serveur.",
    formula: "sans objet (élément d'inventaire)",
    source: "CMDB iTop",
    period: "instant",
    note: "Un ticket rattaché à un CI peut être placé sur la carte et compté dans sa région.",
    example: "Le routeur PA-RTR-01 est un CI ; un ticket qui le cite lui est rattaché.",
  },
  {
    term: "CMDB",
    labels: ["cmdb"],
    definition: "Base de l'inventaire (Configuration Management DataBase) : la liste de référence des équipements, tenue dans iTop.",
    formula: "sans objet (référentiel)",
    source: "iTop",
    period: "instant",
  },
  {
    term: "Non supervisé",
    labels: ["non supervise", "non supervises", "equipements non supervises", "etat inconnu", "equipement non supervise"],
    definition: "Équipement qu'aucun outil n'observe à cet instant : son état n'est pas démontré.",
    formula: "équipements sans mesure récente (au-delà de 5 intervalles de contrôle) ou connus de la seule CMDB",
    source: "outils de supervision et CMDB iTop",
    period: "instant",
    note: "Jamais compté hors service, jamais dans le dénominateur des taux : il est compté à part.",
    example: "Un switch déclaré dans iTop mais absent de Zabbix est non supervisé, pas en panne.",
  },
  {
    term: "Ports libres compris",
    labels: ["ports libres compris", "interfaces activees actives"],
    definition: "Taux d'interfaces actives calculé sur TOUTES les interfaces activées, y compris les ports sans câble.",
    formula: "interfaces activées en service ÷ interfaces activées mesurées",
    source: "NetXMS (état réel des interfaces)",
    period: "instant",
    note: "Un port activé mais libre compte comme inactif sans être en panne : le taux est donc plus bas que la vraie disponibilité des liens.",
    example: "48 ports activés dont 40 câblés et actifs : 83 %, alors qu'aucun lien n'est coupé.",
  },
  {
    term: "Perturbé",
    labels: ["perturbe"],
    definition: "Équipement qui répond, mais avec une anomalie (pertes de paquets, service en défaut, alerte moyenne ou plus).",
    formula: "répond ET porte une alerte de gravité moyenne ou plus",
    source: "outils de supervision",
    period: "instant",
    note: "Compté « en réponse » dans la disponibilité, mais pas « normal » dans le parc en service.",
  },

  /* ---------------- Disponibilité et parc ---------------- */
  {
    labels: ["parc en service", "parc en service (instantane)", "disponibilite du parc"],
    definition: "Part des équipements supervisés qui fonctionnent normalement à cet instant.",
    formula: "équipements normaux ÷ supervisés (normaux + perturbés + hors service)",
    source: "état courant des outils de supervision",
    period: "instant",
    note: "Les non supervisés et les équipements en maintenance sont comptés à part. Ce n'est pas la disponibilité sur la durée.",
  },
  {
    labels: ["disponibilite", "disponibilite moyenne", "disponibilite du mois"],
    definition: "Part du temps où les équipements ont répondu sur la période.",
    formula: "temps où l'équipement répond (normal ou perturbé) ÷ temps supervisé, pondéré par équipement",
    source: "journal historique du NOC (un relevé par cycle de collecte)",
    period: "window",
    note: "Le temps sans observation n'est compté ni pour ni contre. Seuils proposés : cœur 99,9 / 99 %, accès 99 / 97 % (à valider).",
  },
  {
    labels: ["disponibilite netxms"],
    definition: "Disponibilité calculée par l'agence dans NetXMS, relayée telle quelle : indicateur de contrôle.",
    formula: "moyenne simple de l'attribut NetXMS perAvailability des équipements qui le portent",
    source: "NetXMS (calcul de l'agence)",
    period: "calcul NetXMS (voir la date du panneau)",
    note: "La disponibilité officielle du NOC est celle du journal historique.",
  },
  {
    labels: ["equipements hors service", "hors service"],
    definition: "Équipements dont un outil confirme la panne sur une mesure récente.",
    formula: "nombre d'équipements à l'état « hors service »",
    source: "outils de supervision",
    period: "instant",
    note: "Un équipement non supervisé n'est jamais compté hors service. Sur une période, « Hors service » est la durée cumulée de panne.",
  },
  {
    labels: ["equip. supervises", "equipements supervises", "supervises"],
    definition: "Équipements dont l'état est réellement observé par un outil.",
    formula: "normaux + perturbés + hors service",
    source: "outils de supervision",
    period: "instant",
  },
  {
    labels: ["equipements", "equipements connus", "parc total"],
    definition: "Équipements du périmètre, tous états confondus.",
    formula: "inventaire fusionné, un équipement vu par plusieurs outils compté une fois",
    source: "outils de supervision et CMDB iTop",
    period: "instant",
  },
  {
    labels: ["en maintenance (hors taux)", "equipements en maintenance"],
    definition: "Équipements couverts par une maintenance planifiée en cours.",
    formula: "équipements inclus dans une fenêtre de maintenance active",
    source: "iTop (changements) et Zabbix (maintenances)",
    period: "instant",
    note: "Sortis du calcul de disponibilité pendant la fenêtre.",
  },
  {
    labels: ["sante reseau"],
    definition: "Note de 0 à 100 qui résume l'état du réseau en un chiffre.",
    formula: "40 % disponibilité + 20 % incidents + 20 % alertes critiques (−10 pts par critique) + 20 % couverture de supervision",
    source: "calcul du NOC sur les outils de supervision et iTop",
    period: "instant",
    note: "Pondérations et barème proposés, à valider par la direction. Les composantes indisponibles sont signalées sous la note.",
  },
  {
    labels: ["pannes", "pannes (episodes)"],
    definition: "Nombre de périodes continues de panne confirmée.",
    formula: "nombre d'épisodes « hors service » ; plusieurs alertes d'un même épisode comptent pour une panne",
    source: "journal historique du NOC",
    period: "window",
  },

  /* ---------------- Mesures réseau ---------------- */
  {
    labels: ["perte paquets", "perte de paquets"],
    definition: "Part des paquets envoyés qui n'arrivent pas.",
    formula: "moyenne des pertes de paquets mesurées sur les équipements qui la publient",
    source: "Zabbix, Centreon (sondes ICMP)",
    period: "instant",
    note: "Seuil proposé : 2 % au plus.",
  },
  {
    labels: ["latence moy.", "latence"],
    definition: "Temps d'aller-retour moyen d'un paquet vers les équipements.",
    formula: "moyenne des temps de réponse ICMP mesurés",
    source: "Zabbix, Centreon (sondes ICMP)",
    period: "instant",
    note: "Seuil proposé : 100 ms au plus.",
  },
  {
    labels: ["debit up", "debit down"],
    definition: "Débit moyen entrant (up) ou sortant (down) des interfaces mesurées.",
    formula: "moyenne des débits mesurés par équipement",
    source: "Zabbix, Centreon, NetXMS",
    period: "instant",
  },
  {
    labels: ["cpu moyen", "cpu"],
    definition: "Charge moyenne du processeur des équipements.",
    formula: "moyenne des taux d'utilisation CPU mesurés",
    source: "Zabbix, Centreon",
    period: "instant",
    note: "Seuil proposé : 80 % au plus.",
  },
  {
    labels: ["memoire moy.", "memoire"],
    definition: "Occupation moyenne de la mémoire des équipements.",
    formula: "moyenne des taux d'occupation mémoire mesurés",
    source: "Zabbix, Centreon",
    period: "instant",
    note: "Seuil proposé : 85 % au plus.",
  },
  {
    labels: ["disque moyen", "disque"],
    definition: "Occupation moyenne des disques des équipements.",
    formula: "moyenne des taux d'occupation disque mesurés",
    source: "Zabbix, Centreon",
    period: "instant",
    note: "Seuil proposé : 90 % au plus.",
  },
  {
    labels: ["uptime moyen", "uptime"],
    definition: "Temps moyen depuis le dernier redémarrage des équipements.",
    formula: "moyenne des durées de fonctionnement continu publiées",
    source: "Zabbix, Centreon, NetXMS",
    period: "instant",
  },
  {
    labels: ["couverture des mesures", "mesures non collectees", "mesures reseau"],
    definition: "Mesures suivies par le NOC que les outils branchés publient réellement sur ce périmètre.",
    formula: "mesures publiées ÷ mesures suivies",
    source: "Zabbix, Centreon, NetXMS",
    period: "instant",
    note: "Une mesure non collectée n'est pas à zéro : elle est inconnue.",
  },
  {
    labels: ["liens surveilles actifs", "liens surveilles coupes"],
    definition: "Liens que l'outil attend actifs, et ceux d'entre eux qui sont coupés.",
    formula: "liens attendus en service ÷ liens attendus",
    source: "NetXMS (état réel des interfaces)",
    period: "instant",
    note: "« Non surveillé » si aucun lien attendu n'est déclaré.",
  },
  {
    labels: ["capacite active", "capacite installee"],
    definition: "Débit nominal cumulé des interfaces en service.",
    formula: "somme des vitesses nominales des interfaces actives",
    source: "NetXMS",
    period: "instant",
    note: "Capacité installée, pas débit utilisé.",
  },

  /* ---------------- Incidents iTop ---------------- */
  {
    labels: ["incidents iTop ouverts", "incidents ouverts", "incidents itop", "ouvertes"],
    definition: "Tickets d'incident iTop non résolus et non clos.",
    formula: "nombre de tickets iTop au statut ouvert, affecté, en attente ou réouvert",
    source: "iTop",
    period: "instant",
  },
  {
    labels: ["incidents"],
    definition: "Incidents iTop ouverts sur la période, résolus ou non.",
    formula: "nombre de tickets dont la date d'ouverture est dans la période",
    source: "iTop",
    period: "window",
  },
  {
    labels: ["critiques", "majeurs", "majeures", "haute priorite"],
    definition: "Incidents de cette gravité, en cours.",
    formula: "tickets ouverts de priorité correspondante",
    source: "iTop",
    period: "instant",
  },
  {
    labels: ["non affectes", "non affectees", "interventions non affectees"],
    definition: "Tickets qu'aucun agent ne traite encore.",
    formula: "tickets ouverts sans agent affecté",
    source: "iTop",
    period: "instant",
    note: "Objectif : zéro pour les critiques.",
  },
  {
    labels: ["sla depasse", "sla depasses"],
    definition: "Incidents résolus après leur objectif, ou encore ouverts alors que l'objectif est déjà dépassé.",
    formula: "tickets dont le temps de résolution dépasse l'objectif de leur gravité",
    source: "iTop",
    period: "window",
    note: "Non évaluable si iTop ne répond pas.",
  },
  {
    labels: ["en cours, dans les delais"],
    definition: "Incidents encore ouverts dont l'objectif n'est pas atteint : ils peuvent encore être tenus.",
    formula: "tickets ouverts dont le temps écoulé est inférieur à l'objectif",
    source: "iTop",
    period: "instant",
    note: "Ils ne comptent pas dans le taux de respect des SLA.",
  },
  {
    labels: ["incidents resolus"],
    definition: "Incidents résolus ou clos sur la période.",
    formula: "tickets dont la date de résolution est dans la période",
    source: "iTop",
    period: "window",
  },
  {
    labels: ["rattaches a un equipement", "tickets rattaches a un equipement"],
    definition: "Part des tickets iTop ouverts liés à un équipement (CI).",
    formula: "tickets ouverts liés à un CI, ou citant un équipement connu dans leur titre ÷ tickets ouverts",
    source: "iTop",
    period: "instant",
    note: "Un ticket non rattaché ne peut être placé ni sur la carte ni dans une région. Cible : 95 % ou plus.",
  },
  {
    labels: ["nouveaux (1 h)"],
    definition: "Tickets ouverts au cours de la dernière heure.",
    formula: "tickets dont la date d'ouverture date de moins d'une heure",
    source: "iTop",
    period: "dernière heure",
  },

  /* ---------------- Alertes des outils ---------------- */
  {
    labels: ["alertes critiques non acquittees"],
    definition: "Alertes critiques des outils que personne n'a encore prises en compte.",
    formula: "alertes actives de gravité critique, non acquittées dans l'outil",
    source: "Zabbix, Centreon, NetXMS, Nagios, Nokia NSP",
    period: "instant",
    note: "Celles actives depuis plus de 30 jours sont marquées « À revoir ».",
  },
  {
    labels: ["a traiter", "non acquittes"],
    definition: "Alertes actives que personne n'a encore prises en compte.",
    formula: "alertes actives non acquittées dans l'outil source",
    source: "outils de supervision",
    period: "instant",
  },
  {
    labels: ["> 24 h", "plus ancien non acq."],
    definition: "Alertes actives depuis plus de 24 heures.",
    formula: "alertes actives dont la détection date de plus de 24 h",
    source: "outils de supervision",
    period: "instant",
    note: "Au-delà de 30 jours, une alerte est marquée « À revoir ».",
  },
  {
    labels: ["sites touches"],
    definition: "Sites ayant au moins un équipement hors service ou une alerte active.",
    formula: "nombre de sites distincts concernés",
    source: "outils de supervision",
    period: "instant",
  },
  {
    labels: ["alertes outils", "alertes actives (moy.)", "critiques actives (moy.)"],
    definition: "Alertes techniques émises par les outils de supervision.",
    formula: "nombre d'alertes actives (en moyenne sur le mois pour les rapports)",
    source: "Zabbix, Centreon, NetXMS, Nagios, Nokia NSP",
    period: "window",
  },
  {
    labels: ["alertes corrigees"],
    definition: "Alertes du mois que l'outil a closes.",
    formula: "alertes apparues dans le mois et fermées depuis",
    source: "journal du NOC",
    period: "month",
  },
  {
    labels: ["anterieures non corrigees"],
    definition: "Alertes apparues avant le mois et toujours actives.",
    formula: "alertes actives dont la détection précède le mois",
    source: "journal du NOC",
    period: "month",
  },

  /* ---------------- Maintenances et interventions ---------------- */
  {
    labels: ["en cours", "a venir", "terminees (30 j)", "terminees"],
    definition: "Maintenances planifiées, selon leur avancement.",
    formula: "fenêtres de maintenance en cours, à venir, ou terminées sur 30 jours",
    source: "iTop (changements) et Zabbix (maintenances)",
    period: "instant",
    note: "Un équipement en maintenance sort du calcul de disponibilité.",
  },
  {
    labels: ["interventions ouvertes"],
    definition: "Interventions terrain non clôturées.",
    formula: "ordres d'intervention iTop ouverts",
    source: "iTop",
    period: "instant",
  },
  {
    labels: ["cloturees (30 j)", "cloturees"],
    definition: "Interventions clôturées récemment.",
    formula: "ordres d'intervention clos sur les 30 derniers jours",
    source: "iTop",
    period: "30 derniers jours",
  },

  /* ---------------- Collecte et qualité des données ---------------- */
  {
    labels: ["sources operationnelles"],
    definition: "Outils sources qui ont répondu au dernier cycle de collecte.",
    formula: "outils en état « opérationnel » ÷ outils configurés",
    source: "collecteur du NOC",
    period: "instant",
  },
  {
    labels: ["intervalle de collecte"],
    definition: "Temps entre deux interrogations des outils sources.",
    formula: "durée configurée d'un cycle du collecteur",
    source: "configuration du collecteur",
    period: "instant",
  },
  {
    labels: ["plateforme"],
    definition: "État des services du NOC lui-même (base, cache, collecteur).",
    formula: "« opérationnelle » si tous les contrôles de santé répondent",
    source: "contrôle de santé du backend NOC",
    period: "instant",
  },
  {
    labels: ["fraicheur de la collecte"],
    definition: "Temps écoulé depuis le dernier cycle de collecte réussi.",
    formula: "heure actuelle − heure du dernier instantané",
    source: "collecteur du NOC",
    period: "instant",
    note: "Au-delà de deux cycles, les chiffres de l'écran ne sont plus à jour.",
  },
  {
    labels: ["couverture de supervision (cmdb)"],
    definition: "Part des équipements de l'inventaire iTop réellement observés par un outil de supervision.",
    formula: "CI de la CMDB vus par un outil ÷ CI de la CMDB",
    source: "CMDB iTop et outils de supervision",
    period: "instant",
    note: "Détecte les zones aveugles.",
  },
  {
    labels: ["inventaire complet (type et site)"],
    definition: "Part des équipements dont le type et le site sont connus.",
    formula: "équipements avec type ET site ÷ équipements",
    source: "inventaire fusionné des outils",
    period: "instant",
    note: "Sans eux, impossible de regrouper par type, de situer sur la carte ou d'appliquer des seuils par type.",
  },
  {
    labels: ["noms hors convention"],
    definition: "Équipements dont le nom ne suit pas la convention de l'agence (SITE-RÔLE-NN, par exemple PA-RTR-01).",
    formula: "équipements dont le nom ne correspond pas au modèle NODE_NAME_PATTERN",
    source: "inventaire fusionné des outils",
    period: "instant",
  },
  {
    labels: ["sites ecrits de plusieurs facons"],
    definition: "Sites dont le nom diffère seulement par les accents ou la casse selon l'outil (« Zôrgho » / « Zorgho »).",
    formula: "groupes de noms de site identiques une fois accents et casse retirés",
    source: "inventaire fusionné des outils",
    period: "instant",
    note: "Réunis à l'affichage ; à harmoniser aussi dans l'outil source.",
  },
  {
    labels: ["temp. cpu"],
    definition: "Température du processeur de l'équipement.",
    formula: "dernière valeur publiée par la sonde de température",
    source: "Zabbix, Centreon",
    period: "instant",
    note: "Seuil proposé : 75 °C au plus.",
  },
  {
    labels: ["equipements fusionnes"],
    definition: "Équipements vus par plusieurs outils et réunis en une seule fiche.",
    formula: "doublons rapprochés par nom, adresse IP ou identité vérifiée",
    source: "collecteur du NOC (fusion des inventaires)",
    period: "instant",
    note: "Évite de compter deux fois un même équipement.",
  },
  {
    labels: ["identites confirmees"],
    definition: "Rapprochements établis sur un identifiant fiable (numéro de série, identifiant d'outil vérifié).",
    formula: "équipements fusionnés sur une identité vérifiée",
    source: "collecteur du NOC",
    period: "instant",
  },
  {
    labels: ["correspondances ambigues"],
    definition: "Équipements qui pourraient être le même, sans preuve suffisante : ils restent séparés.",
    formula: "paires au nom ou à l'adresse proches sans identité commune",
    source: "collecteur du NOC",
    period: "instant",
    note: "À trancher dans les outils sources (nom ou adresse à harmoniser).",
  },
  {
    labels: ["conflits d'etat"],
    definition: "Équipements dont les outils donnent des états contradictoires (l'un en service, l'autre hors service).",
    formula: "équipements fusionnés dont les états par outil divergent",
    source: "collecteur du NOC",
    period: "instant",
    note: "L'état affiché est alors « Inconnu » : le conflit n'est jamais masqué.",
  },
  {
    labels: ["equipements sur un site de test"],
    definition: "Équipements rattachés à un site de démonstration (SITE_TEST_NAMES).",
    formula: "équipements dont le site figure dans la liste des sites de test",
    source: "inventaire fusionné des outils",
    period: "instant",
    note: "Un équipement vu par un outil reste affiché, sans site ; les autres sont masqués.",
  },
];

export const normalise = (label) =>
  String(label ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s*\((?:\d+\s*(?:h|j|mois)|instantane)\)\s*$/, "")
    .trim();

const INDEX = new Map();
for (const entry of ENTRIES) {
  for (const label of entry.labels) INDEX.set(normalise(label), entry);
  if (entry.term) INDEX.set(normalise(entry.term), entry);
}

/** Entrée structurée d'un indicateur ou d'un terme, ou undefined. */
export function glossaryEntry(label) {
  if (typeof label !== "string") return undefined;
  return INDEX.get(normalise(label));
}

/** Les termes techniques, dans l'ordre du lexique (légende). */
export const TERMS = ENTRIES.filter((entry) => entry.term);

/** Libellé lisible d'une période d'entrée (`period`). */
export function periodText(period, windowText) {
  if (!period) return undefined;
  if (period === "instant") return "instantané — état au dernier cycle de collecte";
  if (period === "window") return windowText ? `période choisie (${windowText})` : "période choisie";
  if (period === "month") return "mois sélectionné";
  return period;
}

/**
 * Texte d'une ligne (écran mural, `title`) : définition, calcul, source.
 * Les écrans interactifs utilisent `<HelpTip entry=…>`, plus complet.
 */
export function helpFor(label) {
  const entry = glossaryEntry(label);
  if (!entry) return undefined;
  return [
    entry.definition,
    entry.formula && `Calcul : ${entry.formula}.`,
    entry.source && `Source : ${entry.source}.`,
    entry.note,
  ]
    .filter(Boolean)
    .join(" ");
}
