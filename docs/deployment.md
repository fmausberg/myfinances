# Deployment auf den Strato-Server

myfinances läuft unter **https://finanzen.mausberg.net** als Docker-Compose-Projekt
`myfinances` auf demselben Server und hinter demselben Traefik wie das
Event-Management. Aufbau analog zu `event-management`:

| Container | Image | Aufgabe |
|---|---|---|
| `db` | `postgres:17-bookworm` | Datenbank, nur im internen Compose-Netz erreichbar, Daten im Volume `myfinances_postgres_data` |
| `migrate` | `ghcr.io/fmausberg/myfinances-migrate:<sha>` | führt einmalig `prisma migrate deploy` aus und beendet sich |
| `app` | `ghcr.io/fmausberg/myfinances-app:<sha>` | Next.js-Server (`standalone`), startet nur nach erfolgreicher Migration |

## Ablauf bei jedem Push auf `master` (oder `main`)

`.github/workflows/deploy.yml`:

1. **build**: GitHub Actions baut App- und Migrationsimage aus dem `Dockerfile`
   und veröffentlicht beide mit dem Commit-SHA als Tag in der GitHub Container
   Registry (GHCR). Der Server baut nichts.
2. **deploy**: Der Workflow kopiert `compose.yaml` und `compose.traefik.yaml`
   per SCP nach `DEPLOY_PATH` (der Server braucht keinen Git-Checkout) und
   führt per SSH aus:
   - neue Images ziehen,
   - **Datenbank-Backup** mit `pg_dump` nach `DEPLOY_PATH/backups/` (die 14
     neuesten bleiben erhalten), sofern die Datenbank bereits läuft,
   - `docker compose up -d`: Migration, danach App-Neustart,
   - warten, bis die App über `/api/health` als *healthy* gilt, sonst Logs
     ausgeben und den Lauf als fehlgeschlagen markieren,
   - ungenutzte myfinances-Images vom Server entfernen.

Der Workflow lässt sich unter **Actions → Deploy production → Run workflow**
auch manuell starten. Er enthält keine Tests.

## Einmalige Einrichtung

### 1. DNS

Einen A-Record (und ggf. AAAA) `finanzen.mausberg.net` auf die IP des
Strato-Servers setzen. Traefik holt das Zertifikat über den Resolver
`myresolver` automatisch, sobald der Name auflöst.

### 2. Verzeichnis und Secrets auf dem Server

Als Deploy-Benutzer (derselbe wie beim Event-Management):

```sh
sudo mkdir -p /opt/docker/myfinances
sudo chown "$USER" /opt/docker/myfinances
cd /opt/docker/myfinances
openssl rand -hex 32   # -> POSTGRES_PASSWORD
openssl rand -hex 32   # -> BETTER_AUTH_SECRET
nano .env.docker
chmod 600 .env.docker
```

Inhalt nach Vorlage [`.env.docker.example`](../.env.docker.example):

```sh
POSTGRES_PASSWORD=<erster Wert>
BETTER_AUTH_SECRET=<zweiter Wert>
BETTER_AUTH_URL="https://finanzen.mausberg.net"
```

`BETTER_AUTH_SECRET` danach nicht mehr ändern (sonst sind alle Sitzungen ungültig).
Eine spätere Änderung von `POSTGRES_PASSWORD` ändert das Passwort einer bereits
initialisierten Datenbank **nicht**.

### 3. GHCR-Anmeldung auf dem Server

Die Images sind privat. Ist der Deploy-Benutzer für das Event-Management bereits
bei `ghcr.io` angemeldet (Personal Access Token *classic* mit `read:packages`),
gilt das auch für myfinances; sonst einmalig:

```sh
read -rsp "GitHub read:packages token: " GHCR_TOKEN; printf '\n'
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username fmausberg --password-stdin
unset GHCR_TOKEN
```

### 4. GitHub-Repository `fmausberg/myfinances`

Unter **Settings → Secrets and variables → Actions**:

| Art | Name | Wert |
|---|---|---|
| Secret | `DEPLOY_SSH_KEY` | privater SSH-Schlüssel des Deploy-Benutzers (kann derselbe wie beim Event-Management sein) |
| Variable | `DEPLOY_HOST` | Hostname/IP des Strato-Servers |
| Variable | `DEPLOY_USER` | Deploy-Benutzer |
| Variable | `DEPLOY_PATH` | `/opt/docker/myfinances` |

Secrets und Variablen sind pro Repository; die Werte aus dem Event-Management
müssen hier erneut eingetragen werden.

### 5. Erster Deploy

Auf `master` pushen oder den Workflow manuell starten. Danach auf dem Server:

```sh
cd /opt/docker/myfinances
docker compose --env-file .env.docker -f compose.yaml -f compose.traefik.yaml -p myfinances ps -a
curl --fail https://finanzen.mausberg.net/api/health
```

### 6. Erster Admin

Registrieren unter `/register`, dann gezielt per SQL (Adresse anpassen):

```sh
docker compose --env-file .env.docker -f compose.yaml -p myfinances exec db psql -U myfinances -d myfinances \
  -c "UPDATE \"User\" SET role = 'ADMIN' WHERE email = 'deine-adresse@example.com';"
```

**Wichtig:** Die Registrierung ist öffentlich. Jeder, der die Adresse kennt,
kann sich ein Konto anlegen (Daten bleiben pro Benutzer getrennt).

## Lokale Daten übernehmen (optional)

Die Datenbank startet leer. Zum Übernehmen der lokalen Entwicklungsdaten **vor**
dem ersten Deploy bzw. bei gestoppter App:

```sh
# lokal
pg_dump -Fc "postgresql://postgres:postgres@localhost:5432/myfinances" > myfinances.dump
scp myfinances.dump user@server:/opt/docker/myfinances/

# Server
cd /opt/docker/myfinances
C="docker compose --env-file .env.docker -f compose.yaml -f compose.traefik.yaml -p myfinances"
$C up -d db
$C stop app
$C exec -T db pg_restore -U myfinances -d myfinances --clean --if-exists --no-owner < myfinances.dump
$C up -d
```

Der Dump enthält `_prisma_migrations`; `migrate` wendet danach nur fehlende
Migrationen an.

## Backups wiederherstellen

```sh
cd /opt/docker/myfinances
C="docker compose --env-file .env.docker -f compose.yaml -f compose.traefik.yaml -p myfinances"
$C stop app
$C exec -T db pg_restore -U myfinances -d myfinances --clean --if-exists --no-owner < backups/<datei>.dump
$C start app
```

Die automatischen Dumps liegen nur auf dem Server. Für echte Datensicherheit
regelmäßig zusätzlich extern sichern. `docker compose down` behält die Daten,
**`down -v` löscht das Datenbank-Volume**.

## Lokaler Docker-Test

```sh
cp .env.docker.example .env.docker   # Werte eintragen, BETTER_AUTH_URL=http://localhost:3001
docker compose --env-file .env.docker up -d --build
curl --fail http://127.0.0.1:3001/api/health
```

## Hinweise

- Keine `prisma migrate dev`-, `db push`- oder Reset-Befehle gegen den Server.
- Keine Secrets als Build-Argumente: Der Docker-Build verwendet nur nicht-geheime
  Platzhalter, die echten Werte kommen zur Laufzeit aus `.env.docker`.
- Traefik überschreibt `X-Forwarded-For` nicht vertrauenswürdiger Clients; darauf
  verlässt sich das Login-Rate-Limit von Better Auth.
- Die Image-Erstellung braucht Netzwerkzugriff für npm und die Google Fonts
  (`next/font`).
