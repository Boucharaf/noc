"""
Nettoyage du référentiel affiché (INC-23, INC-35, AM-31).

Le NOC n'écrit jamais dans les outils : ce module ne corrige que ce qu'il
AFFICHE, et publie ce qu'il a corrigé pour que la source le soit à son tour.

  * « Zôrgho » / « Zorgho » d'une même province : une seule écriture ;
  * sites de test (SITE_TEST_NAMES) : le nom disparaît. L'équipement n'est
    retiré que si AUCUN outil de supervision ne le voit (CI de démonstration
    iTop) : un équipement réel ne doit pas disparaître à cause de son site ;
  * type d'équipement : inventaire de l'outil, sinon rôle porté par le nom
    (SITE-RÔLE-NN). Un type déduit du nom est marqué comme tel et ne compte
    pas dans « Inventaire complet » ;
  * type, rôle et modèle normalisés en trois champs distincts, en français
    (normalize.classify_type) : le type est l'une des catégories du
    dictionnaire de l'agence, le modèle n'est jamais pris pour un type.
"""
from __future__ import annotations

import re
from collections import Counter, defaultdict

from integrations.normalize import classify_model, classify_type, locality_key

from . import config

# Rôles de la convention de nommage de l'agence, avec ou sans numéro.
_ROLES = {
    "RT": "Router", "RTR": "Router", "SW": "Switch", "FW": "Firewall",
    "SRV": "Server", "AP": "AccessPoint", "UPS": "UPS", "VM": "VirtualMachine",
}


def role_from_name(name: str | None) -> str | None:
    """« PA-RTR-01 », « OUAG-MDENP_ANPTIC-RT01 » -> type. Le rôle est le
    dernier segment significatif ; deux rôles différents : rien n'est déduit."""
    found = set()
    for part in re.split(r"[-_.\s]+", (name or "").upper()):
        match = re.fullmatch(r"([A-Z]+?)\d*", part)
        if match and match.group(1) in _ROLES:
            found.add(_ROLES[match.group(1)])
    return found.pop() if len(found) == 1 else None


def _accents(name: str) -> int:
    return sum(1 for char in name if ord(char) > 127)


def merge_spellings(nodes: list) -> list[dict]:
    """Une seule écriture par site et par province.

    Deux sites de même nom dans deux provinces restent distincts. L'écriture
    retenue est la plus accentuée (l'orthographe correcte), puis la plus
    fréquente, puis celle qui n'est pas toute en majuscules.
    """
    groups: dict[tuple, list] = defaultdict(list)
    for node in nodes:
        if node.site and node.site.strip():
            groups[(locality_key(node.site), locality_key(node.province))].append(node)
    # Province inconnue : rejoint le site homonyme s'il est unique.
    for key, province in list(groups):
        if province:
            continue
        known = [k for k in groups if k[0] == key and k[1]]
        if len(known) == 1:
            groups[known[0]].extend(groups.pop((key, "")))

    merged = []
    for (_key, _province), members in groups.items():
        counts = Counter(node.site.strip() for node in members)
        kept = min(counts, key=lambda n: (-_accents(n), -counts[n], n.isupper(), n))
        for node in members:
            node.site = kept
        if len(counts) > 1:
            merged.append({"kept": kept, "names": sorted(counts), "nodes": len(members)})
    return sorted(merged, key=lambda item: (-item["nodes"], item["kept"]))


def drop_test_sites(nodes: list) -> tuple[list, dict]:
    tests = {locality_key(name) for name in config.SITE_TEST_NAMES}
    kept, removed, cleared = [], [], []
    for node in nodes:
        if not node.site or locality_key(node.site) not in tests:
            kept.append(node)
        elif set(node.sources) <= {"itop"}:
            removed.append({"name": node.name, "site": node.site})
        else:
            cleared.append({"name": node.name, "site": node.site})
            node.site = None
            kept.append(node)
    return kept, {"removed": len(removed), "cleared": len(cleared),
                  "samples": (removed + cleared)[:20]}


def complete_types(nodes: list) -> int:
    inferred = 0
    for node in nodes:
        if node.node_type and node.node_type.strip().lower() != "host":
            continue
        declared = next(
            (str(facts["inventory"]["type"]).strip() for facts in node.details.values()
             if isinstance(facts, dict) and (facts.get("inventory") or {}).get("type")),
            None,
        )
        if declared:
            node.node_type = declared
            continue
        role = role_from_name(node.hostname) or role_from_name(node.name)
        if role:
            node.node_type, node.node_type_inferred = role, True
            inferred += 1
    return inferred


def _inventory_model(node) -> str | None:
    """Modèle déclaré par un outil (inventaire NetXMS, Zabbix…), ou None."""
    for facts in (node.details or {}).values():
        model = isinstance(facts, dict) and (facts.get("inventory") or {}).get("model")
        if model and str(model).strip():
            return str(model).strip()
    return None


def normalize_inventory(nodes: list) -> None:
    """Type, rôle et modèle en trois champs (INC-33, AM-32).

    Le rôle vient du type publié (« Router ») ou, à défaut, du nom
    (SITE-RÔLE-NN) ; le modèle, de l'inventaire de l'outil ou d'un « type »
    qui était en fait une référence matérielle. Rien n'est inventé : un
    champ que personne ne publie reste vide.
    """
    for node in nodes:
        category, role, model = classify_type(node.node_type)
        if role is None:
            # Le nom ne précise le rôle que s'il ne CONTREDIT pas le type
            # déclaré : « PA-SW-03 » déclaré Serveur n'est pas un commutateur.
            named, named_role, _m = classify_type(
                role_from_name(node.hostname) or role_from_name(node.name)
            )
            if named_role and named in (category, None):
                role = named_role
        model = _inventory_model(node) or model
        # Modèle reconnu (« WS-C2960X… » : commutateur Cisco) : complète un
        # type absent — marqué déduit — ou un rôle absent, sans jamais
        # contredire un type déclaré.
        family = classify_model(model)
        if family:
            if category is None:
                category, node.node_type_inferred = family[0], True
            if role is None and family[0] == category:
                role = family[1]
        node.node_type = category
        node.role = role
        node.model = model


def curate(nodes: list) -> tuple[list, dict]:
    nodes, tests = drop_test_sites(nodes)
    spellings = merge_spellings(nodes)
    inferred = complete_types(nodes)
    normalize_inventory(nodes)
    return nodes, {
        "site_spellings": spellings,
        "test_sites": tests,
        "types_inferred": inferred,
    }
