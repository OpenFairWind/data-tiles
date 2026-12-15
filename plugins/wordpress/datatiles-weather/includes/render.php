<?php
/**
 * Front-end markup shared by the block and the shortcode.
 *
 * @package DataTiles\Weather
 */

namespace DataTiles\Weather;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Block render callback.
 *
 * @param array<string,mixed> $attributes Block attributes.
 */
function render_block( array $attributes ): string {
	return render_map( $attributes, true );
}

/**
 * Shortcode handler: [datatiles_weather layer="wind" lat="40.8" lon="14.25" zoom="5" height="620|100vh" aspect="16/9"
 * domain="auto|d01" time="20261204Z1200" particles="true" interpolate="true" theme="auto|system|light|dark" accent="#0a84ff" stations="realtime|timeline|off" title="…"].
 *
 * @param array<string,string>|string $atts Shortcode attributes.
 */
function render_shortcode( $atts ): string {
	$atts = shortcode_atts(
		array(
			'layer'     => '',
			'lat'       => '',
			'lon'       => '',
			'zoom'      => '',
			'height'    => '',
			'domain'    => '',
			'time'      => '',
			'particles'   => '',
			'interpolate' => '',
			'theme'       => '',
			'accent'      => '',
			'aspect'      => '',
			'stations'    => '',
			'title'       => '',
		),
		is_array( $atts ) ? $atts : array(),
		'datatiles_weather'
	);
	return render_map( $atts, false );
}

/**
 * Build the browser configuration from settings and per-instance overrides.
 *
 * @param array<string,mixed> $a Instance attributes (block or shortcode).
 * @return array<string,mixed>
 */
function build_config( array $a ): array {
	$s     = get_settings();
	$token = static fn( $v ): string => is_string( $v ) && preg_match( TOKEN_PATTERN, $v ) ? $v : '';
	$num   = static fn( $v, float $min, float $max, $fallback ): float => bounded_float( '' === $v ? null : $v, $min, $max, $fallback );
	$layer = $token( $a['layer'] ?? '' );
	$time  = is_string( $a['time'] ?? null ) && preg_match( '/^\d{8}Z\d{4}$/', $a['time'] ) ? $a['time'] : null;
	$parts = $a['particles'] ?? '';
	if ( is_string( $parts ) && '' !== $parts ) {
		$parts = filter_var( $parts, FILTER_VALIDATE_BOOLEAN );
	} elseif ( ! is_bool( $parts ) ) {
		$parts = (bool) $s['particles'];
	}
	$title = clean_text( $a['title'] ?? '' );
	$interp = $a['interpolate'] ?? '';
	$interp = is_string( $interp ) && '' !== $interp ? filter_var( $interp, FILTER_VALIDATE_BOOLEAN ) : (bool) $s['interpolate'];
	$look   = appearance_config( $s );
	if ( in_array( $a['theme'] ?? '', THEMES, true ) ) {
		$look['theme'] = $a['theme'];
	}
	if ( '' !== clean_color( $a['accent'] ?? '' ) ) {
		$look['accent'] = clean_color( $a['accent'] );
	}
	$cat = catalogue();
	$relay    = ! empty( $s['relay'] ) && '' !== $s['server_url'];
	$st_attr  = $a['stations'] ?? '';
	$st_on    = (bool) $s['stations_enabled'] && '' !== $s['stations_url'] && 'off' !== $st_attr;
	$st_mode  = in_array( $st_attr, STATION_MODES, true ) ? $st_attr : $s['stations_mode'];

	return array(
		// With the relay, the browser addresses this site and the key stays on the server.
		'serverUrl'    => $relay ? relay_base_url() : $s['server_url'],
		'apiKey'       => $relay ? '' : $s['api_key'],
		'relay'        => $relay,
		'title'        => '' !== $title ? $title : $s['title'],
		'layers'       => $cat['layers'],
		'models'       => $cat['models'],
		'initialLayer' => '' !== $layer ? $layer : $s['default_layer'],
		'initialTime'  => $time,
		'domain'       => '' !== $token( $a['domain'] ?? '' ) ? $a['domain'] : $s['default_domain'],
		'center'       => array(
			$num( $a['lat'] ?? '', -85.0, 85.0, $s['center_lat'] ),
			$num( $a['lon'] ?? '', -180.0, 180.0, $s['center_lon'] ),
		),
		'zoom'         => $num( $a['zoom'] ?? '', 2.0, 11.0, $s['zoom'] ),
		'maxDataZoom'  => (int) $s['max_data_zoom'],
		'maxDays'      => (int) $s['max_days'],
		'opacity'      => (float) $s['opacity'],
		'particles'    => (bool) $parts,
		'interpolate'  => (bool) $interp,
		'fullscreen'   => 'window' === $s['fullscreen_mode'] ? 'window' : 'screen',
		'appearance'   => $look,
		'stations'     => $st_on ? array(
			'endpoint'    => rest_url( STATION_REST_NAMESPACE . '/observations' ),
			'source'      => $s['stations_url'],
			'mode'        => $st_mode,
			'refresh'     => (int) $s['stations_refresh'],
			'window'      => $s['stations_window'],
			'windows'     => STATION_WINDOWS,
			'variable'    => $s['stations_variable'],
			'attribution' => $s['stations_attribution'],
		) : null,
		'basemap'      => array(
			'enabled'     => (bool) $s['basemap_enabled'] && '' !== $s['basemap_url'],
			'url'         => $s['basemap_url'],
			'attribution' => $s['basemap_attribution'],
			'maxZoom'     => (int) $s['basemap_max_zoom'],
		),
		'attribution'  => $s['attribution'],
		'locale'       => str_replace( '_', '-', determine_locale() ),
		'i18n'         => strings(),
	);
}

/**
 * Translatable interface strings handed to the browser module.
 *
 * @return array<string,string>
 */
function strings(): array {
	return array(
		'loading'          => __( 'Loading numeric tiles…', 'datatiles-weather' ),
		'discoveryFailed'  => __( 'The DataTiles server could not be reached or declared no NetCDF products.', 'datatiles-weather' ),
		'noLayers'         => __( 'No configured layer matches the products and variables declared by the DataTiles server.', 'datatiles-weather' ),
		'noFrames'         => __( 'The DataTiles server lists no frames for this model domain.', 'datatiles-weather' ),
		'play'             => __( 'Play forecast', 'datatiles-weather' ),
		'pause'            => __( 'Pause', 'datatiles-weather' ),
		'layers'           => __( 'Layers', 'datatiles-weather' ),
		'particles'        => __( 'Particles', 'datatiles-weather' ),
		'isolines'         => __( 'Isolines', 'datatiles-weather' ),
		'smooth'           => __( 'Interpolate when zooming', 'datatiles-weather' ),
		'auto'             => __( 'Auto', 'datatiles-weather' ),
		'info'             => __( 'About this layer', 'datatiles-weather' ),
		'close'            => __( 'Close', 'datatiles-weather' ),
		'zoomIn'           => __( 'Zoom in', 'datatiles-weather' ),
		'zoomOut'          => __( 'Zoom out', 'datatiles-weather' ),
		'fullscreen'       => __( 'Full screen', 'datatiles-weather' ),
		'exitFullscreen'   => __( 'Exit full screen', 'datatiles-weather' ),
		'stations'         => __( 'Stations', 'datatiles-weather' ),
		'observed'         => __( 'Observed', 'datatiles-weather' ),
		'noObservation'    => __( 'No observation near this time', 'datatiles-weather' ),
		'stationHistory'   => __( 'Station history', 'datatiles-weather' ),
		'stationsFailed'   => __( 'Station observations could not be loaded', 'datatiles-weather' ),
		'latest'           => __( 'Latest', 'datatiles-weather' ),
		'model'            => __( 'Domain', 'datatiles-weather' ),
		'timeline'         => __( 'Forecast time', 'datatiles-weather' ),
		'unit'             => __( 'Change unit', 'datatiles-weather' ),
		'noData'           => __( 'No data at this location', 'datatiles-weather' ),
		'notice'           => __( 'Uncertified numerical model output. Not for navigation.', 'datatiles-weather' ),
		'source'           => __( 'Source', 'datatiles-weather' ),
		'storedUnit'       => __( 'Stored unit', 'datatiles-weather' ),
		'serverDerivation' => __( 'Server derivation', 'datatiles-weather' ),
		'clientPortrayal'  => __( 'Client portrayal', 'datatiles-weather' ),
		'hintWheel'        => __( 'Use Ctrl + scroll to zoom the map', 'datatiles-weather' ),
		'hintWheelMac'     => __( 'Use ⌘ + scroll to zoom the map', 'datatiles-weather' ),
		'hintTouch'        => __( 'Use two fingers to move the map', 'datatiles-weather' ),
		'pointForecast'    => __( 'Point forecast', 'datatiles-weather' ),
		'from'             => __( 'from', 'datatiles-weather' ),
		'map'              => __( 'Interactive weather map', 'datatiles-weather' ),
		'tileError'        => __( 'Some tiles failed to load', 'datatiles-weather' ),
	);
}

/**
 * Render one map container and enqueue its assets.
 *
 * @param array<string,mixed> $a        Instance attributes.
 * @param bool                $is_block Whether called from the block.
 */
function render_map( array $a, bool $is_block ): string {
	$s = get_settings();
	if ( '' === $s['server_url'] ) {
		if ( current_user_can( 'manage_options' ) ) {
			return '<p class="dtw-unconfigured">' . esc_html__( 'DataTiles Weather: configure the DataTiles server URL under Settings → DataTiles Weather.', 'datatiles-weather' ) . '</p>';
		}
		return '';
	}
	wp_enqueue_style( STYLE );
	wp_enqueue_script_module( MODULE_ID );

	$height = clean_height( $a['height'] ?? '' );
	$height = height_css( '' !== $height ? $height : ( '' !== clean_height( $s['height'] ) ? clean_height( $s['height'] ) : '620' ) );
	$cfg    = build_config( $a );
	$config = wp_json_encode( $cfg, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE );
	$aspect = clean_aspect( $a['aspect'] ?? '' );
	$aspect = '' !== $aspect ? $aspect : $s['aspect'];
	$attrs  = array(
		'class'           => 'dtw-root',
		'style'           => '--dtw-height:' . $height . ( '' !== $aspect ? ';--dtw-aspect:' . $aspect : '' ),
		'data-dtw-config' => $config,
	);
	if ( '' !== $aspect ) {
		$attrs['data-dtw-aspect'] = $aspect;
	}
	if ( in_array( $cfg['appearance']['theme'], array( 'light', 'dark' ), true ) ) {
		// A fixed preset is applied before the module loads to avoid a flash of the other theme.
		$attrs['data-dtw-theme'] = $cfg['appearance']['theme'];
	}
	$wrapper = $is_block && function_exists( 'get_block_wrapper_attributes' )
		? get_block_wrapper_attributes( $attrs )
		: implode( ' ', array_map( static fn( $k, $v ) => $k . '="' . esc_attr( $v ) . '"', array_keys( $attrs ), $attrs ) );

	$fallback = esc_html__( 'This interactive weather map needs JavaScript. Uncertified numerical model output. Not for navigation.', 'datatiles-weather' );
	return '<div ' . $wrapper . '><noscript>' . $fallback . '</noscript></div>';
}
