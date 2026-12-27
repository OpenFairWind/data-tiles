<?php
/**
 * Administrator settings (Settings → DataTiles Weather).
 *
 * @package DataTiles\Weather
 */

namespace DataTiles\Weather;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Default settings. No DataTiles server is assumed: the administrator must
 * configure one before a map can load data.
 *
 * @return array<string,mixed>
 */
function default_settings(): array {
	return array(
		'server_url'          => '',
		'api_key'             => '',
		'relay'               => false,
		'title'               => 'DataTiles Weather',
		'default_layer'       => 'wind',
		'default_domain'      => '',
		'center_lat'          => 40.8,
		'center_lon'          => 14.25,
		'zoom'                => 5,
		'height'              => 620,
		'max_data_zoom'       => 7,
		'max_days'            => 7,
		'opacity'             => 0.85,
		'particles'           => true,
		'basemap_enabled'     => true,
		'basemap_url'         => 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
		'basemap_attribution' => '© OpenStreetMap contributors',
		'basemap_max_zoom'    => 19,
		'attribution'         => '',
		'catalogue_json'      => '',
		'interpolate'         => true,
		'theme'               => 'auto',
		'accent'              => '',
		'accent_text'         => '',
		'radius'              => '',
		'font'                => '',
		'panel_opacity'       => '',
		'ui_scale'            => '',
		'aspect'              => '',
		'basemap_blend'       => true,
		'hidden_controls'     => array(),
		'dark_selectors'      => '',
		'light_selectors'     => '',
		'fullscreen_mode'     => 'screen',
		'stations_enabled'    => false,
		'stations_url'        => 'https://network.meteo.uniparthenope.it',
		'stations_mode'       => 'realtime',
		'stations_refresh'    => 120,
		'stations_window'     => '24h',
		'stations_variable'   => 'auto',
		'stations_include'    => '',
		'stations_attribution' => 'Observations: meteo@uniparthenope sensor network',
	);
}

/** Station display modes: latest observations, or observations at the forecast timeline's time. */
const STATION_MODES = array( 'realtime', 'timeline' );

/** Quantities a station marker may label; "auto" follows the active layer. */
const STATION_VARIABLES = array( 'auto', 'temperature', 'wind', 'pressure', 'humidity', 'rain_rate' );

/** Theme modes understood by the browser module. */
const THEMES = array( 'auto', 'system', 'light', 'dark' );

/** Interface controls an administrator may hide. */
const CONTROLS = array( 'title', 'layers', 'model', 'legend', 'timeline', 'zoom', 'info', 'fullscreen' );

/**
 * A CSS colour #rrggbb, or '' when invalid.
 *
 * @param mixed $value Input.
 */
function clean_color( $value ): string {
	$value = trim( (string) $value );
	return preg_match( '/^#[0-9a-fA-F]{6}$/', $value ) ? strtolower( $value ) : '';
}

/**
 * A CSS font-family list restricted to names, quotes, commas, spaces and hyphens.
 *
 * @param mixed $value Input.
 */
function clean_font( $value ): string {
	$value = trim( (string) $value );
	return preg_match( '/^[A-Za-z0-9 ,"\'_-]{1,200}$/', $value ) ? $value : '';
}

/**
 * A map height token: pixels (240–2000, as a number) or a share of the browser
 * window height ("20vh"–"100vh"). Returns '' for anything else.
 *
 * @param mixed $value Input.
 */
function clean_height( $value ): string {
	$value = strtolower( str_replace( ' ', '', (string) $value ) );
	if ( preg_match( '/^(\d{1,3})vh$/', $value, $m ) ) {
		return max( 20, min( 100, (int) $m[1] ) ) . 'vh';
	}
	if ( is_numeric( $value ) && is_finite( (float) $value ) ) {
		return (string) (int) max( 240, min( 2000, (float) $value ) );
	}
	return '';
}

/**
 * CSS length for a height token: pixels, or dynamic viewport units so that
 * mobile browser toolbars are taken into account.
 *
 * @param string $token Token from clean_height().
 */
function height_css( string $token ): string {
	return str_ends_with( $token, 'vh' ) ? substr( $token, 0, -2 ) . 'dvh' : $token . 'px';
}

/**
 * An aspect ratio "W/H" with positive integers, or ''.
 *
 * @param mixed $value Input.
 */
function clean_aspect( $value ): string {
	$value = str_replace( ' ', '', (string) $value );
	return preg_match( '/^([1-9]\d{0,2})[\/:]([1-9]\d{0,2})$/', $value, $m ) ? $m[1] . '/' . $m[2] : '';
}

/**
 * Portal theme selectors, one per line; markup and CSS block characters removed.
 *
 * @param mixed $value Input.
 */
function clean_selectors( $value ): string {
	$lines = preg_split( '/\R/', (string) $value );
	$out   = array();
	foreach ( $lines as $line ) {
		$line = trim( $line );
		if ( '' !== $line && strlen( $line ) <= 200 && ! preg_match( '/[<>{};@\\\\]/', $line ) ) {
			$out[] = $line;
		}
	}
	return implode( "\n", array_slice( array_unique( $out ), 0, 32 ) );
}

/**
 * Station identifiers, one per line; invalid tokens are dropped.
 *
 * @param mixed $value Input.
 */
function clean_station_list( $value ): string {
	$ids = array();
	foreach ( preg_split( '/[\s,]+/', (string) $value ) as $id ) {
		if ( '' !== $id && preg_match( TOKEN_PATTERN, $id ) ) {
			$ids[] = $id;
		}
	}
	return implode( "\n", array_slice( array_values( array_unique( $ids ) ), 0, STATION_MAX ) );
}

/**
 * Browser appearance configuration from settings.
 *
 * @param array<string,mixed> $s Settings.
 * @return array<string,mixed>
 */
function appearance_config( array $s ): array {
	$lines    = static fn( string $v ): array => '' === $v ? array() : explode( "\n", $v );
	$controls = array();
	foreach ( CONTROLS as $control ) {
		$controls[ $control ] = ! in_array( $control, (array) $s['hidden_controls'], true );
	}
	return array(
		'theme'          => $s['theme'],
		'accent'         => '' !== $s['accent'] ? $s['accent'] : null,
		'accentText'     => '' !== $s['accent_text'] ? $s['accent_text'] : null,
		'radius'         => '' === $s['radius'] ? null : (float) $s['radius'],
		'font'           => '' !== $s['font'] ? $s['font'] : null,
		'panelOpacity'   => '' === $s['panel_opacity'] ? null : (float) $s['panel_opacity'],
		'scale'          => '' === $s['ui_scale'] ? null : (float) $s['ui_scale'],
		'basemapBlend'   => (bool) $s['basemap_blend'],
		'darkSelectors'  => $lines( $s['dark_selectors'] ),
		'lightSelectors' => $lines( $s['light_selectors'] ),
		'controls'       => $controls,
	);
}

/**
 * Stored settings merged over defaults.
 *
 * @return array<string,mixed>
 */
function get_settings(): array {
	$stored = get_option( OPTION, array() );
	return array_merge( default_settings(), is_array( $stored ) ? $stored : array() );
}

/**
 * Register the option and its sanitiser.
 */
function register_settings(): void {
	register_setting(
		'datatiles_weather',
		OPTION,
		array(
			'type'              => 'object',
			'sanitize_callback' => __NAMESPACE__ . '\sanitize_settings',
			'default'           => default_settings(),
			'show_in_rest'      => false,
		)
	);
}

/**
 * Validate and normalise submitted settings.
 *
 * @param mixed $input Submitted values.
 * @return array<string,mixed>
 */
/**
 * A DataTiles server base URL: absolute http(s), a host name or IP address,
 * any port (servers often listen on ports such as 8300), an optional path, and
 * no credentials, query or fragment. wp_http_validate_url() is not used: it
 * admits only ports 80, 443 and 8080, which suits requests made by WordPress
 * itself, whereas without the relay the browser contacts this server.
 *
 * @param string $url Input.
 * @return string|null Normalised URL without trailing slash, or null if invalid.
 */
function clean_server_url( string $url ): ?string {
	$url   = trim( $url );
	$parts = wp_parse_url( $url );
	if ( ! is_array( $parts ) || ! isset( $parts['scheme'], $parts['host'] ) || ! in_array( strtolower( $parts['scheme'] ), array( 'http', 'https' ), true ) ) {
		return null;
	}
	if ( isset( $parts['user'] ) || isset( $parts['pass'] ) || isset( $parts['query'] ) || isset( $parts['fragment'] ) || preg_match( '/[\s<>"\'`\\\\]/', $url ) ) {
		return null;
	}
	$host = strtolower( $parts['host'] );
	$ipv6 = str_starts_with( $host, '[' ) && filter_var( trim( $host, '[]' ), FILTER_VALIDATE_IP, FILTER_FLAG_IPV6 );
	if ( ! $ipv6 && ! filter_var( $host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 ) && ! preg_match( '/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/', $host ) ) {
		return null;
	}
	if ( isset( $parts['port'] ) && ( $parts['port'] < 1 || $parts['port'] > 65535 ) ) {
		return null;
	}
	$path = $parts['path'] ?? '';
	if ( '' !== $path && ! preg_match( '#^(/[A-Za-z0-9._~%!$&()*+,;=:@-]*)+$#', $path ) ) {
		return null;
	}
	$port = isset( $parts['port'] ) ? ':' . $parts['port'] : '';
	return strtolower( $parts['scheme'] ) . '://' . $host . $port . rtrim( $path, '/' );
}

function sanitize_settings( $input ): array {
	$input    = is_array( $input ) ? wp_unslash( $input ) : array();
	$previous = get_settings();
	$out      = default_settings();

	$server = trim( (string) ( $input['server_url'] ?? '' ) );
	if ( '' === $server ) {
		$out['server_url'] = '';
	} elseif ( null !== clean_server_url( $server ) ) {
		$out['server_url'] = clean_server_url( $server );
	} else {
		add_settings_error( OPTION, 'server_url', __( 'The DataTiles server URL must be an absolute http(s) URL.', 'datatiles-weather' ) );
		$out['server_url'] = $previous['server_url'];
	}

	// A DataTiles Portal key (dtk_ + URL-safe base64). Browsers receive it, so the
	// portal binds it to this site's origin; an empty value sends no key.
	$key = trim( (string) ( $input['api_key'] ?? '' ) );
	if ( '' === $key || preg_match( '/^dtk_[A-Za-z0-9_-]{16,128}$/', $key ) ) {
		$out['api_key'] = $key;
	} else {
		add_settings_error( OPTION, 'api_key', __( 'The API key must be a DataTiles Portal key starting with dtk_.', 'datatiles-weather' ) );
		$out['api_key'] = $previous['api_key'];
	}

	$out['relay'] = ! empty( $input['relay'] );

	$out['title']          = clean_text( $input['title'] ?? $out['title'] );
	$out['default_layer']  = preg_match( TOKEN_PATTERN, (string) ( $input['default_layer'] ?? '' ) ) ? (string) $input['default_layer'] : 'wind';
	$domain                = trim( (string) ( $input['default_domain'] ?? '' ) );
	$out['default_domain'] = '' === $domain || preg_match( TOKEN_PATTERN, $domain ) ? $domain : '';

	$out['center_lat']       = bounded_float( $input['center_lat'] ?? null, -85.0, 85.0, $out['center_lat'] );
	$out['center_lon']       = bounded_float( $input['center_lon'] ?? null, -180.0, 180.0, $out['center_lon'] );
	$out['zoom']             = bounded_float( $input['zoom'] ?? null, 2.0, 11.0, $out['zoom'] );
	$height                  = clean_height( $input['height'] ?? '' );
	$out['height']           = '' !== $height ? $height : (string) $out['height'];
	$out['max_data_zoom']    = (int) bounded_float( $input['max_data_zoom'] ?? null, 0, 12, $out['max_data_zoom'] );
	$out['max_days']         = (int) bounded_float( $input['max_days'] ?? null, 1, 31, $out['max_days'] );
	$out['opacity']          = bounded_float( $input['opacity'] ?? null, 0.1, 1.0, $out['opacity'] );
	$out['particles']        = ! empty( $input['particles'] );
	$out['basemap_enabled']  = ! empty( $input['basemap_enabled'] );
	$out['basemap_max_zoom'] = (int) bounded_float( $input['basemap_max_zoom'] ?? null, 0, 22, $out['basemap_max_zoom'] );

	$basemap = trim( (string) ( $input['basemap_url'] ?? '' ) );
	if ( '' === $basemap || ( str_starts_with( $basemap, 'https://' ) && str_contains( $basemap, '{z}' ) && str_contains( $basemap, '{x}' ) && str_contains( $basemap, '{y}' ) ) ) {
		$out['basemap_url'] = $basemap;
	} else {
		add_settings_error( OPTION, 'basemap_url', __( 'The basemap URL must be an https template containing {z}, {x} and {y}.', 'datatiles-weather' ) );
		$out['basemap_url'] = $previous['basemap_url'];
	}
	$out['basemap_attribution'] = clean_text( $input['basemap_attribution'] ?? '' );
	$out['attribution']         = clean_text( $input['attribution'] ?? '' );

	$catalogue = trim( (string) ( $input['catalogue_json'] ?? '' ) );
	if ( '' !== $catalogue ) {
		$result = validate_catalogue( $catalogue );
		if ( is_string( $result ) ) {
			/* translators: %s: validation message. */
			add_settings_error( OPTION, 'catalogue_json', sprintf( __( 'Layer catalogue rejected: %s', 'datatiles-weather' ), $result ) );
			$catalogue = $previous['catalogue_json'];
		}
	}
	$out['catalogue_json'] = $catalogue;

	$out['interpolate']   = ! empty( $input['interpolate'] );
	$out['basemap_blend'] = ! empty( $input['basemap_blend'] );
	$out['theme']         = in_array( $input['theme'] ?? '', THEMES, true ) ? $input['theme'] : 'auto';
	$out['accent']        = clean_color( $input['accent'] ?? '' );
	$out['accent_text']   = clean_color( $input['accent_text'] ?? '' );
	$out['font']          = clean_font( $input['font'] ?? '' );
	$out['aspect']        = clean_aspect( $input['aspect'] ?? '' );
	$optional             = static fn( $v, float $min, float $max ) => ( '' === trim( (string) $v ) || ! is_numeric( $v ) ) ? '' : bounded_float( $v, $min, $max, $min );
	$out['radius']        = $optional( $input['radius'] ?? '', 0, 24 );
	$out['panel_opacity'] = $optional( $input['panel_opacity'] ?? '', 0.3, 1 );
	$out['ui_scale']      = $optional( $input['ui_scale'] ?? '', 0.8, 1.4 );
	$hidden               = is_array( $input['hidden_controls'] ?? null ) ? array_map( 'strval', $input['hidden_controls'] ) : array();
	$out['hidden_controls'] = array_values( array_intersect( CONTROLS, $hidden ) );
	$out['dark_selectors']  = clean_selectors( $input['dark_selectors'] ?? '' );
	$out['light_selectors'] = clean_selectors( $input['light_selectors'] ?? '' );
	$out['fullscreen_mode'] = 'window' === ( $input['fullscreen_mode'] ?? '' ) ? 'window' : 'screen';

	$out['stations_enabled'] = ! empty( $input['stations_enabled'] );
	$stations_url            = untrailingslashit( trim( (string) ( $input['stations_url'] ?? '' ) ) );
	if ( '' === $stations_url || ( str_starts_with( $stations_url, 'https://' ) && wp_http_validate_url( $stations_url ) ) ) {
		$out['stations_url'] = $stations_url;
	} else {
		add_settings_error( OPTION, 'stations_url', __( 'The sensor-network portal URL must be an absolute https URL.', 'datatiles-weather' ) );
		$out['stations_url'] = $previous['stations_url'];
	}
	$out['stations_mode']        = in_array( $input['stations_mode'] ?? '', STATION_MODES, true ) ? $input['stations_mode'] : 'realtime';
	$out['stations_refresh']     = (int) bounded_float( $input['stations_refresh'] ?? null, 60, 3600, 120 );
	$out['stations_window']      = in_array( $input['stations_window'] ?? '', STATION_WINDOWS, true ) ? $input['stations_window'] : '24h';
	$out['stations_variable']    = in_array( $input['stations_variable'] ?? '', STATION_VARIABLES, true ) ? $input['stations_variable'] : 'auto';
	$out['stations_include']     = clean_station_list( $input['stations_include'] ?? '' );
	$out['stations_attribution'] = clean_text( $input['stations_attribution'] ?? '' );
	return $out;
}

/**
 * Clamp a numeric input or fall back.
 *
 * @param mixed     $value    Input.
 * @param float|int $min      Minimum.
 * @param float|int $max      Maximum.
 * @param float|int $fallback Value for non-numeric input.
 */
function bounded_float( $value, $min, $max, $fallback ): float {
	if ( ! is_numeric( $value ) || ! is_finite( (float) $value ) ) {
		return (float) $fallback;
	}
	return (float) max( $min, min( $max, (float) $value ) );
}

/**
 * Add the settings page.
 */
function add_settings_page(): void {
	add_options_page(
		__( 'DataTiles Weather', 'datatiles-weather' ),
		__( 'DataTiles Weather', 'datatiles-weather' ),
		'manage_options',
		'datatiles-weather',
		__NAMESPACE__ . '\render_settings_page'
	);
}

/**
 * Render the settings page.
 */
function render_settings_page(): void {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$s    = get_settings();
	$name = static fn( string $key ): string => OPTION . '[' . $key . ']';
	$mixed_content = '' !== $s['server_url'] && str_starts_with( $s['server_url'], 'http://' ) && is_ssl() && empty( $s['relay'] );
	?>
	<div class="wrap">
		<h1><?php esc_html_e( 'DataTiles Weather Explorer', 'datatiles-weather' ); ?></h1>
		<p><?php esc_html_e( 'Maps are rendered in visitors\' browsers from numeric DNT1 tiles of a DataTiles server (version 1.3 or later with direct NetCDF delivery). The server is never asked for image tiles. Insert a map with the “DataTiles Weather Map” block or the [datatiles_weather] shortcode.', 'datatiles-weather' ); ?></p>
		<?php if ( $mixed_content ) : ?>
			<div class="notice notice-warning inline"><p><?php esc_html_e( 'This site uses HTTPS but the DataTiles server URL uses HTTP: browsers will block its tiles as mixed content. Serve the DataTiles server over HTTPS, or enable “Relay through this site” below.', 'datatiles-weather' ); ?></p></div>
		<?php endif; ?>
		<form method="post" action="options.php">
			<?php settings_fields( 'datatiles_weather' ); ?>
			<h2><?php esc_html_e( 'Data source', 'datatiles-weather' ); ?></h2>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="dtw-server"><?php esc_html_e( 'DataTiles server URL', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-server" class="regular-text code" type="url" name="<?php echo esc_attr( $name( 'server_url' ) ); ?>" value="<?php echo esc_attr( $s['server_url'] ); ?>" placeholder="https://datatiles.example.org">
					<p class="description"><?php esc_html_e( 'Base URL of the DataTiles Online Delivery server. Its DATATILES_CORS_ORIGINS must allow this site\'s origin.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-key"><?php esc_html_e( 'API key', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-key" class="regular-text code" type="text" autocomplete="off" spellcheck="false" name="<?php echo esc_attr( $name( 'api_key' ) ); ?>" value="<?php echo esc_attr( $s['api_key'] ); ?>" placeholder="dtk_…">
					<p class="description"><?php esc_html_e( 'Optional key issued by a DataTiles Portal, sent in the X-API-Key header of every request. Request it for this site\'s origin: the portal refuses it on other sites. Without the relay, visitors\' browsers receive it; with the relay it stays on this server. Leave empty for anonymous access.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Relay through this site', 'datatiles-weather' ); ?></th>
					<td><label><input type="checkbox" name="<?php echo esc_attr( $name( 'relay' ) ); ?>" value="1" <?php checked( $s['relay'] ); ?>> <?php esc_html_e( 'Browsers request data from this site, which forwards the requests to the DataTiles server', 'datatiles-weather' ); ?></label>
					<p class="description"><?php esc_html_e( 'Use it when the DataTiles server is HTTP-only while this site uses HTTPS, when the server is not reachable from the Internet, or to keep the API key off public pages. Only discovery, frame listings and numeric tiles are forwarded, unchanged. Every tile then passes through this server, which adds load and latency; a page cache or CDN in front of the REST API reduces both. The server\'s DATATILES_CORS_ORIGINS setting is not needed.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-domain"><?php esc_html_e( 'Default model domain', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-domain" class="small-text" type="text" name="<?php echo esc_attr( $name( 'default_domain' ) ); ?>" value="<?php echo esc_attr( $s['default_domain'] ); ?>" placeholder="d01">
					<p class="description"><?php esc_html_e( 'Leave empty for automatic nesting: the coarsest domain everywhere, replaced by each finer domain where it has data once the map is zoomed beyond the coarser domain\'s native resolution. A domain id (for example d01) fixes the map to that domain.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Interpolation when zooming', 'datatiles-weather' ); ?></th>
					<td><label><input type="checkbox" name="<?php echo esc_attr( $name( 'interpolate' ) ); ?>" value="1" <?php checked( $s['interpolate'] ); ?>> <?php esc_html_e( 'Bilinearly interpolate stored values where a domain is enlarged beyond its native resolution (visitors can switch it off; categorical layers are never interpolated; point values always show the stored cell).', 'datatiles-weather' ); ?></label></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-days"><?php esc_html_e( 'Timeline days', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-days" class="small-text" type="number" min="1" max="31" name="<?php echo esc_attr( $name( 'max_days' ) ); ?>" value="<?php echo esc_attr( (string) $s['max_days'] ); ?>">
					<p class="description"><?php esc_html_e( 'Archive days listed on the timeline, starting today (UTC) when the archive reaches today, otherwise ending at the most recent archived day.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-dz"><?php esc_html_e( 'Default native zoom', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-dz" class="small-text" type="number" min="0" max="12" name="<?php echo esc_attr( $name( 'max_data_zoom' ) ); ?>" value="<?php echo esc_attr( (string) $s['max_data_zoom'] ); ?>">
					<p class="description"><?php esc_html_e( 'Native WebMercatorQuad level assumed for a server domain that the layer catalogue does not declare. Domains are never requested deeper than their native level; deeper map zooms enlarge (and optionally interpolate) their numeric tiles.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-attr"><?php esc_html_e( 'Data attribution and licence', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-attr" class="large-text" type="text" name="<?php echo esc_attr( $name( 'attribution' ) ); ?>" value="<?php echo esc_attr( $s['attribution'] ); ?>"></td>
				</tr>
			</table>

			<h2><?php esc_html_e( 'Map', 'datatiles-weather' ); ?></h2>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="dtw-title"><?php esc_html_e( 'Title', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-title" class="regular-text" type="text" name="<?php echo esc_attr( $name( 'title' ) ); ?>" value="<?php echo esc_attr( $s['title'] ); ?>"></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-layer"><?php esc_html_e( 'Default layer', 'datatiles-weather' ); ?></label></th>
					<td><select id="dtw-layer" name="<?php echo esc_attr( $name( 'default_layer' ) ); ?>">
						<?php foreach ( catalogue_layers() as $layer ) : ?>
							<option value="<?php echo esc_attr( $layer['id'] ); ?>" <?php selected( $s['default_layer'], $layer['id'] ); ?>><?php echo esc_html( $layer['label'] ); ?></option>
						<?php endforeach; ?>
					</select></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Initial view', 'datatiles-weather' ); ?></th>
					<td>
						<label><?php esc_html_e( 'Latitude', 'datatiles-weather' ); ?> <input class="small-text" type="number" step="any" min="-85" max="85" name="<?php echo esc_attr( $name( 'center_lat' ) ); ?>" value="<?php echo esc_attr( (string) $s['center_lat'] ); ?>"></label>
						<label><?php esc_html_e( 'Longitude', 'datatiles-weather' ); ?> <input class="small-text" type="number" step="any" min="-180" max="180" name="<?php echo esc_attr( $name( 'center_lon' ) ); ?>" value="<?php echo esc_attr( (string) $s['center_lon'] ); ?>"></label>
						<label><?php esc_html_e( 'Zoom', 'datatiles-weather' ); ?> <input class="small-text" type="number" step="0.5" min="2" max="11" name="<?php echo esc_attr( $name( 'zoom' ) ); ?>" value="<?php echo esc_attr( (string) $s['zoom'] ); ?>"></label>
					</td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-height"><?php esc_html_e( 'Height', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-height" class="small-text code" type="text" name="<?php echo esc_attr( $name( 'height' ) ); ?>" value="<?php echo esc_attr( (string) $s['height'] ); ?>">
					<p class="description"><?php esc_html_e( 'Pixels (240–2000, for example 620) or a share of the browser window height (20vh–100vh; 100vh fills the window).', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-fs"><?php esc_html_e( 'Full-screen button', 'datatiles-weather' ); ?></label></th>
					<td><select id="dtw-fs" name="<?php echo esc_attr( $name( 'fullscreen_mode' ) ); ?>">
						<option value="screen" <?php selected( $s['fullscreen_mode'], 'screen' ); ?>><?php esc_html_e( 'Whole screen (browser full-screen mode; whole window where unavailable)', 'datatiles-weather' ); ?></option>
						<option value="window" <?php selected( $s['fullscreen_mode'], 'window' ); ?>><?php esc_html_e( 'Whole browser window', 'datatiles-weather' ); ?></option>
					</select>
					<p class="description"><?php esc_html_e( 'Escape or the same button returns to the page. Hide the button under Appearance → Hidden controls.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-opacity"><?php esc_html_e( 'Field opacity', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-opacity" class="small-text" type="number" step="0.05" min="0.1" max="1" name="<?php echo esc_attr( $name( 'opacity' ) ); ?>" value="<?php echo esc_attr( (string) $s['opacity'] ); ?>"></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Wind particles', 'datatiles-weather' ); ?></th>
					<td><label><input type="checkbox" name="<?php echo esc_attr( $name( 'particles' ) ); ?>" value="1" <?php checked( $s['particles'] ); ?>> <?php esc_html_e( 'Animate particles on vector layers by default (disabled automatically for visitors who prefer reduced motion).', 'datatiles-weather' ); ?></label></td>
				</tr>
			</table>

			<h2><?php esc_html_e( 'Appearance', 'datatiles-weather' ); ?></h2>
			<p><?php esc_html_e( 'Empty fields keep the built-in style. Themes can also override the CSS custom properties --dtw-accent, --dtw-accent-fg, --dtw-radius, --dtw-font, --dtw-panel-alpha and --dtw-scale on .dtw.', 'datatiles-weather' ); ?></p>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="dtw-theme"><?php esc_html_e( 'Day/night theme', 'datatiles-weather' ); ?></label></th>
					<td><select id="dtw-theme" name="<?php echo esc_attr( $name( 'theme' ) ); ?>">
						<option value="auto" <?php selected( $s['theme'], 'auto' ); ?>><?php esc_html_e( 'Follow the portal (selectors, page background, then system)', 'datatiles-weather' ); ?></option>
						<option value="system" <?php selected( $s['theme'], 'system' ); ?>><?php esc_html_e( 'Follow the visitor\'s system setting', 'datatiles-weather' ); ?></option>
						<option value="light" <?php selected( $s['theme'], 'light' ); ?>><?php esc_html_e( 'Always light (day)', 'datatiles-weather' ); ?></option>
						<option value="dark" <?php selected( $s['theme'], 'dark' ); ?>><?php esc_html_e( 'Always dark (night)', 'datatiles-weather' ); ?></option>
					</select>
					<p class="description"><?php esc_html_e( 'Portal scripts can also call DataTilesWeather.setTheme("dark") or dispatch the document event datatiles-weather:theme with detail "light", "dark" or "auto".', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-dark-sel"><?php esc_html_e( 'Portal night selectors', 'datatiles-weather' ); ?></label></th>
					<td><textarea id="dtw-dark-sel" class="large-text code" rows="3" name="<?php echo esc_attr( $name( 'dark_selectors' ) ); ?>" placeholder="body.is-dark-theme"><?php echo esc_textarea( $s['dark_selectors'] ); ?></textarea>
					<p class="description"><?php esc_html_e( 'One CSS selector per line, matched against html, body or an ancestor of the map, that marks the portal\'s night preset. Empty uses common conventions (html.dark, [data-theme="dark"], body.is-dark-theme, …).', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-light-sel"><?php esc_html_e( 'Portal day selectors', 'datatiles-weather' ); ?></label></th>
					<td><textarea id="dtw-light-sel" class="large-text code" rows="2" name="<?php echo esc_attr( $name( 'light_selectors' ) ); ?>"><?php echo esc_textarea( $s['light_selectors'] ); ?></textarea></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Colours', 'datatiles-weather' ); ?></th>
					<td>
						<label><?php esc_html_e( 'Accent', 'datatiles-weather' ); ?> <input type="text" class="small-text code" placeholder="#ffd166" name="<?php echo esc_attr( $name( 'accent' ) ); ?>" value="<?php echo esc_attr( $s['accent'] ); ?>"></label>
						<label><?php esc_html_e( 'Text on accent', 'datatiles-weather' ); ?> <input type="text" class="small-text code" placeholder="#1b1b1b" name="<?php echo esc_attr( $name( 'accent_text' ) ); ?>" value="<?php echo esc_attr( $s['accent_text'] ); ?>"></label>
					</td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Panels', 'datatiles-weather' ); ?></th>
					<td>
						<label><?php esc_html_e( 'Corner radius (px)', 'datatiles-weather' ); ?> <input type="number" class="small-text" min="0" max="24" name="<?php echo esc_attr( $name( 'radius' ) ); ?>" value="<?php echo esc_attr( (string) $s['radius'] ); ?>"></label>
						<label><?php esc_html_e( 'Opacity', 'datatiles-weather' ); ?> <input type="number" class="small-text" step="0.05" min="0.3" max="1" name="<?php echo esc_attr( $name( 'panel_opacity' ) ); ?>" value="<?php echo esc_attr( (string) $s['panel_opacity'] ); ?>"></label>
						<label><?php esc_html_e( 'Interface scale', 'datatiles-weather' ); ?> <input type="number" class="small-text" step="0.05" min="0.8" max="1.4" name="<?php echo esc_attr( $name( 'ui_scale' ) ); ?>" value="<?php echo esc_attr( (string) $s['ui_scale'] ); ?>"></label>
					</td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-font"><?php esc_html_e( 'Font family', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-font" class="regular-text code" type="text" placeholder="inherit" name="<?php echo esc_attr( $name( 'font' ) ); ?>" value="<?php echo esc_attr( $s['font'] ); ?>">
					<p class="description"><?php esc_html_e( 'For example inherit to use the theme\'s font.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-aspect"><?php esc_html_e( 'Aspect ratio', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-aspect" class="small-text code" type="text" placeholder="16/9" name="<?php echo esc_attr( $name( 'aspect' ) ); ?>" value="<?php echo esc_attr( $s['aspect'] ); ?>">
					<p class="description"><?php esc_html_e( 'When set, the map height follows its width (for example 16/9) instead of the fixed height.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Hidden controls', 'datatiles-weather' ); ?></th>
					<td><?php foreach ( CONTROLS as $control ) : ?>
						<label style="margin-right:12px"><input type="checkbox" name="<?php echo esc_attr( $name( 'hidden_controls' ) ); ?>[]" value="<?php echo esc_attr( $control ); ?>" <?php checked( in_array( $control, (array) $s['hidden_controls'], true ) ); ?>> <?php echo esc_html( $control ); ?></label>
					<?php endforeach; ?>
					<p class="description"><?php esc_html_e( 'The non-navigation notice and attributions are always shown.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><?php esc_html_e( 'Basemap blending', 'datatiles-weather' ); ?></th>
					<td><label><input type="checkbox" name="<?php echo esc_attr( $name( 'basemap_blend' ) ); ?>" value="1" <?php checked( $s['basemap_blend'] ); ?>> <?php esc_html_e( 'Multiply a greyscale basemap over the field (otherwise a translucent overlay).', 'datatiles-weather' ); ?></label></td>
				</tr>
			</table>

			<h2><?php esc_html_e( 'Weather stations', 'datatiles-weather' ); ?></h2>
			<p><?php esc_html_e( 'Optional observations from a meteo@uniparthenope sensor-network portal, drawn as station markers over the model field. This WordPress site fetches the portal\'s public station snapshots and relays only weather quantities (temperature, humidity, pressure, wind, rain rate) to visitors, cached for one to fifteen minutes; visitors\' browsers do not contact the portal. Observations are point measurements, not DataTiles arrays, and are never blended into the model field.', 'datatiles-weather' ); ?></p>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><?php esc_html_e( 'Enable', 'datatiles-weather' ); ?></th>
					<td><label><input type="checkbox" name="<?php echo esc_attr( $name( 'stations_enabled' ) ); ?>" value="1" <?php checked( $s['stations_enabled'] ); ?>> <?php esc_html_e( 'Show weather-station observations', 'datatiles-weather' ); ?></label></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-url"><?php esc_html_e( 'Sensor-network portal URL', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-st-url" class="regular-text code" type="url" name="<?php echo esc_attr( $name( 'stations_url' ) ); ?>" value="<?php echo esc_attr( $s['stations_url'] ); ?>"></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-mode"><?php esc_html_e( 'Observation time', 'datatiles-weather' ); ?></label></th>
					<td><select id="dtw-st-mode" name="<?php echo esc_attr( $name( 'stations_mode' ) ); ?>">
						<option value="realtime" <?php selected( $s['stations_mode'], 'realtime' ); ?>><?php esc_html_e( 'Real time: latest observation, refreshed periodically', 'datatiles-weather' ); ?></option>
						<option value="timeline" <?php selected( $s['stations_mode'], 'timeline' ); ?>><?php esc_html_e( 'Historical: observation nearest the forecast time on the timeline (past week)', 'datatiles-weather' ); ?></option>
					</select></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-refresh"><?php esc_html_e( 'Real-time refresh (s)', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-st-refresh" class="small-text" type="number" min="60" max="3600" name="<?php echo esc_attr( $name( 'stations_refresh' ) ); ?>" value="<?php echo esc_attr( (string) $s['stations_refresh'] ); ?>"></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-window"><?php esc_html_e( 'Station history window', 'datatiles-weather' ); ?></label></th>
					<td><select id="dtw-st-window" name="<?php echo esc_attr( $name( 'stations_window' ) ); ?>">
						<?php foreach ( STATION_WINDOWS as $window ) : ?>
							<option value="<?php echo esc_attr( $window ); ?>" <?php selected( $s['stations_window'], $window ); ?>><?php echo esc_html( $window ); ?></option>
						<?php endforeach; ?>
					</select>
					<p class="description"><?php esc_html_e( 'Initial interval of the history chart shown when a station is selected; visitors can change it. The portal publishes at most the past week.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-var"><?php esc_html_e( 'Marker label', 'datatiles-weather' ); ?></label></th>
					<td><select id="dtw-st-var" name="<?php echo esc_attr( $name( 'stations_variable' ) ); ?>">
						<?php foreach ( STATION_VARIABLES as $variable ) : ?>
							<option value="<?php echo esc_attr( $variable ); ?>" <?php selected( $s['stations_variable'], $variable ); ?>><?php echo esc_html( 'auto' === $variable ? __( 'Follow the active layer', 'datatiles-weather' ) : $variable ); ?></option>
						<?php endforeach; ?>
					</select></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-ids"><?php esc_html_e( 'Stations', 'datatiles-weather' ); ?></label></th>
					<td><textarea id="dtw-st-ids" class="large-text code" rows="3" name="<?php echo esc_attr( $name( 'stations_include' ) ); ?>" placeholder="it.uniparthenope.meteo.ws1"><?php echo esc_textarea( $s['stations_include'] ); ?></textarea>
					<p class="description"><?php esc_html_e( 'Station identifiers, one per line. Empty uses the stations listed on the portal\'s home page; stations without a public dashboard are skipped.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-st-attr"><?php esc_html_e( 'Attribution', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-st-attr" class="regular-text" type="text" name="<?php echo esc_attr( $name( 'stations_attribution' ) ); ?>" value="<?php echo esc_attr( $s['stations_attribution'] ); ?>"></td>
				</tr>
			</table>

			<h2><?php esc_html_e( 'Context basemap', 'datatiles-weather' ); ?></h2>
			<p><?php esc_html_e( 'An optional third-party raster basemap supplies coastlines and place names. It is geographic context only, never DataTiles data. Respect the provider\'s usage policy.', 'datatiles-weather' ); ?></p>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><?php esc_html_e( 'Enable', 'datatiles-weather' ); ?></th>
					<td><label><input type="checkbox" name="<?php echo esc_attr( $name( 'basemap_enabled' ) ); ?>" value="1" <?php checked( $s['basemap_enabled'] ); ?>> <?php esc_html_e( 'Show the context basemap', 'datatiles-weather' ); ?></label></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-bm"><?php esc_html_e( 'Tile URL template', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-bm" class="large-text code" type="text" name="<?php echo esc_attr( $name( 'basemap_url' ) ); ?>" value="<?php echo esc_attr( $s['basemap_url'] ); ?>"></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-bma"><?php esc_html_e( 'Attribution', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-bma" class="regular-text" type="text" name="<?php echo esc_attr( $name( 'basemap_attribution' ) ); ?>" value="<?php echo esc_attr( $s['basemap_attribution'] ); ?>"></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-bmz"><?php esc_html_e( 'Maximum zoom', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-bmz" class="small-text" type="number" min="0" max="22" name="<?php echo esc_attr( $name( 'basemap_max_zoom' ) ); ?>" value="<?php echo esc_attr( (string) $s['basemap_max_zoom'] ); ?>"></td>
				</tr>
			</table>

			<h2><?php esc_html_e( 'Layer catalogue (advanced)', 'datatiles-weather' ); ?></h2>
			<p><?php esc_html_e( 'Optional JSON replacing the bundled catalogue (assets/catalogue.json). Each layer names a server product and variable(s) and a palette in the stored unit. Leave empty to use the bundled catalogue.', 'datatiles-weather' ); ?></p>
			<textarea class="large-text code" rows="10" name="<?php echo esc_attr( $name( 'catalogue_json' ) ); ?>"><?php echo esc_textarea( $s['catalogue_json'] ); ?></textarea>
			<?php submit_button(); ?>
		</form>
		<?php render_demo_section( $s ); ?>
		<p><strong><?php esc_html_e( 'Uncertified numerical model output. Not for navigation.', 'datatiles-weather' ); ?></strong></p>
	</div>
	<?php
}
