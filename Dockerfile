# Build the server and the web app, then run them from a small image.
#
#   docker build -t samplestead .
#   docker run -d --name samplestead -p 127.0.0.1:4173:4173 -v samplestead-data:/data samplestead
#
# Anything after the image name is a samplestead command, so the same image backs up, restores and verifies:
#   docker exec samplestead samplestead backup --full --out /backups/
#   docker run --rm -v samplestead-data:/data -v "$PWD/backups:/backups" samplestead restore /backups/FILE.tar
# NODE_IMAGE lets a site build from its own registry mirror.
ARG NODE_IMAGE=node:22-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM ${NODE_IMAGE}
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="samplestead" \
      org.opencontainers.image.description="A small lab notebook and sample tracker (ELN-LIMS) with a data assistant" \
      org.opencontainers.image.source="https://github.com/labalmanac/samplestead" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
ENV NODE_ENV=production SAMPLESTEAD_DATA=/data HOST=0.0.0.0 PORT=4173 NODE_NO_WARNINGS=1
WORKDIR /app
COPY --from=build /app/package.json /app/LICENSE ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY docker/samplestead.sh /usr/local/bin/samplestead
RUN chmod 755 /usr/local/bin/samplestead && mkdir /data /backups && chown node:node /data /backups
VOLUME /data
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
STOPSIGNAL SIGTERM
ENTRYPOINT ["samplestead"]
CMD ["serve"]
