<?php
/**
 * Weather-station observations from a meteo@uniparthenope sensor-network
 * portal, served to the browser through a cached, read-only WordPress REST proxy.
 *
 * The portal's public snapshot endpoint (GET /api/public/station/<uuid>/snapshot)
 * sends no CORS headers, so browsers cannot call it from another origin; the
 * proxy also keeps visitors' addresses away from the portal. Only public
 * stations, documented windows and weather quantities are relayed. Values are
 * passed through unchanged; units are renamed to UDUNITS spellings and the
 * original spelling is reported alongside.
 *
 * @package DataTiles\Weather
 */

namespace DataTiles\Weather;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** Windows accepted by the portal's public snapshot endpoint. */
const STATION_WINDOWS = array( 'hour', '3h', '6h', '12h', '24h', '72h', 'week' );

/** Weather quantities relayed (air-quality cards and series are not). */
const STATION_KEYS = array( 'temperature', 'humidity', 'pressure', 'wind_speed', 'wind_direction', 'rain_rate' );

/** Portal unit spellings mapped to the UDUNITS spellings used by the plugin. */
const STATION_UNITS = array(
	'C'    => 'degC',
	'°C'   => 'degC',
	'm/s'  => 'm s-1',
	'deg'  => 'degree',
	'mm/h' => 'mm h-1',
	'hPa'  => 'hPa',
	'%'    => '%',
);

const STATION_REST_NAMESPACE = 'datatiles-weather/v1';
const STATION_MAX            = 50;

/**
 * Station identifiers: the administrator's list, or the stations listed on the
 * portal's home page.
 *
 * @param array<string,mixed> $s Settings.
 * @return array<int,string>
 */
function station_ids( array $s ): array {
	$listed = '' === $s['stations_include'] ? array() : explode( "\n", $s['stations_include'] );
	if ( $listed ) {
		return array_slice( $listed, 0, STATION_MAX );
	}
	$discovered = discover_stations( $s['stations_url'] );
	return array_slice( array_column( $discovered, 'uuid' ), 0, STATION_MAX );
}

/**
 * Stations listed in the portal home page's `pageConfig` JSON (cached for an hour).
 *
 * @param string $base Portal base URL.
 * @return array<int,array{uuid:string,name:string,lat:float,lon:float}>
 */
function discover_stations( string $base ): array {
	$key    = 'dtw_stations_' . md5( $base );
	$cached = get_transient( $key );
	if ( is_array( $cached ) ) {
		return $cached;
	}
	$out      = array();
	$response = station_http_get( $base . '/' );
	if ( 200 === $response['code'] && preg_match( '#<script[^>]*id="pageConfig"[^>]*>(.*?)</script>#s', $response['body'], $m ) ) {
		$config = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true );
		foreach ( ( is_array( $config ) && is_array( $config['stations'] ?? null ) ) ? $config['stations'] : array() as $station ) {
			$uuid = $station['uuid'] ?? '';
			if ( is_string( $uuid ) && preg_match( TOKEN_PATTERN, $uuid ) && is_numeric( $station['latitude'] ?? null ) && is_numeric( $station['longitude'] ?? null ) ) {
				$out[] = array(
					'uuid' => $uuid,
					'name' => clean_text( $station['name'] ?? $uuid ),
					'lat'  => (float) $station['latitude'],
					'lon'  => (float) $station['longitude'],
				);
			}
		}
	}
	set_transient( $key, $out, $out ? HOUR_IN_SECONDS : 5 * MINUTE_IN_SECONDS );
	return $out;
}

/**
 * GET a portal URL; never throws.
 *
 * @param string $url Absolute URL below the configured portal.
 * @return array{code:int,body:string}
 */
function station_http_get( string $url, int $timeout = 8 ): array {
	$response = wp_safe_remote_get(
		$url,
		array(
			'timeout'     => $timeout,
			'redirection' => 2,
			'user-agent'  => 'DataTiles-Weather-WordPress/' . VERSION,
			'headers'     => array( 'Accept' => 'application/json, text/html;q=0.8' ),
		)
	);
	if ( is_wp_error( $response ) ) {
		return array(
			'code' => 0,
			'body' => '',
		);
	}
	return array(
		'code' => (int) wp_remote_retrieve_response_code( $response ),
		'body' => (string) wp_remote_retrieve_body( $response ),
	);
}

/**
 * Upstream timeout: the portal computes long windows on demand.
 *
 * @param string $window Snapshot window.
 */
function station_timeout( string $window ): int {
	return in_array( $window, array( '72h', 'week' ), true ) ? 25 : 8;
}

/**
 * Cache lifetime of a snapshot window, in seconds.
 *
 * @param string $window Snapshot window.
 */
function station_ttl( string $window ): int {
	return match ( $window ) {
		'hour'          => MINUTE_IN_SECONDS,
		'3h', '6h'      => 3 * MINUTE_IN_SECONDS,
		'12h', '24h'    => 5 * MINUTE_IN_SECONDS,
		default         => 15 * MINUTE_IN_SECONDS,
	};
}

/**
 * One station's normalised snapshot (cached), or null when unavailable.
 *
 * @param string $base   Portal base URL.
 * @param string $uuid   Station identifier.
 * @param string $window Snapshot window.
 * @return array<string,mixed>|null
 */
function station_snapshot( string $base, string $uuid, string $window ): ?array {
	$key    = 'dtw_snap_' . md5( $base . '|' . $uuid . '|' . $window );
	$cached = get_transient( $key );
	if ( is_array( $cached ) ) {
		return $cached['station'];
	}
	$url      = $base . '/api/public/station/' . rawurlencode( $uuid ) . '/snapshot?window=' . rawurlencode( $window );
	$response = station_http_get( $url, station_timeout( $window ) );
	$station  = 200 === $response['code'] ? normalise_snapshot( json_decode( $response['body'], true ), $uuid ) : null;
	set_transient( $key, array( 'station' => $station ), $station ? station_ttl( $window ) : MINUTE_IN_SECONDS );
	return $station;
}

/**
 * Fetch the snapshots missing from the cache in parallel and cache them, so
 * that a cold request costs one round trip rather than one per station.
 *
 * @param string             $base   Portal base URL.
 * @param array<int,string>  $ids    Station identifiers.
 * @param string             $window Snapshot window.
 */
function prefetch_snapshots( string $base, array $ids, string $window ): void {
	if ( ! class_exists( '\WpOrg\Requests\Requests' ) || ! wp_http_validate_url( $base ) ) {
		return;
	}
	$requests = array();
	foreach ( $ids as $uuid ) {
		if ( false === get_transient( 'dtw_snap_' . md5( $base . '|' . $uuid . '|' . $window ) ) ) {
			$requests[ $uuid ] = array(
				'url'     => $base . '/api/public/station/' . rawurlencode( $uuid ) . '/snapshot?window=' . rawurlencode( $window ),
				'headers' => array( 'Accept' => 'application/json' ),
			);
		}
	}
	if ( ! $requests ) {
		return;
	}
	$responses = \WpOrg\Requests\Requests::request_multiple(
		$requests,
		array(
			'timeout'   => station_timeout( $window ),
			'useragent' => 'DataTiles-Weather-WordPress/' . VERSION,
			'redirects' => 2,
		)
	);
	foreach ( $responses as $uuid => $response ) {
		$ok      = $response instanceof \WpOrg\Requests\Response && 200 === (int) $response->status_code;
		$station = $ok ? normalise_snapshot( json_decode( $response->body, true ), (string) $uuid ) : null;
		set_transient( 'dtw_snap_' . md5( $base . '|' . $uuid . '|' . $window ), array( 'station' => $station ), $station ? station_ttl( $window ) : MINUTE_IN_SECONDS );
	}
}

/**
 * Reduce a portal snapshot to the weather quantities, with typed values.
 *
 * @param mixed  $json Decoded response.
 * @param string $uuid Requested station.
 * @return array<string,mixed>|null
 */
function normalise_snapshot( $json, string $uuid ): ?array {
	$snap = is_array( $json ) ? ( $json['snapshot'] ?? null ) : null;
	if ( ! is_array( $snap ) ) {
		return null;
	}
	$lat = $snap['location']['latitude'] ?? null;
	$lon = $snap['location']['longitude'] ?? null;
	if ( ! is_numeric( $lat ) || ! is_numeric( $lon ) || abs( (float) $lat ) > 90 || abs( (float) $lon ) > 180 ) {
		return null;
	}
	$time   = static fn( $v ): ?string => is_string( $v ) && preg_match( '/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/', $v ) ? $v : null;
	$number = static fn( $v ): ?float => is_numeric( $v ) && is_finite( (float) $v ) ? (float) $v : null;
	$unit   = static fn( $u ): string => STATION_UNITS[ is_string( $u ) ? $u : '' ] ?? clean_text( is_string( $u ) ? $u : '' );
	$values = array();
	foreach ( is_array( $snap['cards'] ?? null ) ? $snap['cards'] : array() as $card ) {
		$key = $card['key'] ?? '';
		if ( in_array( $key, STATION_KEYS, true ) ) {
			$values[ $key ] = array(
				'value'      => $number( $card['value'] ?? null ),
				'unit'       => $unit( $card['unit'] ?? '' ),
				'sourceUnit' => clean_text( $card['unit'] ?? '' ),
				'label'      => clean_text( $card['label'] ?? $key ),
			);
		}
	}
	$series = array();
	foreach ( is_array( $snap['series'] ?? null ) ? $snap['series'] : array() as $s ) {
		$key = $s['key'] ?? '';
		if ( ! in_array( $key, STATION_KEYS, true ) || ! is_array( $s['labels'] ?? null ) || ! is_array( $s['values'] ?? null ) ) {
			continue;
		}
		$t = array();
		$v = array();
		foreach ( $s['labels'] as $i => $label ) {
			$iso = $time( $label );
			if ( null !== $iso ) {
				$t[] = $iso;
				$v[] = $number( $s['values'][ $i ] ?? null );
			}
		}
		$series[ $key ] = array(
			'unit' => $unit( $s['unit'] ?? '' ),
			't'    => $t,
			'v'    => $v,
		);
	}
	return array(
		'uuid'        => $uuid,
		'name'        => clean_text( $snap['station_name'] ?? $uuid ),
		'lat'         => (float) $lat,
		'lon'         => (float) $lon,
		'last'        => $time( $snap['last_timestamp'] ?? null ),
		'window'      => clean_text( $snap['window'] ?? '' ),
		'windowStart' => $time( $snap['window_start'] ?? null ),
		'windowEnd'   => $time( $snap['window_end'] ?? null ),
		'values'      => $values,
		'series'      => $series,
	);
}

/**
 * Observations of every configured station for one window.
 *
 * @param array<string,mixed> $s      Settings.
 * @param string              $window Snapshot window.
 * @param bool                $series Whether to include time series.
 * @return array<string,mixed>
 */
function station_observations( array $s, string $window, bool $series ): array {
	$key   = 'dtw_obs_' . md5( $s['stations_url'] . '|' . $s['stations_include'] . '|' . $window . '|' . ( $series ? 1 : 0 ) );
	$fresh = get_transient( $key );
	if ( is_array( $fresh ) ) {
		return $fresh;
	}
	$stale = get_transient( $key . '_stale' );
	$age   = is_array( $stale ) ? time() - (int) strtotime( (string) ( $stale['retrieved'] ?? '' ) ) : PHP_INT_MAX;
	$lock  = $key . '_lock';
	if ( is_array( $stale ) && ( $age <= stale_grace( $window ) || false !== get_transient( $lock ) ) ) {
		// Serve the previous copy briefly and refresh it in the background (WP-Cron),
		// or while another request is rebuilding it.
		$args = array( $window, $series );
		if ( ! wp_next_scheduled( 'datatiles_weather_refresh_observations', $args ) ) {
			wp_schedule_single_event( time(), 'datatiles_weather_refresh_observations', $args );
		}
		$stale['stale'] = true;
		return $stale;
	}
	// No copy, or one too old: WP-Cron may be disabled or unable to reach the site, so rebuild now.
	set_transient( $lock, 1, MINUTE_IN_SECONDS );
	$out = refresh_observations( $window, $series );
	delete_transient( $lock );
	return $out;
}

/**
 * How long a superseded copy may be served while WP-Cron refreshes it: the
 * window's cache lifetime, at least five minutes. Older copies are rebuilt in
 * the request, so observations do not freeze where WP-Cron does not run.
 *
 * @param string $window Snapshot window.
 */
function stale_grace( string $window ): int {
	return max( 5 * MINUTE_IN_SECONDS, station_ttl( $window ) );
}

/**
 * Rebuild and cache the observations of one window (also the WP-Cron handler).
 *
 * @param string $window Snapshot window.
 * @param bool   $series Whether to include time series.
 * @return array<string,mixed>
 */
function refresh_observations( string $window, bool $series = false ): array {
	$s = get_settings();
	if ( ! in_array( $window, STATION_WINDOWS, true ) || '' === $s['stations_url'] ) {
		return array( 'stations' => array() );
	}
	$key = 'dtw_obs_' . md5( $s['stations_url'] . '|' . $s['stations_include'] . '|' . $window . '|' . ( $series ? 1 : 0 ) );
	$out             = build_observations( $s, $window, $series );
	$complete        = count( $out['stations'] ) === count( station_ids( $s ) );
	$out['complete'] = $complete;
	// A partial result (some stations timed out) is retried after a minute.
	set_transient( $key, $out, $complete ? station_ttl( $window ) : MINUTE_IN_SECONDS );
	$stale = get_transient( $key . '_stale' );
	if ( $out['stations'] && ( $complete || ! is_array( $stale ) || count( $stale['stations'] ) <= count( $out['stations'] ) ) ) {
		set_transient( $key . '_stale', $out, DAY_IN_SECONDS );
	}
	return $out;
}

/**
 * Observations of every configured station for one window, uncached at this level.
 *
 * @param array<string,mixed> $s      Settings.
 * @param string              $window Snapshot window.
 * @param bool                $series Whether to include time series.
 * @return array<string,mixed>
 */
function build_observations( array $s, string $window, bool $series ): array {
	$ids = station_ids( $s );
	prefetch_snapshots( $s['stations_url'], $ids, $window );
	$stations = array();
	foreach ( $ids as $uuid ) {
		$station = station_snapshot( $s['stations_url'], $uuid, $window );
		if ( null === $station ) {
			continue;
		}
		if ( ! $series ) {
			unset( $station['series'] );
		}
		$stations[] = $station;
	}
	return array(
		'source'      => $s['stations_url'],
		'endpoint'    => '/api/public/station/{uuid}/snapshot',
		'window'      => $window,
		'retrieved'   => gmdate( 'Y-m-d\TH:i:s\Z' ),
		'attribution' => $s['stations_attribution'],
		'stations'    => $stations,
	);
}

/**
 * Register the read-only REST route.
 */
function register_station_routes(): void {
	register_rest_route(
		STATION_REST_NAMESPACE,
		'/observations',
		array(
			'methods'             => 'GET',
			'permission_callback' => '__return_true',
			'callback'            => __NAMESPACE__ . '\rest_observations',
			'args'                => array(
				'window' => array(
					'type'    => 'string',
					'enum'    => STATION_WINDOWS,
					'default' => 'hour',
				),
				'series' => array(
					'type'    => 'boolean',
					'default' => false,
				),
			),
		)
	);
}

/**
 * REST callback: GET /wp-json/datatiles-weather/v1/observations?window=hour&series=0.
 *
 * @param \WP_REST_Request $request Request.
 * @return \WP_REST_Response|\WP_Error
 */
function rest_observations( $request ) {
	$s = get_settings();
	if ( empty( $s['stations_enabled'] ) || '' === $s['stations_url'] ) {
		return new \WP_Error( 'dtw_stations_disabled', __( 'Station observations are not enabled.', 'datatiles-weather' ), array( 'status' => 404 ) );
	}
	$window = (string) $request->get_param( 'window' );
	if ( ! in_array( $window, STATION_WINDOWS, true ) ) {
		$window = 'hour';
	}
	$body     = station_observations( $s, $window, (bool) $request->get_param( 'series' ) );
	$response = new \WP_REST_Response( $body );
	$partial  = empty( $body['complete'] ) || ! empty( $body['stale'] );
	$response->header( 'Cache-Control', 'public, max-age=' . ( $partial ? MINUTE_IN_SECONDS : min( 300, station_ttl( $window ) ) ) );
	return $response;
}
