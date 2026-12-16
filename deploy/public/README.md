# Self-host Nodicarta Core

[简体中文](README.zh-CN.md)

This guide covers Core 3.2.2. To update an existing installation, go to [Backup, upgrade and restore](#backup-upgrade-and-restore).

## First installation

On an always-on Linux x86-64 host with Docker Engine, the Docker Compose plugin and curl installed, run the following command to install Core 3.2.2. Minimal distributions also need iproute2 and util-linux. The installer requests sudo access when you run it as a regular user.

```sh
(installer=$(mktemp) && trap 'rm -f "$installer"' EXIT && curl -fsSL https://raw.githubusercontent.com/Yafeiml/nodikarta/v3.2.2/deploy/public/install.sh -o "$installer" && sh "$installer")
```

The installer starts Core and PostgreSQL 18 under `/home/docker/nodicarta`. It creates the database, generates separate passwords for the application and database administrator, and writes Core's connection string to the private `.env` file. Only Core publishes a host port. If you want to supply your own PostgreSQL, follow [Use an existing database](#use-an-existing-database) before running the installer.

1. Open the **web address** printed in the terminal. The installer uses port 8080 by default. If it finds one trusted LAN address, you can open that address from a device on the same network. If it prints `127.0.0.1`, open the page on the installation host.
2. Enter the **one-time setup code** printed alongside the address and choose your administrator name and password. The code lasts 30 minutes. Once the administrator exists, subsequent runs show the address for sign-in.
3. Choose **Projects → Create project**, then **Connectors → Add connector**. Issue each agent a separate API key. Select its projects and choose internal read/write, internal read-only, published only or support with feedback for each. Use **Preview access** to check the result. [Connect directly over remote MCP](../../docs/operations/CORE_REMOTE_MCP.md) or install the [optional launcher](../../launcher/README.md) to select a project by folder.
4. Invite colleagues under **Team** so each person has their own account and keys. Give public bots separate keys restricted to published content or support. Everyone holding a key can access all projects selected for it. See the [team and access guide](../../docs/operations/WORKSPACE_3.md).

Project records and attachments live in `data/postgres/`, and `data/keys/` holds the data protection keys for web authentication and saved embedding API keys. Run the maintenance commands below from `/home/docker/nodicarta`. If the setup code expires before you create the administrator, run `sudo docker compose restart core` and read the new code with `sudo docker compose logs --tail=50 core`.

If port 8080 is busy on first installation, replace the final `sh "$installer"` in the command with `NODICARTA_PORT=18080 sh "$installer"`. If an installed instance shows `127.0.0.1` and you need access from another computer, set `NODICARTA_BIND_ADDRESS` in the deployment's `.env` to the server's LAN IPv4 address, then run `sudo docker compose up -d --no-build core` in the deployment directory.

## Update checks

Core checks GitHub for a newer stable release every six hours by default. The request includes the Core version and carries no user data, project data or credentials. Only administrators see the **new** link in the sidebar. Core leaves installation to the administrator.

For an isolated network, set `ProjectHub__UpdateCheck__Enabled: "false"` under `services.core.environment` in `compose.yaml` before starting Core. To change the interval, set `ProjectHub__UpdateCheck__IntervalMinutes` to a value from 1 to 1440. An optional `ProjectHub__UpdateCheck__FeedUrl` accepts an HTTPS endpoint or a loopback HTTP address. Apply changes to an existing installation with `sudo docker compose up -d --no-build core`.

## Connector address

**Connectors → Workspace binding** uses the URL you opened in your browser by default. To give everyone the same login address, set `NODICARTA_PUBLIC_URL=https://core.example.org:8443` in the deployment's `.env`. Use the actual root URL reachable from agent computers and omit `/mcp`. Run `sudo docker compose up -d --no-build core` and reopen the page. This setting does not configure DNS or enable HTTPS.

For Core on a NAS, run `nodicarta login` from the project folder on the other computer and enter the NAS address. Public servers require HTTPS. [HTTP on a trusted LAN](../../launcher/README.md#self-hosted-addresses) requires confirmation of the plaintext risk in the terminal.

## Use an existing database

For a new Core backed by a PostgreSQL server you already operate, copy the contents of [`deploy/public/` from v3.2.2](./) into a fresh permanent deployment directory. Run the commands below from that copy.

1. In PostgreSQL, create a dedicated login and database owned by that login. The following example runs in an administrator's interactive `psql` shell. `\password` prompts without putting the secret in SQL history.

   ```sql
   CREATE ROLE nodicarta LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
   \password nodicarta
   CREATE DATABASE nodicarta OWNER nodicarta;
   ```

2. Run `sudo sh init.sh --external`. Edit the private `.env` and put your Npgsql connection string in `NODICARTA_DATABASE`. Use a database address reachable **from the Core container**. For example, for a PostgreSQL container on a shared Docker network set `Host=db-service;Database=nodicarta;Username=nodicarta;Password=YOUR_DB_PASSWORD`. For a remote PostgreSQL service configure its required TLS options and certificate trust. The application creates and migrates its schema on startup.
3. If PostgreSQL runs on an existing Docker network, set `COMPOSE_FILE=compose.yaml:compose.external-network.yaml` and add `NODICARTA_DB_NETWORK` with the network's actual name. For a separately reachable database server leave `COMPOSE_FILE=compose.yaml`.
4. Run `sudo docker compose pull`, then `sudo docker compose up -d --no-build`. Open `http://127.0.0.1:8080/` on the installation host with the default settings from `init.sh`. Get the setup code with `sudo docker compose logs --tail=50 core` and create the administrator account.

## Backup, upgrade and restore

For the bundled database, these commands create a restricted backup destination outside the deployment directory and run the backup.

```sh
sudo install -d -m 0700 /home/docker/nodicarta-backups
sudo sh backup.sh /home/docker/nodicarta-backups
```

The script stops a running Core while taking a PostgreSQL custom-format dump and archiving its private configuration, keys and bundled Compose files, then starts Core again. It creates a new timestamped backup directory with checksums and leaves earlier backups intact. Protect backup contents like passwords and keep an off-host copy. With external PostgreSQL, stop Core, capture an independent `pg_dump -Fc` of its dedicated database plus the matching `.env`, Compose files and `data/keys/`, then start Core. Include any custom overrides or TLS certificate files in your backup.

Test a bundled backup in **a separate new deployment directory** using a unique Compose project and an unused loopback port. Copy the public deployment files there. Replace the two paths below with the new deployment directory and the backup directory printed by the script. Run these commands as root.

```sh
cd /path/to/new-deployment
backup=/path/to/backup
(cd "$backup" && sha256sum -c SHA256SUMS)
tar -xf "$backup/runtime.tar"
install -d -m 0700 data
install -d -m 0755 data/postgres
sed -i -e 's/^NODICARTA_PORT=.*/NODICARTA_PORT=18080/' \
       -e 's/^NODICARTA_BIND_ADDRESS=.*/NODICARTA_BIND_ADDRESS=127.0.0.1/' \
       -e 's/^NODICARTA_LOCAL_HTTP=.*/NODICARTA_LOCAL_HTTP=true/' \
       -e 's/^NODICARTA_PUBLIC_URL=.*/NODICARTA_PUBLIC_URL=/' .env
docker compose -p nodicarta-restore up -d --wait db
docker compose -p nodicarta-restore exec -T db pg_restore --exit-on-error --no-owner --role=nodicarta -U postgres -d nodicarta < "$backup/database.dump"
docker compose -p nodicarta-restore up -d --no-build
```

On the restore host, open `http://127.0.0.1:18080/`. Sign in and verify a project, its revision history and an original attachment. Check the permissions for any connectors that existed at backup time.

**Upgrade to 3.2.2**

Core 3.2.2 keeps schema 21. Databases already on schema 21 need no schema changes.

Complete the backup and restore drill and record the current image digest. Existing API keys retain their original permissions and revocations. Read-only keys from 2.x still have internal access. Pause any public bots that use internal keys before upgrading and give each one a restricted key before reconnecting it.

The first startup migrates older databases to schema 21, adding embedding settings and a separate table for public vectors. Core preserves existing alternative questions and initializes `similarQuestions` to an empty list where the field was absent. Pause writes during the maintenance window and keep the previous image and a final consistent backup. Running the installer again keeps your existing image. In the deployment's `.env`, set `NODICARTA_CORE_IMAGE` to `ghcr.io/yafeiml/nodikarta-core:3.2.2`, then run these commands.

```sh
sudo docker compose pull core
sudo docker compose up -d --no-build core
sudo docker compose ps
```

1. Sign in and check projects, revision history, original files and source attribution. Review each key under **Connectors**. Remove any internal grants from public bots and verify in fresh sessions that the bots only see published material. Support keys can also submit feedback.
2. For local work, [update the launcher and Skill](../../launcher/README.md). Before adding a project to a legacy single-project key, [migrate its authorization](../../launcher/README.md#upgrade-a-legacy-key). Rebind folders only for projects whose permissions changed.
3. Refresh instructions for direct clients and reconnect MCP. Check `list_projects`, look up a known decision and verify the source under **Project → Activity log**.
4. For a new local client, preview the configuration with `ndct setup --client cursor --dry-run --json` and apply it with `ndct setup --client cursor`. For direct access, replace the example URL in the [server.json](../../server.json) configuration with your Core endpoint before entering credentials. The Claude Code, Cursor, Antigravity and Gemini CLI manifests provide the same Skill.
5. In **Connectors → Preview**, try an approved answer with an alternative phrasing or a Chinese query without spaces. If an MCP call fails, check the [structured error hint](../../docs/operations/CORE_REMOTE_MCP.md#read-structured-mcp-errors).

To roll back, stop the new Core and restore the original database, configuration and keys in a separate directory. Start the previous image against that restored database. Never point an older Core at the migrated database. Keep the newer database for reconciliation.

Run this command to reset the administrator password interactively.

```sh
sudo docker compose exec core dotnet ProjectHub.Core.dll reset-password
```
