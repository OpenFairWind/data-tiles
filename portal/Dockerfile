# DataTiles Portal image. Build from the repository root:
#   docker build -f portal/Dockerfile -t datatiles-portal .
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORTAL_STATE_DIR=/data/state \
    PORTAL_CONFIG_DIR=/config \
    PORTAL_UPSTREAM_URL=http://datatiles-server:8080 \
    PORTAL_THREADS=32

WORKDIR /app
COPY portal/pyproject.toml /app/
COPY portal/datatiles_portal /app/datatiles_portal
# The browser-side DNT1 decoder is shared with the map plugins.
COPY plugins/common/datatiles-client.js /app/datatiles_portal/static/datatiles-client.js
RUN python -m pip install ".[prod]" \
    && groupadd --system --gid 10002 datatiles \
    && useradd --system --uid 10002 --gid datatiles --home-dir /app datatiles \
    && mkdir -p /data/state /config \
    && chown -R datatiles:datatiles /data /config

USER datatiles
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=3).read()"]
# One worker process keeps rate-limit windows and the key cache exact; threads serve concurrency.
CMD ["sh", "-c", "exec gunicorn --bind 0.0.0.0:8080 --workers 1 --threads ${PORTAL_THREADS} --timeout 150 --access-logfile - --error-logfile - 'datatiles_portal:create_app()'"]
