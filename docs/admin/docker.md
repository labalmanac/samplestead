# Docker

## One command

From a copy of the repository:

```bash
docker compose up -d
```

Then open <http://localhost:4173> and create the first account. That is all.

What the [compose file](../../docker-compose.yml) sets up:

- The lab's data in a Docker volume called `samplestead-data` (the database, the attached files, the anchor proofs).
- One full backup a day in `./backups` next to the compose file, checked after it is written, the newest 7 kept. See [backup and restore](backup-and-restore.md).
- The server reachable from this computer only (`127.0.0.1:4173`).
- A health check, and a restart after a reboot or a crash.

Without the repository, the same with the published image:

```bash
docker run -d --name samplestead --restart unless-stopped \
  -p 127.0.0.1:4173:4173 \
  -v samplestead-data:/data -v "$PWD/backups:/backups" \
  -e SAMPLESTEAD_FULL_BACKUP_DIR=/backups \
  ghcr.io/labalmanac/samplestead:latest
```

The image is published for `amd64` and `arm64` with each release, as `:latest` and as the version number (`:0.8.0`). Pin the version number for a lab you rely on, and upgrade on purpose. If no image is published for the version you want, `docker compose up -d --build` builds it from the repository.

## Commands in the container

Anything after the image name is a samplestead command, and `samplestead` is on the path inside the container:

```bash
docker compose exec samplestead samplestead verify                          # audit trail, signatures, attached files, anchors
docker compose exec samplestead samplestead backup --full --out /backups/   # a full backup now
docker compose exec samplestead samplestead reset-password --user ada --password 'a new one'
docker compose run --rm samplestead backup --verify /backups/FILE.tar       # check a backup, no lab needed
docker compose run --rm samplestead export --format crate --out /backups/export.crate.zip
```

## Settings

Everything is set with environment variables in the compose file, or in the app under Settings.

| Variable | What it does |
|---|---|
| `SAMPLESTEAD_FULL_BACKUP_DIR` | A folder for one full, checked backup a day. Unset: no full backups are scheduled. |
| `SAMPLESTEAD_FULL_BACKUP_KEEP` | How many of them to keep. Default 7. |
| `SAMPLESTEAD_BACKUP=off` | Switches off both the daily database copy and the daily full backup. |
| `SAMPLESTEAD_PUBLIC_URL` | The address people type, for example `https://lab.example.org`. Needed for single sign-on behind a proxy. |
| `SAMPLESTEAD_HTTPS_ONLY=1` | Marks the session cookie Secure. Set it when the server is only reached over HTTPS. |
| `SAMPLESTEAD_LLM_PROVIDER`, `SAMPLESTEAD_LLM_API_KEY`, `SAMPLESTEAD_LLM_MODEL`, `SAMPLESTEAD_LLM_BASE_URL` | A model for the assistant. See the README. |
| `SAMPLESTEAD_OIDC_ISSUER`, `SAMPLESTEAD_OIDC_CLIENT_ID`, `SAMPLESTEAD_OIDC_CLIENT_SECRET`, … | [Single sign-on](single-sign-on.md). |
| `PORT`, `HOST`, `SAMPLESTEAD_DATA` | Port (4173), listen address (`0.0.0.0` in the image) and data folder (`/data`). |

## Sharing it on a network

The server speaks plain HTTP. To let other computers reach it, put a proxy that speaks HTTPS in front, and do not publish port 4173 itself beyond the host. With [Caddy](https://caddyserver.com), which fetches a certificate by itself, add this to the compose file:

```yaml
  caddy:
    image: caddy:2
    ports: ["80:80", "443:443"]
    command: caddy reverse-proxy --from lab.example.org --to samplestead:4173
    volumes: [caddy-data:/data]
    restart: unless-stopped
```

add `caddy-data:` under `volumes:`, and set on the samplestead service:

```yaml
      SAMPLESTEAD_PUBLIC_URL: https://lab.example.org
      SAMPLESTEAD_HTTPS_ONLY: "1"
```

The assistant's answers arrive as a stream. A proxy that buffers responses makes them appear all at once: switch buffering off for `/api/ask` (nginx: `proxy_buffering off`). Caddy needs nothing.

## Upgrading

1. Read the [changelog](../../CHANGELOG.md) for the version you are moving to.
2. Take a full backup: `docker compose exec samplestead samplestead backup --full --out /backups/`.
3. `docker compose pull && docker compose up -d` (or `git pull && docker compose up -d --build`).
4. `docker compose exec samplestead samplestead verify`.

The database is brought to the new version's schema at the first start. To go back, restore the backup from step 2 with the old image.

## How the container runs

- The process runs as the unprivileged `node` user (uid 1000). The container starts as root for one step: it makes sure `/data` and `/backups` belong to that user, because a folder mounted from the host is created by Docker as root. Then it drops to `node`. The same happens for `docker compose exec samplestead samplestead …`, so files are never written as root.
- To run without that step, start it with `--user 1000:1000` (compose: `user: "1000:1000"`) and give it folders that user can write to.
- `/data` is declared as a volume. A container started without `-v …:/data` keeps its lab in an anonymous volume that is easy to lose: always name it.
- The health check asks `GET /api/health`, which answers when the server is up and can read its database.

## What has been tried

The image was built and run on Linux amd64: first start, the demo lab, a full backup into a folder mounted from the host, a restore into the running lab's volume with `--force`, the daily full backup, and the health check. The same steps run in CI for amd64 and arm64 on every pull request ([workflow](../../.github/workflows/docker.yml)). The Caddy example above was written from Caddy's documentation and has not been run by the authors.
