#!/bin/sh
# The "samplestead" command inside the container, and its entrypoint.
# Started as root (the default for "docker run" and "docker compose exec"), it makes sure the data and
# backup folders belong to the unprivileged "node" user, then drops to that user. A folder mounted from
# the host is created by Docker as root, and without this step the server could not write to it.
# Started as any other user ("--user 1000:1000"), it runs as that user and changes nothing.
set -e
if [ "$(id -u)" = "0" ]; then
  for dir in "${SAMPLESTEAD_DATA:-/data}" /backups; do
    if [ -d "$dir" ] && [ "$(stat -c %u "$dir")" != "$(id -u node)" ]; then chown node:node "$dir"; fi
  done
  exec setpriv --reuid=node --regid=node --init-groups node /app/dist/server/cli.js "$@"
fi
exec node /app/dist/server/cli.js "$@"
