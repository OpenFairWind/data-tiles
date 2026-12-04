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
					el( TextControl, { label: __( 'Height (pixels, or 20vh–100vh of the window)', 'datatiles-weather' ), value: a.height, onChange: set( 'height' ) } ),
					el( TextControl, { label: __( 'Aspect ratio (e.g. 16/9; overrides the height)', 'datatiles-weather' ), value: a.aspect, onChange: set( 'aspect' ) } )
				),
				el( PanelBody, { title: __( 'Appearance', 'datatiles-weather' ), initialOpen: false },
					el( SelectControl, {
						label: __( 'Day/night theme', 'datatiles-weather' ), value: a.theme, onChange: set( 'theme' ),
						options: [
							{ value: '', label: __( 'Site default', 'datatiles-weather' ) },
							{ value: 'auto', label: __( 'Follow the portal', 'datatiles-weather' ) },
							{ value: 'system', label: __( 'Follow the visitor\'s system', 'datatiles-weather' ) },
							{ value: 'light', label: __( 'Light', 'datatiles-weather' ) },
							{ value: 'dark', label: __( 'Dark', 'datatiles-weather' ) },
						],
					} ),
					el( TextControl, { label: __( 'Accent colour (#rrggbb)', 'datatiles-weather' ), value: a.accent, onChange: set( 'accent' ) } )
				),
				el( PanelBody, { title: __( 'Data', 'datatiles-weather' ), initialOpen: false },
					el( TextControl, { label: __( 'Model domain (empty or auto: automatic nesting; e.g. d01 to fix)', 'datatiles-weather' ), value: a.domain, onChange: set( 'domain' ) } ),
					el( SelectControl, {
						label: __( 'Interpolation when zooming', 'datatiles-weather' ), value: a.interpolate, onChange: set( 'interpolate' ),
						options: [
							{ value: '', label: __( 'Site default', 'datatiles-weather' ) },
							{ value: 'true', label: __( 'On (bilinear)', 'datatiles-weather' ) },
							{ value: 'false', label: __( 'Off (stored cells)', 'datatiles-weather' ) },
						],
					} ),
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
