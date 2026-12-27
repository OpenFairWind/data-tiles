<?php
/**
 * Remove plugin settings on uninstall.
 *
 * @package DataTiles\Weather
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

delete_option( 'datatiles_weather_settings' );
// A demo page created on request is the site's content and is kept.
delete_option( 'datatiles_weather_demo_page' );
