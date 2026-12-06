/**
 * RBAC côté interface.
 *
 * ⚠️ Confort d'affichage UNIQUEMENT. La seule autorisation qui compte est
 * celle du backend (`app/dependencies/auth.py::require_role`). Ce module
 * sert à masquer un bouton inutile et à éviter un aller-retour voué au
 * 403 — jamais à protéger une donnée.
 *
 * Chaque entrée ci-dessous est la copie EXACTE d'un tuple de rôles déclaré
 * dans une route backend ; la ligne de commentaire indique laquelle. Toute
 * divergence produit soit un bouton mort (403 au clic), soit une fonction
 * cachée à quelqu'un qui y a droit.
 */
export const ROLES = Object.freeze({
  DIRECTEUR: "directeur",
  CHEF_NOC: "chef_noc",
  TECHNICIEN: "technicien",
  AGENT_TERRAIN: "agent_terrain",
});

export const ROLE_LABEL = Object.freeze({
  directeur: "Directeur",
  chef_noc: "Chef NOC",
  technicien: "Technicien NOC",
  agent_terrain: "Agent terrain",
});

export const ROLE_DESCRIPTION = Object.freeze({
  directeur:
    "Vue de pilotage : disponibilité, SLA, tendances, rapports. Aucun geste d'exploitation.",
  chef_noc:
    "Salle de supervision : suivi de tout le réseau, SLA, rapports, gestion des comptes. Les alertes et incidents se traitent dans les outils et dans iTop.",
  technicien:
    "Console d'exploitation : suivi et priorisation des alertes et incidents. L'acquittement et la résolution se font dans l'outil source ou dans iTop.",
  agent_terrain:
    "Terrain : interventions (ordres de travail iTop).",
});

const ALL = [ROLES.DIRECTEUR, ROLES.CHEF_NOC, ROLES.TECHNICIEN, ROLES.AGENT_TERRAIN];

export const PERMISSIONS = Object.freeze({
  // --- Écrans d'accueil, un par profil ---
  VIEW_DIRECTION: [ROLES.DIRECTEUR],
  VIEW_SUPERVISION: [ROLES.DIRECTEUR, ROLES.CHEF_NOC],
  VIEW_CONSOLE: [ROLES.CHEF_NOC, ROLES.TECHNICIEN],
  // Interventions = ordres de travail iTop, en lecture seule.
  VIEW_INTERVENTIONS: ALL,

  // --- Consultation ---
  // routes/incidents.py::_VIEW_HISTORY — l'agent terrain N'A PAS accès à
  // GET /api/incidents (403). Les écrans terrain passent par /api/alerts.
  VIEW_INCIDENTS: [ROLES.DIRECTEUR, ROLES.CHEF_NOC, ROLES.TECHNICIEN],
  VIEW_ALERTS: ALL,
  VIEW_NODES: ALL,
  VIEW_METRICS: ALL,
  VIEW_MAP: ALL,
  VIEW_SLA: ALL,
  VIEW_COVERAGE: ALL,
  VIEW_INTEROP: [ROLES.DIRECTEUR, ROLES.CHEF_NOC, ROLES.TECHNICIEN],
  VIEW_KPI_CATALOG: [ROLES.DIRECTEUR, ROLES.CHEF_NOC, ROLES.TECHNICIEN], // live.py kpi_catalog

  // --- Maintenance ---
  // Lecture seule : les maintenances se planifient dans iTop (changements)
  // ou Zabbix, plus dans le NOC.
  VIEW_MAINTENANCE: ALL,

  // --- Administration ---
  DOWNLOAD_REPORT: [ROLES.DIRECTEUR, ROLES.CHEF_NOC], // report.py::_DOWNLOAD
  // Le Chef NOC SEUL crée les comptes et attribue les rôles. Chacun modifie
  // ses propres identifiants depuis « Mon compte », qui n'exige aucune
  // permission (auth.py::update_me).
  MANAGE_USERS: [ROLES.CHEF_NOC], // users.py::_MANAGE_USERS
  // Journal d'actions : Chef NOC seul (il gère les comptes et en répond).
  VIEW_AUDIT: [ROLES.CHEF_NOC], // audit.py::_VIEW_AUDIT
  MANAGE_SLA_TARGETS: [ROLES.DIRECTEUR, ROLES.CHEF_NOC], // sla.py update_target
  // Rattacher un équipement à un ticket iTop sans CI (territory.py link_ticket).
  LINK_TICKETS: [ROLES.CHEF_NOC, ROLES.TECHNICIEN],
});

export function hasPermission(role, allowedRoles) {
  if (!Array.isArray(allowedRoles)) return false;
  return allowedRoles.includes(role);
}

/** Écran d'accueil de chaque profil — niveaux 1 à 4 du document métier. */
const HOME_BY_ROLE = {
  [ROLES.DIRECTEUR]: "/direction",
  [ROLES.CHEF_NOC]: "/supervision",
  [ROLES.TECHNICIEN]: "/console",
  [ROLES.AGENT_TERRAIN]: "/interventions",
};

export function homeRoute(role) {
  return HOME_BY_ROLE[role] ?? "/console";
}
