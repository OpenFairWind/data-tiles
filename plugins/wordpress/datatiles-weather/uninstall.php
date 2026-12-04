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
