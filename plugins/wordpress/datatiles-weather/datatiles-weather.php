<?php
/**
 * Plugin Name:       DataTiles Weather Explorer
 * Plugin URI:        https://github.com/raffmont/data-tiles/tree/main/plugins/wordpress
 * Description:       Interactive, Windy-style weather maps rendered entirely in the visitor's browser from DataTiles DNT1 numeric tiles. The DataTiles server delivers numeric arrays only; no image tile is requested.
 * Version:           0.2.0
 * Requires at least: 7.0
 * Requires PHP:      8.1
 * Author:            DataTiles contributors
 * License:           Apache-2.0
 * License URI:       https://www.apache.org/licenses/LICENSE-2.0
 * Text Domain:       datatiles-weather
 *
 * @package DataTiles\Weather
 */

namespace DataTiles\Weather;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const VERSION     = '0.2.0';
const OPTION      = 'datatiles_weather_settings';
const TEXT_DOMAIN = 'datatiles-weather';
const MODULE_ID   = '@datatiles/weather-explorer';
const STYLE       = 'datatiles-weather';
const MODULE_FILES = array(
	'assets/js/weather-core.js',
	'assets/js/weather-data.js',
	'assets/js/weather-map.js',
	'assets/js/weather-mosaic.js',
	'assets/js/weather-theme.js',
	'assets/js/weather-stations.js',
	'assets/js/vendor/datatiles-client.js',
);

define( __NAMESPACE__ . '\PLUGIN_FILE', __FILE__ );
define( __NAMESPACE__ . '\PLUGIN_DIR', __DIR__ );

require_once __DIR__ . '/includes/catalogue.php';
require_once __DIR__ . '/includes/settings.php';
require_once __DIR__ . '/includes/render.php';
require_once __DIR__ . '/includes/stations.php';
require_once __DIR__ . '/includes/relay.php';
require_once __DIR__ . '/includes/demo.php';

add_action( 'init', __NAMESPACE__ . '\register_assets', 5 );
add_action( 'init', __NAMESPACE__ . '\register_block' );
add_action( 'init', __NAMESPACE__ . '\register_shortcode' );
add_action( 'admin_init', __NAMESPACE__ . '\register_settings' );
add_action( 'rest_api_init', __NAMESPACE__ . '\register_station_routes' );
add_action( 'rest_api_init', __NAMESPACE__ . '\register_relay_routes' );
add_filter( 'rest_pre_serve_request', __NAMESPACE__ . '\relay_serve', 10, 3 );
add_action( 'datatiles_weather_refresh_observations', __NAMESPACE__ . '\refresh_observations', 10, 2 );
add_action( 'admin_menu', __NAMESPACE__ . '\add_settings_page' );
add_action( 'admin_init', __NAMESPACE__ . '\add_privacy_policy_content' );
add_action( 'admin_post_' . DEMO_ACTION, __NAMESPACE__ . '\handle_create_demo' );
add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), __NAMESPACE__ . '\action_links' );

/**
 * Register the stylesheet, the browser script module, and the editor script.
 */
function register_assets(): void {
	$base = plugin_dir_url( __FILE__ );
	wp_register_style( STYLE, $base . 'assets/css/weather.css', array(), asset_version( 'assets/css/weather.css' ) );
	// The modules import one another by relative URL (so that they also run under Node's
	// test runner). Each is registered under its unversioned URL as module ID, so that the
	// import map WordPress prints redirects those imports to versioned URLs; otherwise a
	// browser could pair an updated weather-app.js with a cached, older dependency.
	$dependencies = array();
	foreach ( MODULE_FILES as $file ) {
		wp_register_script_module( $base . $file, $base . $file, array(), asset_version( $file ) );
		$dependencies[] = array(
			'id'     => $base . $file,
			'import' => 'static',
		);
	}
	wp_register_script_module( MODULE_ID, $base . 'assets/js/weather-app.js', $dependencies, asset_version( 'assets/js/weather-app.js' ) );
	wp_register_script(
		'datatiles-weather-editor',
		$base . 'blocks/weather-map/editor.js',
		array( 'wp-blocks', 'wp-element', 'wp-block-editor', 'wp-components', 'wp-i18n' ),
		asset_version( 'blocks/weather-map/editor.js' ),
		true
	);
	wp_localize_script(
		'datatiles-weather-editor',
		'DataTilesWeatherEditor',
		array(
			'layers'     => array_map(
				static fn( array $layer ): array => array(
					'value' => $layer['id'],
					'label' => $layer['label'],
				),
				catalogue_layers()
			),
			'configured' => '' !== get_settings()['server_url'],
			'settingsUrl' => admin_url( 'options-general.php?page=datatiles-weather' ),
		)
	);
}

/**
 * Asset version: the plugin version plus the file's modification time, so that
 * an updated file bypasses browser caches even when the plugin version is unchanged.
 *
 * @param string $relative Path relative to the plugin directory.
 */
function asset_version( string $relative ): string {
	$mtime = @filemtime( PLUGIN_DIR . '/' . $relative ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged -- missing file falls back to VERSION.
	return false === $mtime ? VERSION : VERSION . '.' . $mtime;
}

/**
 * Register the dynamic block from its block.json metadata.
 */
function register_block(): void {
	register_block_type(
		__DIR__ . '/blocks/weather-map',
		array( 'render_callback' => __NAMESPACE__ . '\render_block' )
	);
}

/**
 * Register the [datatiles_weather] shortcode.
 */
function register_shortcode(): void {
	add_shortcode( 'datatiles_weather', __NAMESPACE__ . '\render_shortcode' );
}

/**
 * Add a Settings link on the Plugins screen.
 *
 * @param array<int|string,string> $links Existing links.
 * @return array<int|string,string>
 */
function action_links( array $links ): array {
	$url = admin_url( 'options-general.php?page=datatiles-weather' );
	array_unshift( $links, '<a href="' . esc_url( $url ) . '">' . esc_html__( 'Settings', 'datatiles-weather' ) . '</a>' );
	return $links;
}

/**
 * Suggested privacy-policy text: visitors' browsers contact third-party hosts.
 */
function add_privacy_policy_content(): void {
	if ( ! function_exists( 'wp_add_privacy_policy_content' ) ) {
		return;
	}
	$content = '<p>' . esc_html__(
		'Pages containing a DataTiles Weather map make the visitor\'s browser request numeric data tiles from the configured DataTiles server, directly or, when the relay is enabled, through this site (the DataTiles server then receives this site\'s address instead of the visitor\'s), and, if enabled, context basemap images from the configured basemap provider. These hosts receive the visitor\'s IP address, user agent, and the requested map area. When weather-station observations are enabled, the browser requests them from this site, which retrieves them from the configured sensor-network portal and caches them; the portal does not receive visitors\' addresses. The plugin stores the visitor\'s preferred display units in the browser\'s local storage and sets no cookies.',
		'datatiles-weather'
	) . '</p>';
	wp_add_privacy_policy_content( __( 'DataTiles Weather Explorer', 'datatiles-weather' ), wp_kses_post( $content ) );
}
