<?php
/**
 * Demo page: a page with the default demonstrator, created on request by an administrator.
 *
 * The page holds ordinary block markup (a full-width DataTiles Weather Map
 * block that follows the site settings, and a short guide), so it can be
 * edited, published or deleted like any other page. It is created as a draft
 * unless the administrator chooses to publish it, and is never removed by the
 * plugin, including on uninstall.
 *
 * @package DataTilesWeather
 */

namespace DataTiles\Weather;

defined( 'ABSPATH' ) || exit;

const DEMO_OPTION = 'datatiles_weather_demo_page';
const DEMO_ACTION = 'datatiles_weather_create_demo';

/**
 * Block markup of the demo page.
 */
function demo_page_content(): string {
	$p  = static fn( string $text ): string => "<!-- wp:paragraph -->\n<p>" . esc_html( $text ) . "</p>\n<!-- /wp:paragraph -->\n\n";
	$h  = static fn( string $text ): string => "<!-- wp:heading -->\n<h2 class=\"wp-block-heading\">" . esc_html( $text ) . "</h2>\n<!-- /wp:heading -->\n\n";
	$li = static fn( string $text ): string => "<!-- wp:list-item -->\n<li>" . esc_html( $text ) . "</li>\n<!-- /wp:list-item -->\n";
	$items = array(
		__( 'Choose a quantity in the layer menu: wind, temperature, pressure, humidity, clouds and rain, waves, currents, sea temperature, salinity, sea level and water quality, as provided by the server.', 'datatiles-weather' ),
		__( 'Move along the forecast timeline, or press play to animate it.', 'datatiles-weather' ),
		__( 'Click the map to read the stored value at that point and its forecast over time.', 'datatiles-weather' ),
		__( 'Zoom in: finer nested model domains replace coarser ones where they have data.', 'datatiles-weather' ),
		__( 'Switch units in the legend, and open “About this layer” for the source, variables, algorithms and coordinate reference systems.', 'datatiles-weather' ),
		__( 'Where weather stations are enabled, click a station marker to compare observations with the model.', 'datatiles-weather' ),
		__( 'Use the full-screen button to fill the screen.', 'datatiles-weather' ),
	);
	$block = array(
		'layer'  => 'wind',
		'height' => '75vh',
		'align'  => 'full',
	);
	return $p( __( 'This interactive map is drawn in your browser from numeric model output: every colour, arrow, isoline and animation is computed on your device from the stored values, not from pre-rendered images.', 'datatiles-weather' ) )
		. '<!-- wp:datatiles/weather-map ' . wp_json_encode( $block, JSON_UNESCAPED_SLASHES ) . " /-->\n\n"
		. $h( __( 'How to explore the map', 'datatiles-weather' ) )
		. "<!-- wp:list -->\n<ul class=\"wp-block-list\">" . implode( '', array_map( $li, $items ) ) . "</ul>\n<!-- /wp:list -->\n\n"
		. $h( __( 'About the data', 'datatiles-weather' ) )
		. $p( __( 'The map shows uncertified numerical model output. It must not be used for navigation or as a substitute for official forecasts, warnings or charts.', 'datatiles-weather' ) );
}

/**
 * The demo page created earlier, if it still exists outside the trash.
 */
function demo_page(): ?\WP_Post {
	$id   = (int) get_option( DEMO_OPTION, 0 );
	$post = $id > 0 ? get_post( $id ) : null;
	return ( $post instanceof \WP_Post && 'page' === $post->post_type && 'trash' !== $post->post_status ) ? $post : null;
}

/**
 * Create the demo page (admin-post handler), then return to the settings page.
 */
function handle_create_demo(): void {
	if ( ! current_user_can( 'manage_options' ) || ! current_user_can( 'publish_pages' ) ) {
		wp_die( esc_html__( 'You are not allowed to create the demo page.', 'datatiles-weather' ), '', array( 'response' => 403 ) );
	}
	check_admin_referer( DEMO_ACTION );
	$status = isset( $_POST['dtw_demo_status'] ) && 'publish' === $_POST['dtw_demo_status'] ? 'publish' : 'draft';
	$id     = wp_insert_post(
		array(
			'post_type'      => 'page',
			'post_status'    => $status,
			'post_title'     => __( 'Weather map demo', 'datatiles-weather' ),
			'post_content'   => demo_page_content(),
			'comment_status' => 'closed',
			'ping_status'    => 'closed',
		),
		true
	);
	$args = array( 'page' => 'datatiles-weather' );
	if ( is_wp_error( $id ) ) {
		$args['dtw_demo'] = 'failed';
	} else {
		update_option( DEMO_OPTION, (int) $id, false );
		$args['dtw_demo'] = 'created';
	}
	wp_safe_redirect( add_query_arg( $args, admin_url( 'options-general.php' ) ) );
	exit;
}

/**
 * Settings-page section: create the demo page, or link to the existing one.
 */
function render_demo_section( array $s ): void {
	$page   = demo_page();
	$notice = isset( $_GET['dtw_demo'] ) ? sanitize_key( wp_unslash( $_GET['dtw_demo'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- display-only status flag.
	?>
	<h2 id="dtw-demo"><?php esc_html_e( 'Demo page', 'datatiles-weather' ); ?></h2>
	<?php if ( 'created' === $notice && $page ) : ?>
		<div class="notice notice-success inline"><p><?php esc_html_e( 'The demo page was created.', 'datatiles-weather' ); ?></p></div>
	<?php elseif ( 'failed' === $notice ) : ?>
		<div class="notice notice-error inline"><p><?php esc_html_e( 'The demo page could not be created.', 'datatiles-weather' ); ?></p></div>
	<?php endif; ?>
	<p><?php esc_html_e( 'Create a page with the default demonstrator: a full-width map (wind layer, 75% of the window height, the initial view and options set on this page) with a short guide to its features and the non-navigation notice. It is an ordinary page that you can edit or delete.', 'datatiles-weather' ); ?></p>
	<?php if ( '' === $s['server_url'] ) : ?>
		<p><em><?php esc_html_e( 'Configure and save the DataTiles server URL first, otherwise visitors will see no map.', 'datatiles-weather' ); ?></em></p>
	<?php endif; ?>
	<?php if ( $page ) : ?>
		<p>
			<?php
			printf(
				/* translators: 1: page title, 2: post status label. */
				esc_html__( 'Demo page: “%1$s” (%2$s).', 'datatiles-weather' ),
				esc_html( get_the_title( $page ) ),
				esc_html( (string) get_post_status_object( $page->post_status )?->label )
			);
			?>
			<a href="<?php echo esc_url( (string) get_permalink( $page ) ); ?>"><?php echo esc_html( 'publish' === $page->post_status ? __( 'View', 'datatiles-weather' ) : __( 'Preview', 'datatiles-weather' ) ); ?></a>
			| <a href="<?php echo esc_url( (string) get_edit_post_link( $page ) ); ?>"><?php esc_html_e( 'Edit', 'datatiles-weather' ); ?></a>
		</p>
	<?php endif; ?>
	<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
		<input type="hidden" name="action" value="<?php echo esc_attr( DEMO_ACTION ); ?>">
		<?php wp_nonce_field( DEMO_ACTION ); ?>
		<p>
			<label><input type="radio" name="dtw_demo_status" value="draft" checked> <?php esc_html_e( 'Draft (preview before publishing)', 'datatiles-weather' ); ?></label><br>
			<label><input type="radio" name="dtw_demo_status" value="publish"> <?php esc_html_e( 'Published', 'datatiles-weather' ); ?></label>
		</p>
		<?php submit_button( $page ? __( 'Create another demo page', 'datatiles-weather' ) : __( 'Create demo page', 'datatiles-weather' ), 'secondary', 'submit', false ); ?>
	</form>
	<?php
}
