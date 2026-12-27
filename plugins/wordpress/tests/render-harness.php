<?php
/**
 * Minimal WordPress stand-ins to exercise the plugin's PHP without a WordPress
 * installation. Usage: php render-harness.php <settings.json> <scenario>
 * Prints a JSON report consumed by tests/test_wordpress_plugin.py.
 */

declare(strict_types=1);

define( 'ABSPATH', __DIR__ . '/' );

$GLOBALS['dtw_options'] = array( 'datatiles_weather_settings' => json_decode( (string) file_get_contents( $argv[1] ), true ) );
$GLOBALS['dtw_enqueued'] = array();
$GLOBALS['dtw_hooks']    = array();
$GLOBALS['dtw_can']      = 'admin' === ( $argv[3] ?? 'admin' );

function add_action( ...$a ) { $GLOBALS['dtw_hooks'][] = $a[0]; }
function add_filter( ...$a ) { $GLOBALS['dtw_hooks'][] = $a[0]; }
function plugin_basename( $f ) { return basename( dirname( $f ) ) . '/' . basename( $f ); }
function plugin_dir_url( $f ) { return 'https://site.test/wp-content/plugins/datatiles-weather/'; }
function get_option( $k, $d = false ) { return $GLOBALS['dtw_options'][ $k ] ?? $d; }
function __( $s, $d = null ) { return $s; }
function esc_html__( $s, $d = null ) { return esc_html( $s ); }
function esc_html( $s ) { return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8' ); }
function esc_attr( $s ) { return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8' ); }
function sanitize_text_field( $s ) { return trim( preg_replace( '/[\r\n\t ]+/', ' ', strip_tags( (string) $s ) ) ); }
function wp_json_encode( $v, $f = 0 ) { return json_encode( $v, $f ); }
function determine_locale() { return 'it_IT'; }
function current_user_can( $c ) { return $GLOBALS['dtw_can']; }
function wp_enqueue_style( $h ) { $GLOBALS['dtw_enqueued'][] = 'style:' . $h; }
function wp_enqueue_script_module( $h ) { $GLOBALS['dtw_enqueued'][] = 'module:' . $h; }
function shortcode_atts( $pairs, $atts, $sc = '' ) {
	$out = array();
	foreach ( $pairs as $k => $v ) { $out[ $k ] = array_key_exists( $k, $atts ) ? $atts[ $k ] : $v; }
	return $out;
}

// Stand-ins for the station proxy: in-memory transients and a fixture-backed HTTP client.
const MINUTE_IN_SECONDS = 60;
const HOUR_IN_SECONDS   = 3600;
const DAY_IN_SECONDS    = 86400;
$GLOBALS['dtw_transients'] = array();
$GLOBALS['dtw_http']       = array();
function get_transient( $k ) { return $GLOBALS['dtw_transients'][ $k ] ?? false; }
function delete_transient( $k ) { unset( $GLOBALS['dtw_transients'][ $k ] ); return true; }
function set_transient( $k, $v, $ttl = 0 ) { $GLOBALS['dtw_transients'][ $k ] = $v; return true; }
function wp_next_scheduled( $hook, $args = array() ) { return false; }
function wp_schedule_single_event( $t, $hook, $args = array() ) { $GLOBALS['dtw_hooks'][] = $hook; return true; }
function wp_http_validate_url( $u ) { return filter_var( $u, FILTER_VALIDATE_URL ) ? $u : false; }
function is_wp_error( $v ) { return $v instanceof WP_Error; }
function rest_url( $p = '' ) { return 'https://site.test/wp-json/' . ltrim( $p, '/' ); }
function wp_remote_retrieve_response_code( $r ) { return $r['code']; }
function wp_remote_retrieve_body( $r ) { return $r['body']; }
function wp_safe_remote_get( $url, $args = array() ) {
	$GLOBALS['dtw_http'][] = $url;
	$fixtures = $GLOBALS['dtw_fixtures'] ?? array();
	foreach ( $fixtures as $suffix => $body ) {
		if ( str_ends_with( parse_url( $url, PHP_URL_PATH ) . ( parse_url( $url, PHP_URL_QUERY ) ? '?' . parse_url( $url, PHP_URL_QUERY ) : '' ), $suffix ) ) {
			return array( 'code' => 200, 'body' => $body );
		}
	}
	return array( 'code' => 404, 'body' => '' );
}
function wp_unslash( $v ) { return $v; }
function wp_register_style( ...$a ) { return true; }
function wp_register_script( ...$a ) { return true; }
function wp_localize_script( ...$a ) { return true; }
function admin_url( $p = '' ) { return 'https://site.test/wp-admin/' . $p; }
function wp_register_script_module( $id, $src, $deps = array(), $ver = false ) { $GLOBALS['dtw_modules'][ $id ] = array( 'src' => $src, 'deps' => $deps, 'ver' => $ver ); }
function esc_url_raw( $u ) { return filter_var( (string) $u, FILTER_SANITIZE_URL ); }
function add_settings_error( ...$a ) { $GLOBALS['dtw_settings_errors'][] = $a[1]; }
if ( ! function_exists( 'untrailingslashit' ) ) { function untrailingslashit( $s ) { return rtrim( (string) $s, '/\\' ); } }
function home_url( $p = '' ) { return 'https://site.test' . $p; }
function wp_parse_url( $u, $c = -1 ) { return parse_url( $u, $c ); }
function wp_remote_retrieve_headers( $r ) { return $r['headers'] ?? array(); }
function wp_remote_get( $url, $args = array() ) {
	$GLOBALS['dtw_remote'][] = array( 'url' => $url, 'headers' => $args['headers'] ?? array() );
	return $GLOBALS['dtw_remote_response'] ?? array( 'code' => 404, 'body' => '', 'headers' => array() );
}
class WP_REST_Server { const READABLE = 'GET'; }
class WP_REST_Response {
	public $headers = array();
	public function __construct( public $data = null, public $status = 200 ) {}
	public function header( $k, $v ) { $this->headers[ $k ] = $v; }
	public function get_data() { return $this->data; }
}
class DTW_Request implements ArrayAccess {
	public function __construct( public string $route, public array $params = array(), public array $query = array(), public array $hdrs = array(), public string $method = 'GET' ) {}
	public function offsetExists( $k ): bool { return isset( $this->params[ $k ] ); }
	public function offsetGet( $k ): mixed { return $this->params[ $k ] ?? null; }
	public function offsetSet( $k, $v ): void {}
	public function offsetUnset( $k ): void {}
	public function get_query_params() { return $this->query; }
	public function get_param( $k ) { return $this->query[ $k ] ?? null; }
	public function get_header( $k ) { return $this->hdrs[ $k ] ?? null; }
	public function get_route() { return $this->route; }
	public function get_method() { return $this->method; }
}
class WP_Error { public function __construct( ...$a ) { $this->args = $a; } public $args; }

require dirname( __DIR__ ) . '/datatiles-weather/datatiles-weather.php';

use function DataTiles\Weather\render_shortcode;
use function DataTiles\Weather\validate_catalogue;
use function DataTiles\Weather\default_catalogue;

$scenario = $argv[2];
$report   = array( 'scenario' => $scenario );
if ( 'shortcode' === $scenario ) {
	$html = render_shortcode( array( 'layer' => 'pressure', 'lat' => '95', 'lon' => '10', 'zoom' => 'x', 'height' => '480', 'time' => '20261204Z1200', 'particles' => 'false', 'domain' => '../d01', 'title' => '<b>Gulf</b>' ) );
	$report['html'] = $html;
	if ( preg_match( '/data-dtw-config="([^"]*)"/', $html, $m ) ) {
		$report['config'] = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true );
	}
	$report['enqueued'] = $GLOBALS['dtw_enqueued'];
} elseif ( 'catalogue' === $scenario ) {
	$report['default_ids']    = array_column( default_catalogue()['layers'], 'id' );
	$report['default_models'] = default_catalogue()['models'];
	$report['errors']      = array(
		'not_json'    => validate_catalogue( 'nope' ),
		'bad_token'   => validate_catalogue( '{"layers":[{"id":"a b","product":"p","variable":"v","palette":[[0,"#000000"],[1,"#ffffff"]]}]}' ),
		'bad_color'   => validate_catalogue( '{"layers":[{"id":"a","product":"p","variable":"v","palette":[[0,"red"],[1,"#ffffff"]]}]}' ),
		'vector_no_v' => validate_catalogue( '{"layers":[{"id":"a","kind":"vector","product":"p","u":"U","palette":[[0,"#000000"],[1,"#ffffff"]]}]}' ),
		'bad_range'   => validate_catalogue( '{"layers":[{"id":"a","product":"p","variable":"v","validRange":[5,1],"palette":[[0,"#000000"],[1,"#ffffff"]]}]}' ),
		'bad_model'   => validate_catalogue( '{"models":[{"id":"m","domains":[{"id":"d01","maxZoom":"7"}]}],"layers":[{"id":"a","product":"m","variable":"v","palette":[[0,"#000000"],[1,"#ffffff"]]}]}' ),
		'bad_scale'   => validate_catalogue( '{"layers":[{"id":"a","kind":"vector","product":"p","u":"U","v":"V","particleScale":-1,"palette":[[0,"#000000"],[1,"#ffffff"]]}]}' ),
		'duplicate'   => validate_catalogue( '{"layers":[{"id":"a","product":"p","variable":"v","palette":[[0,"#000000"],[1,"#ffffff"]]},{"id":"a","product":"p","variable":"v","palette":[[0,"#000000"],[1,"#ffffff"]]}]}' ),
	);
	$ok = validate_catalogue( '{"models":[{"id":"p","label":"<i>M</i>","extra":1,"domains":[{"id":"d01","maxZoom":4},{"id":"d02","maxZoom":6}]}],"layers":[{"id":"a","product":"p","variable":"v","label":"<script>x</script>A","extra":"dropped","icon":"evil","categorical":true,"sparse":0,"particleScale":"2","validRange":[0,"100"],"palette":[[0,"#000000"],[1,"#FFFFFF"]]}]}' );
	$report['accepted']        = $ok['layers'];
	$report['accepted_models'] = $ok['models'];
} elseif ( 'assets' === $scenario ) {
	DataTiles\Weather\register_assets();
	$report['modules'] = $GLOBALS['dtw_modules'];
} elseif ( 'demo' === $scenario ) {
	$content = DataTiles\Weather\demo_page_content();
	$report['content'] = $content;
	preg_match_all( '/<!-- wp:([a-z\/-]+)( (\{.*?\}))? \/?-->/', $content, $m, PREG_SET_ORDER );
	$report['blocks'] = array_map( static fn( $x ) => array( $x[1], isset( $x[3] ) ? json_decode( $x[3], true ) : null ), $m );
	$html = DataTiles\Weather\render_block( array_diff_key( $report['blocks'][1][1], array( 'align' => 1 ) ) );
	preg_match( '/data-dtw-config="([^"]*)"/', $html, $c );
	$cfg = json_decode( html_entity_decode( $c[1], ENT_QUOTES, 'UTF-8' ), true );
	$report['config'] = array( 'initialLayer' => $cfg['initialLayer'], 'center' => $cfg['center'], 'zoom' => $cfg['zoom'] );
	$report['height'] = str_contains( html_entity_decode( $html ), '--dtw-height:75dvh' );
} elseif ( 'relay' === $scenario ) {
	$ns = '/datatiles-weather/v1/relay/api/netcdf';
	$report['targets'] = array();
	foreach ( array(
		array( '', array() ),
		array( '/wrf5/d01/frames', array( 'date' => '20261215', 'x' => 'y' ) ),
		array( '/wrf5/d01/frames', array( 'date' => '2026-12-15' ) ),
		array( '/wrf5/d01/20261215Z1200/tiles/5/17/12', array( 'variable' => 'T2C', 'extra' => '1' ) ),
		array( '/wrf5/d01/20261215Z1200/tiles/5/17/12', array( 'variable' => '../x' ) ),
		array( '/wrf5/d01/20261215Z1200/maps/5/17/12', array( 'variable' => 'T2C' ) ),
		array( '/../../etc/passwd', array() ),
	) as $case ) {
		$report['targets'][] = DataTiles\Weather\relay_target( $case[0], $case[1] );
	}
	$report['headers'] = DataTiles\Weather\relay_headers( array( 'Content-Type' => 'text/html', 'Set-Cookie' => 'a=b', 'ETag' => '"x"', 'DataTiles-Algorithm' => "nn\r\nInjected: 1", 'Content-Length' => '9' ) );
	$GLOBALS['dtw_remote_response'] = array( 'code' => 200, 'body' => "DNT1\x00\x01", 'headers' => array( 'content-type' => 'application/vnd.datatiles.dnt1', 'datatiles-source-crs' => 'EPSG:4326' ) );
	$path = '/wrf5/d01/20261215Z1200/tiles/5/17/12';
	$req  = new DTW_Request( $ns . $path, array( 'path' => $path ), array( 'variable' => 'T2C' ), array( 'if_none_match' => '"abc"' ) );
	$report['disabled'] = DataTiles\Weather\relay_request( $req )->args[2]['status'];
	$GLOBALS['dtw_options']['datatiles_weather_settings']['relay'] = true;
	$res = DataTiles\Weather\relay_request( $req );
	$report['response'] = array( 'status' => $res->status, 'headers' => $res->headers );
	$report['upstream'] = $GLOBALS['dtw_remote'];
	ob_start();
	$report['served']    = DataTiles\Weather\relay_serve( false, $res, $req );
	$report['body_hex']  = bin2hex( ob_get_clean() );
	$other = new WP_REST_Response( array( '__dtw_relay_body' => 'x' ) );
	$report['foreign_route_served'] = DataTiles\Weather\relay_serve( false, $other, new DTW_Request( '/wp/v2/posts' ) );
	$report['rejected'] = DataTiles\Weather\relay_request( new DTW_Request( $ns . '/a/b/c', array( 'path' => '/a/b/c' ) ) )->args[2]['status'];
	$html = render_shortcode( array() );
	preg_match( '/data-dtw-config="([^"]*)"/', $html, $m );
	$cfg = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true );
	$report['config'] = array( 'serverUrl' => $cfg['serverUrl'], 'apiKey' => $cfg['apiKey'], 'relay' => $cfg['relay'] );
	$report['urls'] = array();
	foreach ( array( 'http://193.205.230.6:8300/', 'HTTPS://Data.Example.org/tiles/', 'http://[::1]:8300', 'javascript:alert(1)', 'http://u:p@h.example', 'http://h.example/?x=1', 'ftp://h.example', 'http://h.example:99999', 'http://h.example/a"b' ) as $u ) {
		$report['urls'][ $u ] = DataTiles\Weather\clean_server_url( $u );
	}
	$saved = DataTiles\Weather\sanitize_settings( array( 'server_url' => 'http://193.205.230.6:8300', 'relay' => '1' ) );
	$report['saved'] = array( 'server_url' => $saved['server_url'], 'relay' => $saved['relay'], 'errors' => $GLOBALS['dtw_settings_errors'] ?? array() );
} elseif ( 'stations' === $scenario ) {
	$snapshot = static fn( string $uuid, float $lat, ?float $temp ) => json_encode( array( 'changed' => true, 'snapshot' => array(
		'instrument_uuid' => $uuid, 'station_name' => "<b>$uuid</b>", 'last_timestamp' => '2026-12-04T10:00:00Z', 'window' => 'hour',
		'location' => array( 'latitude' => (string) $lat, 'longitude' => '14.25' ),
		'cards' => array(
			array( 'key' => 'temperature', 'label' => 'Temperature', 'unit' => 'C', 'value' => $temp ),
			array( 'key' => 'wind_speed', 'label' => 'Wind Speed', 'unit' => 'm/s', 'value' => 2.5 ),
			array( 'key' => 'pm10', 'label' => 'PM10', 'unit' => 'ug/m3', 'value' => 12 ),
		),
		'series' => array(
			array( 'key' => 'temperature', 'unit' => 'C', 'labels' => array( '2026-12-04T09:00:00Z', 'bad', '2026-12-04T10:00:00Z' ), 'values' => array( 11.5, 99, 'x' ) ),
			array( 'key' => 'pm10', 'unit' => 'ug/m3', 'labels' => array( '2026-12-04T10:00:00Z' ), 'values' => array( 12 ) ),
		),
	) ) );
	$home = '<html><script id="pageConfig" type="application/json">' . htmlspecialchars( json_encode( array( 'stations' => array(
		array( 'uuid' => 'ws1', 'name' => 'One', 'latitude' => 40.8, 'longitude' => 14.2 ),
		array( 'uuid' => 'ws2', 'name' => 'Two', 'latitude' => 40.9, 'longitude' => 14.3 ),
		array( 'uuid' => '../evil', 'name' => 'Bad', 'latitude' => 1, 'longitude' => 1 ),
	) ) ), ENT_NOQUOTES ) . '</script></html>';
	$GLOBALS['dtw_fixtures'] = array(
		'/'                                             => $home,
		'/api/public/station/ws1/snapshot?window=hour' => $snapshot( 'ws1', 40.8, 13.9 ),
	);
	$s                        = DataTiles\Weather\get_settings();
	$report['discovered']     = DataTiles\Weather\discover_stations( $s['stations_url'] );
	$report['observations']   = DataTiles\Weather\station_observations( $s, 'hour', true );
	$report['requests']       = $GLOBALS['dtw_http'];
	$report['cached_again']   = DataTiles\Weather\station_observations( $s, 'hour', true )['stations'] === $report['observations']['stations'];
	$report['requests_after'] = count( $GLOBALS['dtw_http'] );
	$report['units']          = DataTiles\Weather\STATION_UNITS;
	// Expire the fresh copy: a recent superseded copy is served (marked stale) while
	// WP-Cron refreshes it; an older one is rebuilt in the request.
	$obs_keys = array_values( array_filter( array_keys( $GLOBALS['dtw_transients'] ), static fn( $k ) => str_starts_with( $k, 'dtw_obs_' ) && ! str_ends_with( $k, '_stale' ) ) );
	$age_test = static function ( int $age ) use ( $obs_keys, $s ) {
		foreach ( $GLOBALS['dtw_transients'] as $k => $v ) {
			if ( str_starts_with( $k, 'dtw_snap_' ) ) { unset( $GLOBALS['dtw_transients'][ $k ] ); }
		}
		unset( $GLOBALS['dtw_transients'][ $obs_keys[0] ] );
		$GLOBALS['dtw_transients'][ $obs_keys[0] . '_stale' ]['retrieved'] = gmdate( 'Y-m-d\\TH:i:s\\Z', time() - $age );
		$before = count( $GLOBALS['dtw_http'] );
		$out    = DataTiles\Weather\station_observations( $s, 'hour', true );
		return array( 'stale' => ! empty( $out['stale'] ), 'fetched' => count( $GLOBALS['dtw_http'] ) - $before );
	};
	$report['young_copy'] = $age_test( 120 );
	$report['old_copy']   = $age_test( 3600 );
	$html = render_shortcode( array( 'stations' => 'timeline' ) );
	if ( preg_match( '/data-dtw-config="([^"]*)"/', $html, $m ) ) {
		$report['config'] = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true )['stations'];
	}
	$html = render_shortcode( array( 'stations' => 'off' ) );
	preg_match( '/data-dtw-config="([^"]*)"/', $html, $m );
	$report['config_off'] = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true )['stations'];
	$GLOBALS['dtw_options']['datatiles_weather_settings']['stations_enabled'] = false;
	$req = new class { public function get_param( $k ) { return 'hour'; } };
	$err = DataTiles\Weather\rest_observations( $req );
	$report['disabled_status'] = $err instanceof WP_Error ? $err->args[2]['status'] : null;
	$clean = DataTiles\Weather\sanitize_settings( array(
		'server_url' => 'https://dt.example', 'stations_enabled' => '1', 'stations_url' => 'http://insecure.example',
		'stations_mode' => 'bogus', 'stations_refresh' => '5', 'stations_window' => 'year', 'stations_variable' => 'wind',
		'stations_include' => "ws1, ws2\n../x ws1", 'stations_attribution' => '<script>x</script>Obs',
	) );
	$report['sanitized'] = array_intersect_key( $clean, array_flip( array( 'stations_enabled', 'stations_url', 'stations_mode', 'stations_refresh', 'stations_window', 'stations_variable', 'stations_include', 'stations_attribution' ) ) );
} elseif ( 'apikey' === $scenario ) {
	$GLOBALS['dtw_settings_errors'] = array();
	$good = DataTiles\Weather\sanitize_settings( array( 'server_url' => 'https://dt.example', 'api_key' => ' dtk_ABCdef0123456789_-xyzXYZ ' ) );
	$GLOBALS['dtw_options']['datatiles_weather_settings'] = $good;
	$bad  = DataTiles\Weather\sanitize_settings( array( 'server_url' => 'https://dt.example', 'api_key' => '<script>dtk_x' ) );
	$report['good'] = $good['api_key'];
	$report['bad_kept_previous'] = $bad['api_key'];
	$report['errors'] = $GLOBALS['dtw_settings_errors'];
	$html = render_shortcode( array() );
	preg_match( '/data-dtw-config="([^"]*)"/', $html, $m );
	$report['config_key'] = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true )['apiKey'];
} elseif ( 'appearance' === $scenario ) {
	$html = render_shortcode( array( 'theme' => 'dark', 'accent' => '#0A84FF', 'aspect' => '16:9', 'interpolate' => 'false', 'domain' => 'auto', 'height' => '100 VH' ) );
	$report['heights'] = array_map( 'DataTiles\\Weather\\clean_height', array( '100vh', '5vh', '480', '9999', '50%', 'calc(1px)', '' ) );
	$report['html'] = $html;
	if ( preg_match( '/data-dtw-config="([^"]*)"/', $html, $m ) ) {
		$report['config'] = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true );
	}
}
echo json_encode( $report, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE );
