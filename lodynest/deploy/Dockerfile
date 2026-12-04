# Optional thin single-container image for LodyNest (zero external DB / S3 required).
# Native CLI deployment (`lodynest server init && lodynest server start`) works identically without Docker.
FROM node:24-slim

WORKDIR /opt/lodynest

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

ENV LODYNEST_SERVER_DIR=/var/lib/lodynest
VOLUME ["/var/lib/lodynest"]

# Single-origin HTTPS gateway (default 8443) + optional private DERP (3443/tcp, 3478/udp)
EXPOSE 8443/tcp 3443/tcp 3478/udp

ENTRYPOINT ["node", "/opt/lodynest/packages/cli/bin/lodynest.mjs"]
CMD ["server", "start", "--data-dir", "/var/lib/lodynest"]
