#!/usr/bin/env bash
# Create and configure a local WordPress 7 site with the DataTiles Weather plugin.
#
#   DATATILES_SERVER_URL=https://datatiles.example.org plugins/wordpress/dev/setup.sh
#
# Re-running is safe: existing credentials, the installation, and the demo page are reused.
# Remove everything with:  docker compose -f plugins/wordpress/dev/compose.yaml down -v
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE=.env
random() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c "${1:-24}"; }

if [[ ! -f $ENV_FILE ]]; then
  umask 077
  {
    echo "WP_PORT=8088"
    echo "DB_PASSWORD=$(random)"
    echo "DB_ROOT_PASSWORD=$(random)"
    echo "WP_ADMIN_USER=admin"
    echo "WP_ADMIN_PASSWORD=$(random 20)"
    echo "DATATILES_SERVER_URL=${DATATILES_SERVER_URL:-}"
  } >"$ENV_FILE"
  echo "created $(pwd)/$ENV_FILE with generated local credentials"
fi
# shellcheck disable=SC1090
set -a; source "$ENV_FILE"; set +a
if [[ -n ${DATATILES_SERVER_URL_OVERRIDE:-} ]]; then DATATILES_SERVER_URL=$DATATILES_SERVER_URL_OVERRIDE; fi

compose() { docker compose -f compose.yaml --env-file "$ENV_FILE" "$@"; }
wp() { compose run --rm --no-deps -T cli wp "$@"; }

compose up -d --wait db wordpress
SITE="http://localhost:${WP_PORT}"
for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "$SITE/wp-includes/images/blank.gif" && break
  sleep 2
done

if ! wp core is-installed >/dev/null 2>&1; then
  wp core install --url="$SITE" --title="DataTiles Weather (local)" \
    --admin_user="$WP_ADMIN_USER" --admin_password="$WP_ADMIN_PASSWORD" \
    --admin_email="admin@example.test" --skip-email
fi
wp rewrite structure '/%postname%/' >/dev/null
wp plugin activate datatiles-weather

if [[ -n ${DATATILES_SERVER_URL:-} ]]; then
  wp option update datatiles_weather_settings --format=json \
    "$(printf '{"server_url":"%s","attribution":"Model data: Meteo@UniParthenope","default_domain":"d01"}' "$DATATILES_SERVER_URL")"
else
  echo "DATATILES_SERVER_URL is empty: set it in $(pwd)/$ENV_FILE or under Settings -> DataTiles Weather"
fi

if [[ -z $(wp post list --post_type=page --name=weather --field=ID) ]]; then
  wp post create --post_type=page --post_status=publish --post_title="Weather" --post_name=weather \
    --post_content='<!-- wp:datatiles/weather-map {"layer":"wind","zoom":"5","height":"640"} /-->' >/dev/null
fi
if [[ -z $(wp post list --post_type=page --name=weather-shortcode --field=ID) ]]; then
  wp post create --post_type=page --post_status=publish --post_title="Weather (shortcode)" --post_name=weather-shortcode \
    --post_content='[datatiles_weather layer="pressure" lat="41" lon="14" zoom="6" height="560" particles="false"]' >/dev/null
fi

echo "WordPress: $SITE  (admin: $SITE/wp-admin, user $WP_ADMIN_USER, password in $(pwd)/$ENV_FILE)"
echo "Block demo: $SITE/weather/   Shortcode demo: $SITE/weather-shortcode/"
