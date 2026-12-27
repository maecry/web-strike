// Vendored from gkjohnson/source-engine-model-loader (MIT, see LICENSE), adapted for current Three.js:
// loads the importer's WebP into $basetexture as an sRGB map (model albedo) and resolves only
// once the image has decoded.
import {
	DefaultLoadingManager,
	DoubleSide,
	FileLoader,
	MeshPhongMaterial,
	SRGBColorSpace,
	TextureLoader,
} from 'three';

const VMTLoader = function ( manager ) {

	this.manager = ( manager !== undefined ) ? manager : DefaultLoadingManager;

};

VMTLoader.prototype = {

	constructor: VMTLoader,

	load: function ( url, onLoad, onProgress, onError ) {

		const scope = this;
		const loader = new FileLoader( this.manager );
		loader.setPath( this.path );
		loader.setResponseType( 'text' );
		loader.load( url, function ( text ) {

			scope.parse( text, url ).then( onLoad, function ( err ) {

				if ( onError ) onError( err );
				else throw err;

			} );

		}, onProgress, onError );

	},

	parse: function ( string, url ) {

		const match = /["']?\$basetexture["']?\s+(?:"([^"]*)"|'([^']*)'|([^\s{}]+))/i.exec( string );
		let baseTexture = ( match?.[ 1 ] ?? match?.[ 2 ] ?? match?.[ 3 ] ?? '' ).trim();

		if ( baseTexture === '' ) {

			// Materials without a base texture (e.g. weapon glass with $color/$additive) render as faint glass.
			const glass = new MeshPhongMaterial( {
				color: 0x9fd0ff,
				transparent: true,
				opacity: 0.35,
				depthWrite: false,
				side: DoubleSide,
			} );
			return Promise.resolve( glass );

		}

		baseTexture = baseTexture.replace( /\\/g, '/' ).toLowerCase();
		if ( baseTexture.startsWith( 'materials/' ) ) baseTexture = baseTexture.slice( 'materials/'.length );
		if ( ! baseTexture.endsWith( '.vtf' ) ) baseTexture += '.vtf';
		// The importer emits downscaled WebP textures under the same base path as the source VTF.
		baseTexture = baseTexture.replace( /\.vtf$/, '.webp' );

		const lowerUrl = url.toLowerCase();
		const materialsIndex = lowerUrl.lastIndexOf( '/materials/' );
		const basePath = materialsIndex === -1
			? '/assets/local/materials/'
			: url.slice( 0, materialsIndex + '/materials/'.length );
		const textureUrl = `${ basePath }${ baseTexture }`;

		return new Promise( ( resolve, reject ) => {

			new TextureLoader( this.manager ).load( textureUrl, texture => {

				texture.colorSpace = SRGBColorSpace;
				texture.flipY = false;
				const material = new MeshPhongMaterial( {
					map: texture,
					color: 0xffffff,
					specular: 0x181818,
					shininess: 6,
					side: DoubleSide,
				} );
				material.name = baseTexture;
				resolve( material );

			}, undefined, reject );

		} );

	},

};

export { VMTLoader };
