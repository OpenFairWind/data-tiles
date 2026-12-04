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
function sanitize_settings( $input ): array {
	$input    = is_array( $input ) ? wp_unslash( $input ) : array();
	$previous = get_settings();
	$out      = default_settings();

	$server = trim( (string) ( $input['server_url'] ?? '' ) );
	if ( '' === $server ) {
		$out['server_url'] = '';
	} elseif ( preg_match( '#^https?://#i', $server ) && wp_http_validate_url( $server ) ) {
		$out['server_url'] = untrailingslashit( esc_url_raw( $server, array( 'http', 'https' ) ) );
	} else {
		add_settings_error( OPTION, 'server_url', __( 'The DataTiles server URL must be an absolute http(s) URL.', 'datatiles-weather' ) );
		$out['server_url'] = $previous['server_url'];
	}

	$out['title']          = clean_text( $input['title'] ?? $out['title'] );
	$out['default_layer']  = preg_match( TOKEN_PATTERN, (string) ( $input['default_layer'] ?? '' ) ) ? (string) $input['default_layer'] : 'wind';
	$domain                = trim( (string) ( $input['default_domain'] ?? '' ) );
	$out['default_domain'] = '' === $domain || preg_match( TOKEN_PATTERN, $domain ) ? $domain : '';

	$out['center_lat']       = bounded_float( $input['center_lat'] ?? null, -85.0, 85.0, $out['center_lat'] );
	$out['center_lon']       = bounded_float( $input['center_lon'] ?? null, -180.0, 180.0, $out['center_lon'] );
	$out['zoom']             = bounded_float( $input['zoom'] ?? null, 2.0, 11.0, $out['zoom'] );
	$out['height']           = (int) bounded_float( $input['height'] ?? null, 320, 2000, $out['height'] );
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
	$mixed_content = '' !== $s['server_url'] && str_starts_with( $s['server_url'], 'http://' ) && is_ssl();
	?>
	<div class="wrap">
		<h1><?php esc_html_e( 'DataTiles Weather Explorer', 'datatiles-weather' ); ?></h1>
		<p><?php esc_html_e( 'Maps are rendered in visitors\' browsers from numeric DNT1 tiles of a DataTiles server (version 1.3 or later with direct NetCDF delivery). The server is never asked for image tiles. Insert a map with the “DataTiles Weather Map” block or the [datatiles_weather] shortcode.', 'datatiles-weather' ); ?></p>
		<?php if ( $mixed_content ) : ?>
			<div class="notice notice-warning inline"><p><?php esc_html_e( 'This site uses HTTPS but the DataTiles server URL uses HTTP: browsers will block its tiles as mixed content. Serve the DataTiles server over HTTPS.', 'datatiles-weather' ); ?></p></div>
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
					<th scope="row"><label for="dtw-domain"><?php esc_html_e( 'Default model domain', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-domain" class="small-text" type="text" name="<?php echo esc_attr( $name( 'default_domain' ) ); ?>" value="<?php echo esc_attr( $s['default_domain'] ); ?>" placeholder="d01">
					<p class="description"><?php esc_html_e( 'Leave empty to use the first domain declared by the server.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-days"><?php esc_html_e( 'Timeline days', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-days" class="small-text" type="number" min="1" max="31" name="<?php echo esc_attr( $name( 'max_days' ) ); ?>" value="<?php echo esc_attr( (string) $s['max_days'] ); ?>">
					<p class="description"><?php esc_html_e( 'Archive days listed on the timeline, starting today (UTC) when the archive reaches today, otherwise ending at the most recent archived day.', 'datatiles-weather' ); ?></p></td>
				</tr>
				<tr>
					<th scope="row"><label for="dtw-dz"><?php esc_html_e( 'Maximum data zoom', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-dz" class="small-text" type="number" min="0" max="12" name="<?php echo esc_attr( $name( 'max_data_zoom' ) ); ?>" value="<?php echo esc_attr( (string) $s['max_data_zoom'] ); ?>">
					<p class="description"><?php esc_html_e( 'Deepest WebMercatorQuad level requested; deeper map zooms enlarge these numeric tiles. Choose a level near the model\'s native resolution.', 'datatiles-weather' ); ?></p></td>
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
						<?php foreach ( catalogue() as $layer ) : ?>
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
					<th scope="row"><label for="dtw-height"><?php esc_html_e( 'Height (px)', 'datatiles-weather' ); ?></label></th>
					<td><input id="dtw-height" class="small-text" type="number" min="320" max="2000" name="<?php echo esc_attr( $name( 'height' ) ); ?>" value="<?php echo esc_attr( (string) $s['height'] ); ?>"></td>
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
		<p><strong><?php esc_html_e( 'Uncertified numerical model output. Not for navigation.', 'datatiles-weather' ); ?></strong></p>
	</div>
	<?php
}
