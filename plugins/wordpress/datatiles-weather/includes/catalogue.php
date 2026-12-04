<?php
/**
 * Layer catalogue: loading and validation of client-side portrayal recipes.
 *
 * @package DataTiles\Weather
 */

namespace DataTiles\Weather;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const TOKEN_PATTERN = '/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/';
const COLOR_PATTERN = '/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/';
const ICONS         = array( 'wind', 'thermometer', 'gauge', 'droplet', 'cloud', 'rain', 'wave', 'layers' );

/**
 * The bundled default catalogue.
 *
 * @return array<int,array<string,mixed>>
 */
function default_catalogue(): array {
	static $layers = null;
	if ( null === $layers ) {
		$raw    = file_get_contents( PLUGIN_DIR . '/assets/catalogue.json' ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- local bundled file.
		$parsed = validate_catalogue( false === $raw ? '' : $raw );
		$layers = is_array( $parsed ) ? $parsed : array();
	}
	return $layers;
}

/**
 * The effective catalogue: an administrator override when valid, else the default.
 *
 * @return array<int,array<string,mixed>>
 */
function catalogue(): array {
	$override = get_settings()['catalogue_json'];
	if ( '' !== $override ) {
		$parsed = validate_catalogue( $override );
		if ( is_array( $parsed ) ) {
			return $parsed;
		}
	}
	return default_catalogue();
}

/**
 * Validate a catalogue document and return its normalised layers.
 *
 * Every accepted member is type-checked; unknown members are dropped so that
 * no unvalidated value reaches the browser configuration.
 *
 * @param string $json Catalogue JSON text.
 * @return array<int,array<string,mixed>>|string Layers, or an error message.
 */
function validate_catalogue( string $json ) {
	$doc = json_decode( $json, true );
	if ( ! is_array( $doc ) || ! isset( $doc['layers'] ) || ! is_array( $doc['layers'] ) || ! array_is_list( $doc['layers'] ) ) {
		return 'The catalogue must be a JSON object with a "layers" array.';
	}
	$out = array();
	$ids = array();
	foreach ( $doc['layers'] as $i => $layer ) {
		$where = 'layer ' . ( (int) $i + 1 );
		if ( ! is_array( $layer ) ) {
			return "$where must be an object.";
		}
		foreach ( array( 'id', 'product' ) as $key ) {
			if ( ! isset( $layer[ $key ] ) || ! is_string( $layer[ $key ] ) || ! preg_match( TOKEN_PATTERN, $layer[ $key ] ) ) {
				return "$where: \"$key\" must be a token of letters, digits, '.', '_' or '-'.";
			}
		}
		if ( isset( $ids[ $layer['id'] ] ) ) {
			return "$where: duplicate id \"{$layer['id']}\".";
		}
		$ids[ $layer['id'] ] = true;
		$kind                = $layer['kind'] ?? 'scalar';
		if ( ! in_array( $kind, array( 'scalar', 'vector' ), true ) ) {
			return "$where: \"kind\" must be \"scalar\" or \"vector\".";
		}
		$clean = array(
			'id'       => $layer['id'],
			'label'    => clean_text( $layer['label'] ?? $layer['id'] ),
			'icon'     => in_array( $layer['icon'] ?? '', ICONS, true ) ? $layer['icon'] : 'layers',
			'kind'     => $kind,
			'product'  => $layer['product'],
			'unit'     => clean_text( $layer['unit'] ?? '' ),
			'quantity' => clean_text( $layer['quantity'] ?? '' ),
		);
		$variables = 'vector' === $kind ? array( 'u', 'v' ) : array( 'variable' );
		foreach ( $variables as $key ) {
			if ( ! isset( $layer[ $key ] ) || ! is_string( $layer[ $key ] ) || ! preg_match( TOKEN_PATTERN, $layer[ $key ] ) ) {
				return "$where: \"$key\" must name a server variable token.";
			}
			$clean[ $key ] = $layer[ $key ];
		}
		if ( ! isset( $layer['palette'] ) || ! is_array( $layer['palette'] ) || count( $layer['palette'] ) < 2 || count( $layer['palette'] ) > 64 ) {
			return "$where: \"palette\" must have between 2 and 64 stops.";
		}
		$clean['palette'] = array();
		foreach ( $layer['palette'] as $stop ) {
			if ( ! is_array( $stop ) || 2 !== count( $stop ) || ! is_int( $stop[0] ) && ! is_float( $stop[0] ) || ! is_string( $stop[1] ) || ! preg_match( COLOR_PATTERN, $stop[1] ) || ! is_finite( (float) $stop[0] ) ) {
				return "$where: each palette stop must be [number, \"#rrggbb\" or \"#rrggbbaa\"].";
			}
			$clean['palette'][] = array( $stop[0], strtolower( $stop[1] ) );
		}
		if ( isset( $layer['isolines'] ) ) {
			$iso = $layer['isolines'];
			if ( ! is_array( $iso ) || ! isset( $iso['interval'] ) || ! is_numeric( $iso['interval'] ) || (float) $iso['interval'] <= 0 ) {
				return "$where: \"isolines.interval\" must be a positive number.";
			}
			$clean['isolines'] = array(
				'interval' => 0 + $iso['interval'],
				'base'     => isset( $iso['base'] ) && is_numeric( $iso['base'] ) ? 0 + $iso['base'] : 0,
				'default'  => ! empty( $iso['default'] ),
			);
		}
		if ( isset( $layer['validRange'] ) ) {
			$range = $layer['validRange'];
			if ( ! is_array( $range ) || 2 !== count( $range ) || ! is_numeric( $range[0] ?? null ) || ! is_numeric( $range[1] ?? null ) || (float) $range[0] > (float) $range[1] ) {
				return "$where: \"validRange\" must be [min, max] with min <= max.";
			}
			$clean['validRange'] = array( 0 + $range[0], 0 + $range[1] );
		}
		if ( isset( $layer['note'] ) && is_string( $layer['note'] ) && '' !== trim( $layer['note'] ) ) {
			$clean['note'] = clean_text( $layer['note'] );
		}
		$out[] = $clean;
	}
	if ( ! $out ) {
		return 'The catalogue declares no layers.';
	}
	return $out;
}

/**
 * Plain single-line text, bounded in length.
 *
 * @param mixed $value Input value.
 */
function clean_text( $value ): string {
	$text = is_scalar( $value ) ? (string) $value : '';
	$text = function_exists( 'sanitize_text_field' ) ? sanitize_text_field( $text ) : trim( preg_replace( '/[\r\n\t]+/', ' ', strip_tags( $text ) ) );
	return mb_substr( $text, 0, 300 );
}
