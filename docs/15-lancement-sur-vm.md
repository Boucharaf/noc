# 15. Lancer la plateforme et les outils sur une VM de test

Ce chapitre rassemble les commandes qui lancent le NOC et chacun des outils
de laboratoire sur une machine virtuelle de test. Le but est de voir la
plateforme fonctionner de bout en bout **avant la mise en production**. Les
explications détaillées sont dans le [README](../README.md) (§ 2 et § 3) et
dans [tools/README.md](../tools/README.md).

Toutes les commandes s'exécutent dans un terminal bash, **depuis le dossier
du projet**.

> Ce chapitre décrit un environnement de **test**. En production, aucun outil
> de laboratoire, dump ni simulateur n'est lancé : le NOC lit les API des
> outils de l'agence (README § 3.4).

---

## 1. Prérequis de la VM

| Élément | Valeur |
|---|---|
| Docker | Docker Engine avec Compose v2 |
| Mémoire | 4 Go pour le cœur seul ; **8 Go** avec NetXMS et un ou deux outils ; **12 Go et plus** avec Zabbix + iTop + Centreon |
| Disque | 10 Go pour la plateforme ; +2 Go pour la base NetXMS ; +5 Go pour les outils de laboratoire |
| Ports | 8443 et 8888 ouverts au réseau (interface du NOC) ; les autres restent sur `127.0.0.1` |

Ces fichiers **ne sont pas dans git**. Ils se copient à la main sur la VM,
par un canal autorisé :

- `.env` (secrets) ;
- le dump NetXMS `database/netxmsbd07082026.sql` ;
- l'export Centreon `database/alertes.sql`, s'il est utilisé.

---

## 2. Installation (une seule fois)

```bash
git clone https://github.com/Boucharaf/noc.git && cd noc
cp .env.example .env
bash nginx/generate_cert.sh       # certificat HTTPS auto-signé : nginx ne démarre pas sans
```

Dans `.env`, renseigner au minimum `SECRET_KEY`, `POSTGRES_PASSWORD` et
`REDIS_PASSWORD`. Pour générer une valeur aléatoire :

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(48))"
```

`SECRET_KEY` doit faire au moins 32 caractères, sinon le backend refuse de
démarrer. `POSTGRES_PASSWORD` est figé à la création du volume : ne plus le
changer ensuite.

---

## 3. Le cœur du NOC

Cette commande lance le collecteur, le backend, le frontend, nginx, Redis,
PostgreSQL et la sauvegarde :

```bash
docker compose up -d --build
docker compose ps                 # tous les services doivent être « healthy »
```

Créer le premier compte (Chef NOC) :

```bash
docker compose exec backend python scripts/create_user.py \
    -u chefnoc -r chef_noc -n "Chef NOC" -p "MotDePasse"
```

L'interface est ensuite sur `https://<IP-de-la-VM>:8443`. Le navigateur
affiche un avertissement à cause du certificat auto-signé : l'accepter.

À ce stade le tableau de bord est vide : aucun outil n'est encore branché.

---

## 4. Les outils, service par service

| Outil | Commande | Interface (sur la VM) |
|---|---|---|
| **NetXMS** (base restaurée du dump) | `docker compose --profile netxms up -d netxms-db` | — (PostgreSQL, port 5438) |
| **Zabbix** | `docker compose --profile zabbix up -d` | http://localhost:8081 |
| **iTop** | `docker compose --profile itop up -d` | http://localhost:8082 |
| **Centreon** ⚠️ | `docker compose --profile centreon up -d` (voir 4.1 : image non constructible) | http://localhost:8084 |
| **Nagios** | `docker compose --profile nagios up -d nagios` | http://localhost:8085 |
| **Simulateur NSP** | `docker compose --profile nsp up -d --build nsp-sim` | http://localhost:8086 |
| **Équipements de site simulés** (SNMP, trafic, pannes) | `docker compose --profile netlab up -d` | — |
| **Mailpit** (faux serveur de courriel) | `docker compose --profile mail up -d mailpit` | http://localhost:8025 |

Le profil `tools` lance d'un coup Zabbix, iTop, Centreon et Nagios (environ
5 Go de RAM). Tant que l'image Centreon ne se construit pas (4.1), lancer les
outils un par un :

```bash
docker compose --profile netxms --profile zabbix --profile itop \
    --profile nagios --profile nsp --profile mail up -d --build
```

Au premier lancement, Docker affiche pour chaque image du projet
(`noc-tools/provision`, `noc-tools/netdevice`, `noc-tools/centreon`…) :
`pull access denied … repository does not exist`. **Ce n'est pas une erreur** :
ces images n'existent sur aucun registre, Docker essaie de les télécharger,
échoue, puis les construit sur place (« Built »). Pour éviter ces messages,
construire les images avant de les lancer :

```bash
docker compose --profile netlab --profile nsp --profile provision build
```

Seule l'image `noc-tools/centreon` échoue réellement à la construction (4.1).

### 4.1 Étapes complémentaires par outil

> Le pas-à-pas complet de chaque outil (contrôles à blanc, tests de compte,
> erreurs connues, passage en production) est au chapitre
> [16](16-mise-en-service-par-outil.md). Cette section n'en garde que
> l'essentiel.

**NetXMS** : après le lancement de `netxms-db`, restaurer le dump (environ
4 minutes). Choisir d'abord le mot de passe du compte de lecture dans `.env`
(`NETXMS_DB_READER_PASSWORD=…`), puis :

```bash
bash database/restore_netxms_dump.sh
```

Le détail est au chapitre [13](13-mise-en-service-des-donnees.md).

**iTop** : le premier démarrage installe l'application. Attendre la fin de
l'installation avant de continuer :

```bash
docker compose logs -f itop
```

**Zabbix et iTop** : une fois les deux outils sains, déclarer les machines à
superviser. La tâche est ponctuelle et peut être relancée sans risque. Tant
que Centreon n'est pas disponible, le retirer de la liste, sinon la tâche
finit en « Provisionnement incomplet : centreon » :

```bash
docker compose --profile provision run --rm -e PROVISION_TOOLS=zabbix,itop provision
```

Au premier démarrage, `zabbix-server` crée le schéma de sa base, ce qui prend
une à deux minutes. Lancé trop tôt, le provisionnement échoue sur
`user.login : … Unable to select configuration`. Attendre que le serveur ait
fini, puis relancer :

```bash
docker compose --profile zabbix ps                       # zabbix-server et zabbix-web « healthy »
docker compose logs zabbix-server | grep -iE "creating|schema|started|error"
docker compose exec zabbix-db psql -U zabbix -d zabbix -c "select count(*) from config"   # doit valoir 1
```

Si `config` reste à 0 et que `zabbix-server` redémarre en boucle (« its
"users" table is empty »), l'import a été interrompu : PostgreSQL a été tué
faute de mémoire. La limite de `zabbix-db` est de 1 Go dans
`docker-compose.yml` ; une copie plus ancienne du fichier indique 300 Mo,
trop peu pour l'import. Relever la limite, puis recréer la base Zabbix :

```bash
docker compose --profile zabbix stop zabbix-server zabbix-web zabbix-agent
docker compose --profile zabbix up -d zabbix-db          # applique la nouvelle limite
docker compose exec zabbix-db psql -U zabbix -d postgres -c "DROP DATABASE zabbix WITH (FORCE)"
docker compose exec zabbix-db psql -U zabbix -d postgres -c "CREATE DATABASE zabbix OWNER zabbix"
docker compose --profile zabbix up -d                    # zabbix-server importe le schéma
```

**Centreon** : ⚠️ l'image de laboratoire **ne se construit plus depuis
octobre 2026**. Centreon a retiré de ses dépôts publics les versions 22.10 à
24.04. Il faut soit obtenir de l'agence les paquets de son serveur 22.10, soit
reconstruire l'image sur la 24.10, dont l'API lue par le NOC est la même (voir
[tools/README.md](../tools/README.md)). En attendant, laisser
`CENTREON_API_URL` vide ou commentée : le connecteur s'affiche « non
configuré ». Pour voir des données Centreon, utiliser l'export du journal
(README § 3.2). Une fois l'image disponible, déclarer les machines à
superviser :

```bash
docker compose exec centreon /usr/local/bin/provision-lab
```

**Simulateur NSP** : il sert 8 équipements préfixés `LAB-`. Pour lever ou
effacer une alarme à la main :

```bash
curl http://localhost:8086/_sim/state
curl -X POST http://localhost:8086/_sim/alarms -H 'Content-Type: application/json' \
     -d '{"ne_id":"LAB-NSP-7","severity":"critical","text":"Coupure fibre"}'
curl -X DELETE http://localhost:8086/_sim/alarms/<id>
```

---

## 5. Brancher le NOC sur les outils

Le NOC ne lit un outil que si son `<OUTIL>_API_URL` est renseigné dans
`.env`. Les valeurs de laboratoire :

```ini
NETXMS_API_URL=postgresql://netxms-db:5432/netxms
NETXMS_API_USER=noc_reader
NETXMS_API_PASSWORD=<le même que NETXMS_DB_READER_PASSWORD>

ZABBIX_API_URL=http://zabbix-web:8080
NAGIOS_API_URL=http://nagios/nagios

# iTop : compte de service créé par le conteneur au premier démarrage
# (ITOP_LAB_REST_USER / ITOP_LAB_REST_PASSWORD, déjà dans .env.example)
ITOP_API_URL=http://itop
ITOP_API_USER=noc_collector
ITOP_API_PASSWORD=<la valeur de ITOP_LAB_REST_PASSWORD>

# Centreon : seulement si l'image de laboratoire est disponible (4.1)
#CENTREON_API_URL=http://centreon/centreon

NSP_API_URL=http://nsp-sim:8080
NSP_API_USER=admin
NSP_API_PASSWORD=NspLab!2026
NSP_FM_MODE=yang

# Mailpit
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_USE_TLS=false
```

Dans `.env.example`, `ITOP_API_URL`, `ITOP_API_USER` et `ITOP_API_PASSWORD`
sont vides : les remplir comme ci-dessus pour que le NOC lise iTop. Les autres
comptes de laboratoire sont déjà renseignés.

`.env.example` se termine par trois lignes qui branchent Centreon sur l'export
du journal (`COMPOSE_FILE=…`, `CENTREON_API_URL=file:///srv/dumps/alertes.sql`).
Les garder si `database/alertes.sql` est copié sur la VM ; sinon, les
supprimer.

Pour ne plus avoir à nommer les profils à chaque `docker compose up`, les
lister une fois dans `.env` :

```ini
COMPOSE_PROFILES=netxms,zabbix,itop,nagios,nsp,mail
```

Après chaque lancement d'outil ou modification de `.env`, prendre en compte
la configuration :

```bash
docker compose up -d collector backend
```

---

## 6. Vérifier que tout fonctionne

```bash
docker compose ps                                             # services « healthy »
docker compose run --rm collector python -m collector.probe   # ce que chaque outil renvoie
docker compose run --rm collector python -m collector.probe zabbix itop   # certains outils seulement
docker compose logs --tail 50 collector                       # un cycle de collecte par minute
docker compose logs --tail 50 backend
```

Les équipements apparaissent dans le NOC au cycle de collecte suivant, moins
d'une minute après le redémarrage du collecteur. L'écran *Collecte ETL*
indique l'état de chaque outil.

---

## 7. Accéder aux interfaces des outils depuis son poste

### 7.1 Pourquoi un tunnel

Les interfaces des outils de laboratoire ne sont publiées que sur
`127.0.0.1` de la VM, par sécurité : elles ont des mots de passe
d'administration par défaut. Seul le NOC (ports 8443 et 8888) est ouvert au
réseau. Depuis un autre poste, `http://<IP-de-la-VM>:8082` ne répond donc pas.

On ne peut pas non plus les utiliser en ligne de commande depuis la VM : ces
interfaces ont besoin de JavaScript, que les navigateurs texte (`lynx`,
`w3m`) n'exécutent pas.

Un **tunnel SSH** résout le problème. Il relie un port du poste à un port de
la VM, à travers la connexion SSH : le navigateur du poste ouvre
`http://localhost:8082`, et la page est servie par la VM.

| Outil | Port | Adresse sur le poste, tunnel ouvert | Compte par défaut |
|---|---|---|---|
| Zabbix | 8081 | http://localhost:8081 | `ZABBIX_LAB_USER` / `ZABBIX_LAB_PASSWORD` (`Admin` / `zabbix` par défaut) |
| iTop | 8082 | http://localhost:8082 | `admin` / `ITOP_ADMIN_PASSWORD` (`Admin!2026` par défaut) |
| Centreon | 8084 | http://localhost:8084/centreon | `admin` / `CENTREON_LAB_PASSWORD` |
| Nagios | 8085 | http://localhost:8085/nagios | `nagiosadmin` / `NAGIOS_API_PASSWORD` |
| Simulateur NSP | 8086 | http://localhost:8086/_sim/state | — |
| Mailpit | 8025 | http://localhost:8025 | — |

Les mots de passe réels sont ceux du `.env` de la VM.

### 7.2 Trouver l'adresse de la VM

Sur la VM :

```bash
hostname -I        # la première adresse est en général la bonne
whoami             # le nom d'utilisateur SSH
```

### 7.3 Ouvrir le tunnel depuis le poste

Les commandes suivantes se lancent **sur le poste**, pas sur la VM. Sous
Windows 10 et 11, `ssh` est disponible dans PowerShell, dans l'invite de
commandes et dans Git Bash.

Un seul outil, par exemple iTop :

```bash
ssh -L 8082:localhost:8082 utilisateur@IP-de-la-VM
```

Tous les outils en une fois :

```bash
ssh -L 8081:localhost:8081 -L 8082:localhost:8082 -L 8084:localhost:8084 \
    -L 8085:localhost:8085 -L 8086:localhost:8086 -L 8025:localhost:8025 \
    utilisateur@IP-de-la-VM
```

Dans PowerShell, écrire la commande sur une seule ligne : la barre oblique
inverse `\` n'y sert pas de continuation.

Saisir le mot de passe SSH, **laisser la fenêtre ouverte**, puis ouvrir
l'adresse voulue (tableau 7.1) dans le navigateur du poste. Le tunnel se
ferme avec la session SSH (`exit` ou fermeture de la fenêtre).

Pour un tunnel sans session interactive, en arrière-plan :

```bash
ssh -N -f -L 8082:localhost:8082 utilisateur@IP-de-la-VM
```

`-N` n'ouvre pas de terminal sur la VM, `-f` passe en arrière-plan. Ces
options sont pour Linux, macOS ou Git Bash. Sous PowerShell, utiliser `-N`
seul et laisser la fenêtre ouverte.

### 7.4 Avec PuTTY

1. *Session* : *Host Name* = `IP-de-la-VM`, *Port* = `22`.
2. *Connection → SSH → Tunnels* : *Source port* = `8082`, *Destination* =
   `localhost:8082`, puis **Add**. Répéter pour chaque port voulu.
3. Revenir à *Session*, donner un nom dans *Saved Sessions*, **Save**, puis
   **Open** et se connecter.
4. Ouvrir http://localhost:8082 dans le navigateur du poste, PuTTY restant
   ouvert.

### 7.5 Problèmes courants

| Symptôme | Cause | Solution |
|---|---|---|
| `bind [127.0.0.1]:8082: Address already in use` | Le port est déjà pris sur le poste : un autre tunnel, ou un outil local | Fermer l'autre tunnel, ou choisir un autre port local : `-L 9082:localhost:8082`, puis http://localhost:9082 |
| `channel … open failed: connect failed: Connection refused` | L'outil n'est pas démarré sur la VM | Sur la VM : `docker compose --profile <outil> ps`, puis `docker compose --profile <outil> up -d` |
| La page ne charge pas, sans erreur dans la fenêtre SSH | Session SSH fermée | Relancer la commande `ssh` |
| `Connection timed out` sur `ssh` | Port 22 fermé par un pare-feu entre le poste et la VM | Demander l'ouverture du port 22, ou passer par le réseau d'administration |

### 7.6 Tester une API sans navigateur

Pour savoir seulement si un compte fonctionne, interroger l'API directement
depuis la VM, sans tunnel. Exemple avec le compte de service iTop du
collecteur :

```bash
curl -s "http://localhost:8082/webservices/rest.php?version=1.3" \
  --data-urlencode "auth_user=noc_collector" \
  --data-urlencode "auth_pwd=<valeur de ITOP_LAB_REST_PASSWORD>" \
  --data-urlencode 'json_data={"operation":"list_operations"}'
```

`"code":0` : identifiants corrects. `"code":1` avec `Invalid login` :
identifiant ou mot de passe faux.

Le diagnostic du collecteur fait le même contrôle pour tous les outils
branchés :

```bash
docker compose run --rm collector python -m collector.probe itop
```

---

## 8. Arrêter et redémarrer

```bash
docker compose stop                          # arrête le cœur, conserve les données
docker compose --profile zabbix stop         # arrête un outil précis
docker compose start                         # redémarre ce qui a été arrêté
docker compose restart collector             # relance le collecteur seul
```

> ⚠️ **Ne jamais lancer `docker compose down -v`** : l'option `-v` supprime
> les volumes, donc tous les comptes, objectifs SLA, journal d'audit et
> bilans journaliers.
