# Vestry web app image: nginx serving the static build. deploy/deploy.sh builds
# the site from a clean `git archive` of HEAD first (on-chain blueprint →
# off-chain library → frontend), then builds this image from that tree.
FROM nginx:alpine-slim
COPY deploy/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY frontend/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
