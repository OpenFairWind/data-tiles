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
const ICONS         = array( 'wind', 'thermometer', 'gauge', 'droplet', 'cloud', 'rain', 'wave', 'current', 'particles', 'layers' );

/**
 * The bundled default catalogue.
 *
 * @return array{models:array<int,array<string,mixed>>,layers:array<int,array<string,mixed>>}
 */
function default_catalogue(): array {
	static $doc = null;
	if ( null === $doc ) {
		$raw    = file_get_contents( PLUGIN_DIR . '/assets/catalogue.json' ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- local bundled file.
		$parsed = validate_catalogue( false === $raw ? '' : $raw );
		$doc    = is_array( $parsed ) ? $parsed : array(
			'models' => array(),
			'layers' => array(),
		);
	}
	return $doc;
}

/**
 * Layers of the effective catalogue.
 *
 * @return array<int,array<string,mixed>>
 */
function catalogue_layers(): array {
	return catalogue()['layers'];
}

/**
 * The effective catalogue: an administrator override when valid, else the default.
 *
 * @return array{models:array<int,array<string,mixed>>,layers:array<int,array<string,mixed>>}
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
 * Validate a catalogue document and return its normalised models and layers.
 *
 * Every accepted member is type-checked; unknown members are dropped so that
 * no unvalidated value reaches the browser configuration. "models" is optional:
 * a product without a model entry uses the domains declared by the server and
 * the site's default native zoom.
 *
 * @param string $json Catalogue JSON text.
 * @return array{models:array<int,array<string,mixed>>,layers:array<int,array<string,mixed>>}|string Catalogue, or an error message.
 */
function validate_catalogue( string $json ) {
	$doc = json_decode( $json, true );
	if ( ! is_array( $doc ) || ! isset( $doc['layers'] ) || ! is_array( $doc['layers'] ) || ! array_is_list( $doc['layers'] ) ) {
		return 'The catalogue must be a JSON object with a "layers" array.';
	}
	$models = validate_models( $doc['models'] ?? array() );
	if ( is_string( $models ) ) {
		return $models;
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
		if ( isset( $layer['particleScale'] ) ) {
			if ( ! is_numeric( $layer['particleScale'] ) || (float) $layer['particleScale'] <= 0 || (float) $layer['particleScale'] > 1000 ) {
				return "$where: \"particleScale\" must be a number in (0, 1000].";
			}
			$clean['particleScale'] = 0 + $layer['particleScale'];
		}
		foreach ( array( 'categorical', 'sparse' ) as $flag ) {
			if ( ! empty( $layer[ $flag ] ) ) {
				$clean[ $flag ] = true;
			}
		}
		if ( isset( $layer['note'] ) && is_string( $layer['note'] ) && '' !== trim( $layer['note'] ) ) {
			$clean['note'] = clean_text( $layer['note'] );
		}
		$out[] = $clean;
	}
	if ( ! $out ) {
		return 'The catalogue declares no layers.';
	}
	return array(
		'models' => $models,
		'layers' => $out,
	);
}

/**
 * Validate the optional model list: domains ordered from coarsest to finest,
 * each with the data zoom at which it reaches its native grid resolution.
 *
 * @param mixed $models Decoded "models" member.
 * @return array<int,array<string,mixed>>|string Models, or an error message.
 */
function validate_models( $models ) {
	if ( ! is_array( $models ) || ! array_is_list( $models ) || count( $models ) > 64 ) {
		return '"models" must be an array of at most 64 models.';
	}
	$out = array();
	$ids = array();
	foreach ( $models as $i => $model ) {
		$where = 'model ' . ( (int) $i + 1 );
		if ( ! is_array( $model ) || ! is_string( $model['id'] ?? null ) || ! preg_match( TOKEN_PATTERN, $model['id'] ) ) {
			return "$where: \"id\" must be a product token.";
		}
		if ( isset( $ids[ $model['id'] ] ) ) {
			return "$where: duplicate id \"{$model['id']}\".";
		}
		$ids[ $model['id'] ] = true;
		$domains             = $model['domains'] ?? null;
		if ( ! is_array( $domains ) || ! array_is_list( $domains ) || count( $domains ) < 1 || count( $domains ) > 16 ) {
			return "$where: \"domains\" must list between 1 and 16 domains, coarsest first.";
		}
		$clean_domains = array();
		$seen          = array();
		foreach ( $domains as $domain ) {
			if ( ! is_array( $domain ) || ! is_string( $domain['id'] ?? null ) || ! preg_match( TOKEN_PATTERN, $domain['id'] ) || isset( $seen[ $domain['id'] ] ) ) {
				return "$where: each domain needs a unique token \"id\".";
			}
			$zoom = $domain['maxZoom'] ?? null;
			if ( ! is_int( $zoom ) || $zoom < 0 || $zoom > 20 ) {
				return "$where: domain \"{$domain['id']}\" needs an integer \"maxZoom\" between 0 and 20.";
			}
			$seen[ $domain['id'] ] = true;
			$clean_domains[]       = array(
				'id'      => $domain['id'],
				'maxZoom' => $zoom,
			);
		}
		$out[] = array(
			'id'      => $model['id'],
			'label'   => clean_text( $model['label'] ?? $model['id'] ),
			'domains' => $clean_domains,
		);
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
