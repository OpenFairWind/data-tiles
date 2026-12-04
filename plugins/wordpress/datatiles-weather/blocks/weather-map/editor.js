/* DataTiles Weather Map — block editor UI (no build step; uses WordPress globals). */
( function ( wp, data ) {
	const { registerBlockType } = wp.blocks;
	const { createElement: el, Fragment } = wp.element;
	const { InspectorControls, useBlockProps } = wp.blockEditor;
	const { PanelBody, SelectControl, TextControl, Placeholder, Notice } = wp.components;
	const { __ } = wp.i18n;
	const settings = data || { layers: [], configured: false, settingsUrl: '' };

	registerBlockType( 'datatiles/weather-map', {
		edit( { attributes: a, setAttributes } ) {
			const set = ( key ) => ( value ) => setAttributes( { [ key ]: value } );
			const layers = [ { value: '', label: __( 'Site default', 'datatiles-weather' ) } ].concat( settings.layers );
			const inspector = el( InspectorControls, {},
				el( PanelBody, { title: __( 'Map', 'datatiles-weather' ), initialOpen: true },
					el( SelectControl, { label: __( 'Initial layer', 'datatiles-weather' ), value: a.layer, options: layers, onChange: set( 'layer' ) } ),
					el( TextControl, { label: __( 'Title (optional)', 'datatiles-weather' ), value: a.title, onChange: set( 'title' ) } ),
					el( TextControl, { label: __( 'Latitude', 'datatiles-weather' ), type: 'number', value: a.lat, onChange: set( 'lat' ) } ),
					el( TextControl, { label: __( 'Longitude', 'datatiles-weather' ), type: 'number', value: a.lon, onChange: set( 'lon' ) } ),
					el( TextControl, { label: __( 'Zoom (2–11)', 'datatiles-weather' ), type: 'number', value: a.zoom, onChange: set( 'zoom' ) } ),
					el( TextControl, { label: __( 'Height in pixels', 'datatiles-weather' ), type: 'number', value: a.height, onChange: set( 'height' ) } )
				),
				el( PanelBody, { title: __( 'Data', 'datatiles-weather' ), initialOpen: false },
					el( TextControl, { label: __( 'Model domain (e.g. d01)', 'datatiles-weather' ), value: a.domain, onChange: set( 'domain' ) } ),
					el( TextControl, { label: __( 'Initial frame (YYYYMMDDZhhmm)', 'datatiles-weather' ), value: a.time, onChange: set( 'time' ) } ),
					el( SelectControl, {
						label: __( 'Wind particles', 'datatiles-weather' ), value: a.particles, onChange: set( 'particles' ),
						options: [
							{ value: '', label: __( 'Site default', 'datatiles-weather' ) },
							{ value: 'true', label: __( 'On', 'datatiles-weather' ) },
							{ value: 'false', label: __( 'Off', 'datatiles-weather' ) },
						],
					} )
				)
			);
			const summary = [ a.layer || __( 'default layer', 'datatiles-weather' ), a.lat && a.lon ? a.lat + ', ' + a.lon : null, a.zoom ? 'z' + a.zoom : null ].filter( Boolean ).join( ' · ' );
			const body = el( Placeholder, {
				icon: 'cloud',
				label: __( 'DataTiles Weather Map', 'datatiles-weather' ),
				instructions: __( 'The interactive map is rendered from numeric DataTiles in the published page. Not for navigation.', 'datatiles-weather' ),
			},
				settings.configured
					? el( 'p', {}, summary )
					: el( Notice, { status: 'warning', isDismissible: false },
						__( 'Configure the DataTiles server URL in Settings → DataTiles Weather.', 'datatiles-weather' ) )
			);
			return el( Fragment, {}, inspector, el( 'div', useBlockProps(), body ) );
		},
		save() {
			return null;
		},
	} );
} )( window.wp, window.DataTilesWeatherEditor );
