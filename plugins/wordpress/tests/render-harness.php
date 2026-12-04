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
} elseif ( 'appearance' === $scenario ) {
	$html = render_shortcode( array( 'theme' => 'dark', 'accent' => '#0A84FF', 'aspect' => '16:9', 'interpolate' => 'false', 'domain' => 'auto', 'height' => '100 VH' ) );
	$report['heights'] = array_map( 'DataTiles\\Weather\\clean_height', array( '100vh', '5vh', '480', '9999', '50%', 'calc(1px)', '' ) );
	$report['html'] = $html;
	if ( preg_match( '/data-dtw-config="([^"]*)"/', $html, $m ) ) {
		$report['config'] = json_decode( html_entity_decode( $m[1], ENT_QUOTES, 'UTF-8' ), true );
	}
}
echo json_encode( $report, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE );
