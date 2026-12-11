# 16. Mise en service outil par outil

Ce chapitre donne, **pour chaque outil**, les étapes dans l'ordre pour qu'il
alimente le NOC, avec à chaque étape la commande de contrôle et ce qu'on doit
voir. Il couvre deux situations :

- **Laboratoire / semi-production** : une VM de test, avec les outils de
  laboratoire (conteneurs du projet) ou le dump NetXMS. Le lancement de la VM
  elle-même est au chapitre [15](15-lancement-sur-vm.md).
- **Production** : le NOC lit les outils **de l'agence**, par leurs API, avec
  des comptes en lecture seule. Aucun conteneur d'outil, dump ni simulateur.

Toutes les commandes se lancent depuis le dossier du projet. Sur une VM où
l'utilisateur n'est pas dans le groupe `docker`, les préfixer par `sudo`.

---

## 0. Règles communes à tous les outils

### 0.1 Le cycle de mise en service

Pour chaque outil, toujours le même enchaînement :

1. **Préparer** l'outil (laboratoire : le démarrer ; production : obtenir
   l'URL et un compte en lecture).
2. **Renseigner `.env`** : `<OUTIL>_API_URL`, le compte, les options.
3. **Tester sans rien publier** avec le diagnostic du collecteur :
   ```bash
   docker compose run --rm collector python -m collector.probe <outil>
   ```
   Il lit l'outil comme le ferait un cycle de collecte, affiche ce qu'il
   trouve (version, équipements, alertes, part localisée) et ne publie rien.
   Outils possibles : `zabbix`, `centreon`, `itop`, `netxms`, `nagios`, `nsp`.
4. **Prendre en compte la configuration** :
   ```bash
   docker compose up -d collector backend
   ```
5. **Vérifier dans le NOC** : écran *Collecte ETL* (outil « sain ») et
   journaux du collecteur :
   ```bash
   docker compose logs --tail 50 collector | grep -iE "<outil>|error|warning"
   ```

Pour garder une trace de la recette (rapport JSON sans aucun secret,
transmissible) :

```bash
docker compose run --rm -v "$PWD:/out" collector \
  python -m collector.probe --json /out/recette.json
```

Les critères d'acceptation d'un connecteur sont au chapitre
[9](09-exploitation.md#recette-des-connecteurs).

### 0.2 Pièges de `.env` qui touchent tous les outils

| Piège | Effet | Bonne pratique |
|---|---|---|
| Un `$` dans un mot de passe | Docker Compose le prend pour une variable : `Abc$123` arrive sous la forme `Abc`. L'outil répond « Invalid login » alors que le mot de passe est juste | Mettre la valeur entre apostrophes : `ITOP_API_PASSWORD='Abc$123'`, ou doubler le `$` : `Abc$$123` |
| Espaces, `#`, guillemets dans une valeur | Valeur tronquée ou mal lue | Entourer la valeur d'apostrophes |
| `docker compose restart` après un changement de `.env` | Le conteneur garde les anciennes valeurs | Toujours `docker compose up -d collector backend` |
| Même variable définie deux fois | C'est la **dernière** ligne qui compte (cas de `CENTREON_API_URL` en fin de `.env.example`) | `grep -n '^CENTREON_API_URL=' .env` pour repérer les doublons |
| URL d'outil vide | L'outil est « non configuré » : ni erreur, ni donnée | Normal pour un outil qu'on ne branche pas |

Pour voir exactement ce que reçoit le collecteur, sans afficher les mots de
passe :

```bash
docker compose exec collector sh -c 'env | grep -E "_API_(URL|USER)=" | sort'
docker compose exec collector sh -c 'for v in $(env | grep -oE "^[A-Z]+_API_PASSWORD"); do eval "echo $v : \${#$v} caractères"; done'
```

La seconde commande affiche la **longueur** de chaque mot de passe : une
longueur plus courte que prévu trahit un `$` mal protégé.

### 0.3 Laboratoire ou production : ne jamais mélanger

`.env.example` contient un bloc « laboratoire local » (section 4) et un bloc
« production de l'agence » (section 5). **Un seul des deux doit être actif.**
En production, retirer aussi :

- `COMPOSE_PROFILES` (aucun outil de laboratoire) ;
- `COMPOSE_FILE=…docker-compose.dumps.yml` et `COMPOSE_PATH_SEPARATOR` ;
- `CENTREON_API_URL=file:///…`.

Les conteneurs de laboratoire (`provision`, `itop`, `zabbix-web`) lisent
leurs propres variables `*_LAB_*` et jamais `ZABBIX_API_*` ni `ITOP_API_*` :
un `provision` lancé par erreur n'écrit donc jamais chez l'agence.

---

## 1. NetXMS

NetXMS se lit de deux façons, choisies par la forme de `NETXMS_API_URL` :
`postgresql://…` (base en lecture seule) ou `https://…` (API Web
`netxms-websvc`).

### 1.A Laboratoire : base restaurée depuis le dump

> ⚠️ Le dump contient l'inventaire **réel** du réseau de l'agence. Il ne doit
> être copié que sur une machine autorisée, par un canal autorisé, et n'entre
> jamais dans git.

**Étape 1 — Copier le dump** dans `database/` et vérifier :

```bash
ls -lh database/netxmsbd07082026.sql
head -c 200 database/netxmsbd07082026.sql | grep -c "PostgreSQL database dump"   # doit afficher 1
```

S'il est compressé : `gunzip -k database/netxmsbd07082026.sql.gz`.

**Étape 2 — Choisir le mot de passe du compte de lecture** dans `.env` :

```ini
NETXMS_DB_READER_PASSWORD=<mot de passe sans $, ou entre apostrophes>
```

Contrôle (doit afficher 1) :

```bash
grep -c '^NETXMS_DB_READER_PASSWORD=.' .env
```

**Étape 3 — Démarrer la base** :

```bash
docker compose --profile netxms up -d netxms-db
docker compose --profile netxms ps netxms-db          # « healthy »
```

**Étape 4 — Contrôle à blanc de la restauration** (ne modifie rien) :

```bash
bash database/restore_netxms_dump.sh --dry-run
```

Il vérifie le dump, la base cible et affiche le plan. La ligne
`noc_reader : oui` confirme que le mot de passe de l'étape 2 est lu. Si la
base contient déjà des tables (restauration précédente ou interrompue), il le
signale : ajouter `--force` à l'étape 5.

**Étape 5 — Restaurer** (environ 4 minutes : restauration, purge des secrets
du dump, création de `noc_reader`) :

```bash
bash database/restore_netxms_dump.sh            # ou --force, voir étape 4
```

**Étape 6 — Vérifier la base** :

```bash
docker compose --profile netxms exec -T netxms-db psql -U netxms -d netxms -c \
  "select (select count(*) from nodes) as noeuds, (select count(*) from alarms) as alarmes"
docker compose --profile netxms exec -T netxms-db psql -U netxms -d netxms -c \
  "select var_value from metadata where var_name = 'SchemaVersion'"
```

**Étape 7 — Brancher le NOC** dans `.env` :

```ini
NETXMS_API_URL=postgresql://netxms-db:5432/netxms
NETXMS_API_USER=noc_reader
NETXMS_API_PASSWORD=<la même valeur que NETXMS_DB_READER_PASSWORD>
```

**Étape 8 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe netxms
docker compose up -d collector backend
```

Attendu : environ 1 400 équipements et 800 alarmes, figés à la date du dump.

**Remettre à jour les droits de `noc_reader`** (après une mise à jour de
`database/netxms_readonly_role.sql`, sur une base **déjà restaurée**). Copier
la commande **telle quelle** : c'est elle qui va chercher le mot de passe
dans `.env`, il ne faut pas y écrire la valeur.

```bash
docker compose exec -T netxms-db psql -U netxms -d netxms \
  -v reader_password="$(grep -E '^NETXMS_DB_READER_PASSWORD=' .env | cut -d= -f2-)" \
  -f - < database/netxms_readonly_role.sql
```

| Message | Cause | Solution |
|---|---|---|
| `empty string is not a valid password, clearing password` | Le `grep` n'a rien trouvé : commande modifiée, ou `NETXMS_DB_READER_PASSWORD` vide | Corriger `.env`, relancer la commande telle quelle. Entre-temps, `noc_reader` n'a plus de mot de passe |
| `relation "public.metadata" does not exist` | La base est vide : le dump n'a pas été restauré | Étapes 4 et 5 |
| `dump introuvable` | Fichier absent ou mal nommé | Étape 1, ou passer le chemin : `bash database/restore_netxms_dump.sh chemin/du/dump.sql` |

### 1.B Production

**Étape 1 — Choisir l'accès avec l'agence** :

| Accès | Ce que l'agence fait | `.env` |
|---|---|---|
| Base (recommandé : validé sur le dump) | L'administrateur de la base NetXMS joue `database/netxms_readonly_role.sql`, sur la production ou une réplique. Le fichier est aussi la demande à lui transmettre : il dit exactement quels droits sont accordés | `NETXMS_API_URL=postgresql://<hôte>:5432/netxms?sslmode=verify-full`, `NETXMS_API_USER=noc_reader` |
| API Web | Créer un compte NetXMS en lecture sur les objets et alarmes | `NETXMS_API_URL=https://<hôte>/api`, compte et mot de passe |

Commande à transmettre à l'administrateur (accès base) :

```bash
psql -d netxms -v reader_password='<mot de passe choisi>' -f netxms_readonly_role.sql
```

**Étape 2 — Vérifier le réseau** depuis la VM du NOC :

```bash
nc -zv <hôte-netxms> 5432        # accès base
curl -sI https://<hôte-netxms>/api | head -1    # accès API
```

**Étape 3 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe netxms
docker compose up -d collector backend
```

L'accès API n'a jamais été confronté à l'instance de l'agence : le diagnostic
affiche les **noms des champs reçus**, à comparer avec la liste du chapitre
[9](09-exploitation.md#recette-des-connecteurs).

---

## 2. Zabbix

### 2.A Laboratoire

**Étape 1 — Vérifier la limite mémoire de la base** (l'import initial échoue
sous 1 Go) :

```bash
sed -n '/^  zabbix-db:/,/^  zabbix-server:/p' docker-compose.yml | grep mem_limit   # doit afficher 1g
```

**Étape 2 — Démarrer** :

```bash
docker compose --profile zabbix up -d
docker compose logs -f zabbix-server     # attendre « Starting Zabbix Server », puis Ctrl+C
```

**Étape 3 — Vérifier que la base est initialisée** :

```bash
docker compose exec zabbix-db psql -U zabbix -d zabbix -c \
  "select (select count(*) from config) as config, (select count(*) from users) as users"
docker compose --profile zabbix ps          # zabbix-server « Up », pas « Restarting »
```

Attendu : `config` = 1 et `users` > 0.

**Étape 4 — Déclarer les machines à superviser** (idempotent ; retirer
`centreon` tant que son image n'est pas disponible) :

```bash
docker compose --profile provision run --rm -e PROVISION_TOOLS=zabbix,itop provision
```

Attendu : aucune ligne `ERROR`, pas de « Provisionnement incomplet ».

**Étape 5 — Réseau de site simulé** (facultatif : équipements SNMP avec
trafic et pannes) :

```bash
docker compose --profile netlab up -d
```

**Étape 6 — Brancher le NOC** : `.env.example` contient déjà les bonnes
valeurs.

```ini
ZABBIX_API_URL=http://zabbix-web:8080
ZABBIX_API_USER=${ZABBIX_LAB_USER}
ZABBIX_API_PASSWORD=${ZABBIX_LAB_PASSWORD}
```

**Étape 7 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe zabbix
docker compose up -d collector backend
```

| Message | Cause | Solution |
|---|---|---|
| `user.login : … Unable to select configuration` | La base Zabbix n'est pas initialisée : import en cours, ou interrompu | Étape 3. Si `config` vaut 0 et que `zabbix-server` redémarre en boucle (« its "users" table is empty »), voir ci-dessous |
| `No address associated with hostname` | Conteneurs Zabbix arrêtés | `docker compose --profile zabbix up -d` |
| `pull access denied for noc-tools/…` | Docker cherche sur un registre une image du projet, puis la construit | Sans conséquence. Pour l'éviter : `docker compose --profile netlab --profile provision build` |

**Réinitialiser la base Zabbix du laboratoire** (import interrompu ; perd le
contenu du Zabbix de laboratoire, à reprovisionner ensuite) :

```bash
docker compose --profile zabbix stop zabbix-server zabbix-web zabbix-agent
docker compose --profile zabbix up -d zabbix-db
docker compose exec zabbix-db psql -U zabbix -d postgres -c "DROP DATABASE zabbix WITH (FORCE)"
docker compose exec zabbix-db psql -U zabbix -d postgres -c "CREATE DATABASE zabbix OWNER zabbix"
docker compose --profile zabbix up -d
```

Puis reprendre à l'étape 3.

### 2.B Production

**Étape 1 — Demander à l'agence** :

- un compte de service avec un **rôle en lecture** et le droit de **lecture
  sur les groupes d'hôtes** à superviser. Sans ce droit, l'API répond avec une
  liste vide (seul un Super admin voit tout sans droits) ;
- de préférence un **jeton d'API** pour ce compte (*Utilisateurs → Jetons
  d'API*) : il n'expire pas et se révoque sans toucher au compte.

**Étape 2 — Vérifier la convention de site** : le NOC déduit le site des
groupes d'hôtes nommés `Site/<nom>` ou `Localité/<nom>`.

**Étape 3 — `.env`** :

```ini
ZABBIX_API_URL=https://<zabbix-agence>/api_jsonrpc.php
ZABBIX_API_TOKEN=<jeton>            # prioritaire sur le couple identifiant/mot de passe
ZABBIX_VERIFY_SSL=true
```

**Étape 4 — Tester l'API depuis la VM** (doit renvoyer la version) :

```bash
curl -s https://<zabbix-agence>/api_jsonrpc.php -H 'Content-Type: application/json-rpc' \
  -d '{"jsonrpc":"2.0","method":"apiinfo.version","params":{},"id":1}'
```

**Étape 5 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe zabbix
docker compose up -d collector backend
```

Si le diagnostic trouve 0 équipement alors que l'API répond : droits de
lecture sur les groupes d'hôtes manquants (étape 1).

**Étape 6 — Faire superviser le NOC par Zabbix** : importer
`monitoring/zabbix/noc_resina_by_http.yaml` dans le Zabbix de l'agence
(chapitre [9](09-exploitation.md#faire-superviser-le-noc-par-zabbix)).

---

## 3. iTop

### 3.A Laboratoire

**Étape 1 — Vérifier les comptes dans `.env`** avant le premier démarrage :

```ini
ITOP_ADMIN_USER=admin
ITOP_ADMIN_PASSWORD=Admin!2026          # compte de l'interface
ITOP_LAB_REST_USER=noc_collector
ITOP_LAB_REST_PASSWORD=CollecteNOC!2026 # compte de service, créé par le conteneur
```

Si `ITOP_LAB_REST_PASSWORD` est vide, le compte de service n'est pas créé.

**Étape 2 — Démarrer et attendre la fin de l'installation** :

```bash
docker compose --profile itop up -d
docker compose logs -f itop          # attendre « iTop opérationnel », puis Ctrl+C
docker compose logs itop | grep -E "rest-user"   # « Compte « noc_collector » créé » ou profils ajoutés
```

**Étape 3 — Déclarer l'organisation, la localité et les CI** (idempotent) :

```bash
docker compose --profile provision run --rm -e PROVISION_TOOLS=zabbix,itop provision
```

**Étape 4 — Brancher le NOC** dans `.env`. Le collecteur utilise le compte de
**service**, pas `admin` :

```ini
ITOP_API_URL=http://itop
ITOP_API_USER=noc_collector
ITOP_API_PASSWORD=<exactement la valeur de ITOP_LAB_REST_PASSWORD>
```

`ITOP_API_URL` peut aussi porter le chemin complet
(`http://itop/webservices/rest.php?version=1.0`) : le connecteur ne garde que
la racine et fixe lui-même la version du protocole.

**Étape 5 — Tester le compte** depuis la VM :

```bash
curl -s "http://localhost:8082/webservices/rest.php?version=1.3" \
  --data-urlencode "auth_user=noc_collector" \
  --data-urlencode "auth_pwd=<valeur de ITOP_LAB_REST_PASSWORD>" \
  --data-urlencode 'json_data={"operation":"list_operations"}'
```

Attendu : `"code":0`.

Test avec **exactement** ce que reçoit le collecteur (détecte un `$` mal
protégé dans `.env`) :

```bash
docker compose exec collector python -c "
import os, httpx
u, p = os.environ.get('ITOP_API_USER',''), os.environ.get('ITOP_API_PASSWORD','')
print('utilisateur :', repr(u), '| longueur du mot de passe :', len(p))
r = httpx.post('http://itop/webservices/rest.php', params={'version':'1.3'},
               data={'auth_user':u, 'auth_pwd':p, 'json_data':'{\"operation\":\"list_operations\"}'})
print(r.text[:200])
"
```

**Étape 6 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe itop
docker compose up -d collector backend
```

| Message | Cause | Solution |
|---|---|---|
| `code 1 : Error: Invalid login` | Identifiant ou mot de passe faux **tel que reçu par iTop** : `ITOP_API_USER` vide, autre compte qu'`admin`, `$` dans le mot de passe, ou compte créé avec un ancien mot de passe | Test de l'étape 5, puis voir « Réinitialiser » ci-dessous |
| `This user is not authorized to use the web services` | Le compte n'a pas le profil « REST Services User » | Redémarrer le conteneur `itop` : les profils manquants sont ajoutés à chaque démarrage |
| `not enough permissions` (HTTP 200) | Le compte n'a que « REST Services User », sans profil de lecture | Idem ; détail dans [tools/README.md](../tools/README.md) |
| `ITOP_REST_PASSWORD vide — compte de service non créé` | `ITOP_LAB_REST_PASSWORD` vide au démarrage | Le renseigner, puis `docker compose --profile itop up -d itop` |

**Réinitialiser le mot de passe du compte de service.** Le conteneur ne
réécrit jamais le mot de passe d'un compte existant. Si
`ITOP_LAB_REST_PASSWORD` a changé après la création :

- par l'interface (tunnel SSH, chapitre [15 § 7](15-lancement-sur-vm.md)) :
  se connecter en `admin`, *Administration → Comptes utilisateurs →
  noc_collector → Modifier*, saisir le nouveau mot de passe ;
- ou en ligne de commande, qui reprend la valeur actuelle de `.env` :

```bash
docker compose --profile itop up -d itop
docker compose exec -T itop runuser -u www-data -- php <<'EOF'
<?php
require_once '/var/www/html/approot.inc.php';
require_once APPROOT.'/application/application.inc.php';
require_once APPROOT.'/application/startup.inc.php';
$login = getenv('ITOP_REST_USER');
$user = MetaModel::GetObjectByColumn('User', 'login', $login, false);
if ($user === null) { echo "Compte « $login » absent\n"; exit(1); }
$user->Set('password', getenv('ITOP_REST_PASSWORD'));
$user->Set('status', 'enabled');
$user->DBUpdate();
echo "Mot de passe de « $login » réinitialisé\n";
EOF
```

### 3.B Production

**Étape 1 — Demander à l'agence un compte de service dédié**, avec :

- le profil **REST Services User** (accès à l'API) ;
- des profils de **lecture** sur : CI (`NetworkDevice`, `Server`,
  `VirtualMachine`, et les classes de `ITOP_CI_CLASSES`), `Organization`,
  `Location`, `Incident`, `UserRequest`, `SLT`, et **`Person`** pour les
  contacts d'intervention. iTop 3.2 ne livre aucun profil en lecture seule ;
  la combinaison retenue au laboratoire est décrite dans
  [tools/README.md](../tools/README.md).

Jamais le compte d'administration.

**Étape 2 — Confirmer avec l'agence** : les classes de tickets
(`ITOP_TICKET_CLASSES`), le fuseau d'enregistrement des dates
(`ITOP_TIMEZONE`, paramètre `timezone` de `config-itop.php`) et, s'il existe,
le champ portant l'identifiant d'événement Zabbix (`ITOP_ZBX_EVENT_FIELD`).

**Étape 3 — `.env`** :

```ini
ITOP_API_URL=https://<itop-agence>
ITOP_API_USER=<compte de service>
ITOP_API_PASSWORD='<mot de passe>'
ITOP_VERIFY_SSL=true
ITOP_TICKET_CLASSES=Incident,UserRequest
ITOP_TIMEZONE=<fuseau confirmé>
```

**Étape 4 — Tester le compte** (étape 5 du laboratoire, avec l'URL de
l'agence), puis :

```bash
docker compose run --rm collector python -m collector.probe itop
docker compose up -d collector backend
```

Si iTop répond « tlsv1 unrecognized name » : l'URL n'est pas celle attendue
par le serveur (site renommé, accès réservé à un réseau ou un VPN). Ni le
certificat ni le mot de passe ne sont en cause.

---

## 4. Centreon

### 4.A Laboratoire

> ⚠️ L'image de laboratoire **ne se construit plus depuis octobre 2026** :
> Centreon a retiré de ses dépôts publics les versions 22.10 à 24.04. Deux
> voies : obtenir de l'agence les paquets de son serveur 22.10, ou bâtir
> l'image sur la 24.10, dont l'API lue par le NOC est la même
> ([tools/README.md](../tools/README.md)).

Tant que l'image n'est pas disponible :

- laisser `CENTREON_API_URL` vide : le connecteur est « non configuré » ;
- retirer `centreon` du provisionnement (`PROVISION_TOOLS=zabbix,itop`) ;
- pour voir des données Centreon, utiliser l'export du journal (ci-dessous).

Une fois l'image disponible :

```bash
docker compose --profile centreon up -d
docker compose logs -f centreon                        # attendre la fin de l'installation
docker compose exec centreon /usr/local/bin/provision-lab
```

puis dans `.env` : `CENTREON_API_URL=http://centreon/centreon` et tester :

```bash
docker compose run --rm collector python -m collector.probe centreon
docker compose up -d collector backend
```

**Export du journal Centreon** (`database/alertes.sql`, fourni par
l'agence, visualisation locale uniquement) :

```bash
ls -lh database/alertes.sql
```

Dans `.env` :

```ini
COMPOSE_FILE=docker-compose.yml;docker-compose.dumps.yml
COMPOSE_PATH_SEPARATOR=;
CENTREON_API_URL=file:///srv/dumps/alertes.sql
```

```bash
docker compose run --rm collector python -m collector.probe centreon
docker compose up -d collector backend
```

Attendu : 12 hôtes, état figé à la fin de l'export. Si `alertes.sql` n'est
pas copié sur la machine, **supprimer ces trois lignes** de `.env`.

### 4.B Production

**Étape 1 — Demander à l'agence** un compte Centreon avec accès à l'API
REST v2, en lecture sur les hôtes et services à superviser.

**Étape 2 — `.env`** (retirer les lignes `COMPOSE_FILE` et `file:///`) :

```ini
CENTREON_API_URL=https://<centreon-agence>/centreon
CENTREON_API_USER=<compte>
CENTREON_API_PASSWORD='<mot de passe>'
CENTREON_VERIFY_SSL=true
```

Les mots de passe Centreon contiennent souvent `$` (sa politique impose un
caractère parmi `@$!%*?&`) : **toujours les mettre entre apostrophes**.

**Étape 3 — Tester l'API** depuis la VM :

```bash
curl -s -X POST https://<centreon-agence>/centreon/api/latest/login \
  -H 'Content-Type: application/json' \
  -d '{"security":{"credentials":{"login":"<compte>","password":"<mot de passe>"}}}'
```

Attendu : une réponse contenant `"token"`.

**Étape 4 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe centreon
docker compose up -d collector backend
```

---

## 5. Nagios

### 5.A Laboratoire

**Étape 1 — Démarrer** :

```bash
docker compose --profile nagios up -d nagios
docker compose --profile nagios ps nagios          # « healthy »
```

L'inventaire du laboratoire est le fichier `tools/nagios/noc-lab.cfg`.

**Étape 2 — `.env`** : le compte `nagiosadmin` est créé au démarrage avec
ces mêmes valeurs.

```ini
NAGIOS_API_URL=http://nagios/nagios
NAGIOS_API_USER=nagiosadmin
NAGIOS_API_PASSWORD='<mot de passe>'
NAGIOS_MODE=statusjson
```

**Étape 3 — Tester le CGI JSON** depuis la VM :

```bash
curl -s -u 'nagiosadmin:<mot de passe>' \
  "http://localhost:8085/nagios/cgi-bin/statusjson.cgi?query=hostcount" | head -20
```

Attendu : un JSON avec `"result": { … "type_text": "Success" … }`.

**Étape 4 — Tester, puis activer** :

```bash
docker compose run --rm collector python -m collector.probe nagios
docker compose up -d collector backend
```

Si le mot de passe a changé dans `.env` après le premier démarrage :

```bash
docker compose --profile nagios up -d nagios
docker compose exec nagios sh -c 'htpasswd -b -s /opt/nagios/etc/htpasswd.users "$NAGIOSADMIN_USER" "$NAGIOSADMIN_PASS"'
```

### 5.B Production

**Étape 1 — Confirmer avec l'agence** le mode d'accès, qui fixe
`NAGIOS_MODE` :

| Installation de l'agence | `NAGIOS_MODE` | Remarque |
|---|---|---|
| Nagios Core 4.x, CGI standard | `statusjson` | Validé au laboratoire |
| Module Livestatus | `livestatus` | Port `NAGIOS_LIVESTATUS_PORT` (6557) |
| Nagios XI | `xi` | **Pas encore implémenté** : erreur explicite |

**Étape 2 — Demander un compte** autorisé à voir tous les hôtes
(`authorized_for_all_hosts` et `authorized_for_all_services` dans
`cgi.cfg`), sans droit de commande.

**Étape 3 — `.env`, test, activation** :

```ini
NAGIOS_API_URL=https://<nagios-agence>/nagios
NAGIOS_API_USER=<compte>
NAGIOS_API_PASSWORD='<mot de passe>'
NAGIOS_MODE=statusjson
NAGIOS_VERIFY_SSL=true
```

```bash
docker compose run --rm collector python -m collector.probe nagios
docker compose up -d collector backend
```

Un alias d'hôte accentué fait planter `objectjson.cgi` côté Nagios : le
connecteur publie alors l'état sans adresses ni groupes, et le signale.

---

## 6. Nokia NSP

### 6.A Laboratoire : simulateur

Nokia ne distribue pas NSP : le simulateur (`tools/nsp-sim`) montre comment
le NOC affiche des données NSP, **sans prouver** que le connecteur fonctionne
avec le NSP de l'agence.

```bash
docker compose --profile nsp up -d --build nsp-sim
curl -s http://localhost:8086/_sim/state | head -20
```

`.env` (déjà dans `.env.example`) :

```ini
NSP_API_URL=http://nsp-sim:8080
NSP_API_USER=admin
NSP_API_PASSWORD=NspLab!2026
NSP_FM_MODE=yang
```

```bash
docker compose run --rm collector python -m collector.probe nsp
docker compose up -d collector backend
```

Attendu : 8 équipements préfixés `LAB-` ; `LAB-GAOUA-WAVENCE-01` tombe
15 minutes au début de chaque heure. Lever ou effacer une alarme à la main :

```bash
curl -X POST http://localhost:8086/_sim/alarms -H 'Content-Type: application/json' \
     -d '{"ne_id":"LAB-NSP-7","severity":"critical","text":"Coupure fibre"}'
curl -X DELETE http://localhost:8086/_sim/alarms/<id>
```

### 6.B Production

**Étape 1 — Demander à l'agence** l'URL de la passerelle REST de NSP, un
compte en lecture, et le mode de gestion des alarmes :

| Mode | `NSP_FM_MODE` | Ce qu'il donne |
|---|---|---|
| RESTCONF `nsp-fault` (recommandé par Nokia) | `yang` | Inventaire et alarmes |
| NBI historique | `classic` | Alarmes seules, **sans inventaire** (signalé dans l'état de l'intégration) |

**Étape 2 — `.env`, test, activation** :

```ini
NSP_API_URL=https://<nsp-agence>
NSP_API_USER=<compte>
NSP_API_PASSWORD='<mot de passe>'
NSP_FM_MODE=yang
NSP_VERIFY_SSL=true
```

```bash
docker compose run --rm -v "$PWD:/out" collector \
  python -m collector.probe nsp --json /out/recette-nsp.json
docker compose up -d collector backend
```

Le connecteur n'a jamais été confronté au NSP de l'agence : garder le rapport
JSON de la recette, il dit ce qui est lu et ce qui manque.

---

## 7. Courriel (alertes)

### 7.A Laboratoire : Mailpit

Faux serveur SMTP : il accepte tout et ne remet rien à personne.

```bash
docker compose --profile mail up -d mailpit
```

`.env` :

```ini
NOTIFICATIONS_ENABLED=true
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_USE_TLS=false
```

```bash
docker compose up -d collector backend
```

Les courriels se lisent sur http://localhost:8025 (tunnel SSH depuis un
poste, chapitre [15 § 7](15-lancement-sur-vm.md)). Le détail du test est au
README, § 5.

### 7.B Production

Renseigner le serveur SMTP de l'agence (`SMTP_HOST`, `SMTP_PORT`,
`SMTP_USE_TLS=true`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`) et les destinataires. Faire d'abord un
essai avec une seule adresse de l'équipe avant d'ouvrir les abonnements.
Voir le chapitre [6](06-alertes-et-notifications.md).

---

## 8. Recette finale, tous outils branchés

```bash
docker compose ps                                                    # tout « healthy »
docker compose run --rm -v "$PWD:/out" collector \
  python -m collector.probe --json /out/recette.json                 # rapport global
docker compose logs --tail 100 collector | grep -iE "error|warning|injoignable"
curl -sk https://localhost:8443/api/health
```

Dans le NOC, écran *Collecte ETL* : chaque outil branché est « sain », la
part d'alertes rattachées à un équipement est proche de 100 %.

Avant la production, en plus :

- `.env` sans bloc de laboratoire, sans `COMPOSE_PROFILES`, sans
  `COMPOSE_FILE` (§ 0.3) ;
- `REFRESH_COOKIE_SECURE=true`, `CORS_ORIGINS` limité à l'adresse réelle du
  NOC, `NOC_FRONT_PROXY_IPS` renseigné si un proxy est placé devant ;
- certificat de l'autorité de l'agence à la place du certificat auto-signé
  (`nginx/certs/`) ;
- sauvegarde testée : `docker compose exec backup sh /usr/local/bin/noc-backup.sh verify`.
