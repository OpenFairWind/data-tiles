<?php
/**
 * Optional relay of DataTiles requests through this WordPress site.
 *
 * When enabled, visitors' browsers request discovery JSON, frame listings and
 * DNT1 numeric tiles from this site, which forwards exactly those read-only
 * requests to the configured DataTiles server and returns the bytes unchanged
 * with the server's status, media type, validators, cache directives and
 * DataTiles-* provenance headers. Typical uses: an HTTPS site and an HTTP-only
 * DataTiles server (mixed content), a server not reachable from the Internet,
 * or an API key that must not be published in pages. Values are never decoded,
 * resampled or rendered here.
 *
 * @package DataTilesWeather
 */

namespace DataTiles\Weather;

defined( 'ABSPATH' ) || exit;

const RELAY_ROUTE     = '/relay/api/netcdf';
const RELAY_BODY      = '__dtw_relay_body';
const RELAY_MAX_BYTES = 8388608;
const RELAY_TOKEN     = '[A-Za-z0-9_-]{1,64}';

/**
 * Register the relay route: `/relay/api/netcdf` followed by the server path.
 */
function register_relay_routes(): void {
	register_rest_route(
		STATION_REST_NAMESPACE,
		RELAY_ROUTE . '(?P<path>(?:/[A-Za-z0-9_.-]+)*)',
		array(
			'methods'             => \WP_REST_Server::READABLE,
			'callback'            => __NAMESPACE__ . '\relay_request',
			'permission_callback' => '__return_true',
		)
	);
}

/**
 * Base URL handed to the browser client in place of the server URL.
 */
function relay_base_url(): string {
	return rest_url( STATION_REST_NAMESPACE . '/relay' );
}

/**
 * The upstream path and query for a relayed request, or null if it is not one
 * of the three requests the client makes.
 *
 * @param string               $path  Path after `/api/netcdf`.
 * @param array<string,string> $query Request query parameters.
 * @return array{path:string,query:array<string,string>,accept:string}|null
 */
function relay_target( string $path, array $query ): ?array {
	$tok = RELAY_TOKEN;
	if ( '' === $path ) {
		return array( 'path' => '', 'query' => array(), 'accept' => 'application/json' );
	}
	if ( preg_match( "#^/$tok/$tok/frames$#", $path ) ) {
		$date = (string) ( $query['date'] ?? '' );
		if ( '' !== $date && ! preg_match( '/^\d{8}$/', $date ) ) {
			return null;
		}
		return array( 'path' => $path, 'query' => '' === $date ? array() : array( 'date' => $date ), 'accept' => 'application/json' );
	}
	if ( preg_match( "#^/$tok/$tok/[A-Za-z0-9]{1,32}/tiles/\d{1,2}/\d{1,7}/\d{1,7}$#", $path ) ) {
		$variable = (string) ( $query['variable'] ?? '' );
		if ( ! preg_match( '/^[A-Za-z0-9_.-]{1,64}$/', $variable ) ) {
			return null;
		}
		return array( 'path' => $path, 'query' => array( 'variable' => $variable ), 'accept' => 'application/vnd.datatiles.dnt1' );
	}
	return null;
}

/**
 * Forward one allowlisted request to the DataTiles server.
 *
 * @param \WP_REST_Request $request Request.
 * @return \WP_REST_Response|\WP_Error
 */
function relay_request( $request ) {
	$s = get_settings();
	if ( empty( $s['relay'] ) || '' === $s['server_url'] ) {
		return new \WP_Error( 'dtw_relay_disabled', __( 'The DataTiles relay is not enabled.', 'datatiles-weather' ), array( 'status' => 404 ) );
	}
	$query  = array_map( 'strval', array_filter( (array) $request->get_query_params(), 'is_scalar' ) );
	$target = relay_target( (string) $request['path'], $query );
	if ( null === $target ) {
		return new \WP_Error( 'dtw_relay_path', __( 'This request is not relayed.', 'datatiles-weather' ), array( 'status' => 404 ) );
	}
	$url = $s['server_url'] . '/api/netcdf' . $target['path'];
	if ( $target['query'] ) {
		$url .= '?' . http_build_query( $target['query'], '', '&', PHP_QUERY_RFC3986 );
	}
	// A portal key bound to this site's origin is honoured for requests naming that origin.
	$home    = wp_parse_url( home_url( '/' ) );
	$origin  = ( $home['scheme'] ?? 'https' ) . '://' . ( $home['host'] ?? '' ) . ( isset( $home['port'] ) ? ':' . $home['port'] : '' );
	$headers = array(
		'Accept'     => $target['accept'],
		'Origin'     => $origin,
		'Referer'    => home_url( '/' ),
		'User-Agent' => 'DataTiles-Weather-WordPress/' . VERSION . ' (relay)',
	);
	if ( '' !== $s['api_key'] ) {
		$headers['X-API-Key'] = $s['api_key'];
	}
	$etag = (string) $request->get_header( 'if_none_match' );
	if ( '' !== $etag && strlen( $etag ) <= 512 ) {
		$headers['If-None-Match'] = $etag;
	}
	$upstream = wp_remote_get(
		$url,
		array(
			'timeout'             => 15,
			'redirection'         => 0,
			'limit_response_size' => RELAY_MAX_BYTES,
			'headers'             => $headers,
		)
	);
	if ( is_wp_error( $upstream ) ) {
		return new \WP_Error( 'dtw_relay_upstream', __( 'The DataTiles server could not be reached.', 'datatiles-weather' ), array( 'status' => 502 ) );
	}
	$response = new \WP_REST_Response( array( RELAY_BODY => (string) wp_remote_retrieve_body( $upstream ) ), (int) wp_remote_retrieve_response_code( $upstream ) );
	foreach ( relay_headers( wp_remote_retrieve_headers( $upstream ) ) as $name => $value ) {
		$response->header( $name, $value );
	}
	return $response;
}

/**
 * Upstream response headers passed to the browser: media type, validators,
 * cache directives and the DataTiles-* provenance headers. Transfer headers
 * (length, encoding) are recomputed by this site.
 *
 * @param iterable<string,string|string[]>|array<string,string|string[]> $upstream Upstream headers.
 * @return array<string,string>
 */
function relay_headers( $upstream ): array {
	$out = array();
	if ( is_object( $upstream ) && method_exists( $upstream, 'getAll' ) ) {
		$upstream = $upstream->getAll();
	}
	foreach ( (array) $upstream as $name => $value ) {
		$lower = strtolower( (string) $name );
		if ( in_array( $lower, array( 'content-type', 'etag', 'cache-control', 'last-modified' ), true ) || str_starts_with( $lower, 'datatiles-' ) ) {
			$value = is_array( $value ) ? implode( ', ', $value ) : (string) $value;
			$out[ $lower ] = preg_replace( '/[\r\n]+/', ' ', $value );
		}
	}
	// Bytes are served from this site's origin: only the expected media types pass, never markup.
	$media = strtolower( trim( explode( ';', $out['content-type'] ?? '' )[0] ) );
	if ( ! in_array( $media, array( 'application/json', 'application/problem+json', 'application/vnd.datatiles.dnt1' ), true ) ) {
		$out['content-type'] = 'application/octet-stream';
	}
	$out['x-content-type-options']  = 'nosniff';
	$out['content-security-policy'] = "default-src 'none'; sandbox";
	if ( ! isset( $out['cache-control'] ) ) {
		$out['cache-control'] = 'public, max-age=60';
	}
	return $out;
}

/**
 * Send a relayed body as raw bytes instead of JSON-encoding it.
 *
 * @param bool              $served  Whether the request was already served.
 * @param \WP_HTTP_Response $result  Result to send.
 * @param \WP_REST_Request  $request Request.
 * @return bool
 */
function relay_serve( $served, $result, $request ) {
	if ( $served || ! $result instanceof \WP_REST_Response || ! str_starts_with( (string) $request->get_route(), '/' . STATION_REST_NAMESPACE . RELAY_ROUTE ) ) {
		return $served;
	}
	$data = $result->get_data();
	if ( ! is_array( $data ) || array( RELAY_BODY ) !== array_keys( $data ) ) {
		return $served;
	}
	if ( 'HEAD' !== $request->get_method() ) {
		echo $data[ RELAY_BODY ]; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- verbatim upstream bytes (DNT1 or JSON) with the upstream media type.
	}
	return true;
}
