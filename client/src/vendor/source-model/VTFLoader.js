// Vendored from gkjohnson/source-engine-model-loader (MIT, see LICENSE), adapted for current Three.js:
// decodes VTF 7.0-7.5 mip 0 to RGBA8888 and returns a DataTexture instead of removed RGB/encoding constants.
import {
	ClampToEdgeWrapping,
	DataTexture,
	DefaultLoadingManager,
	FileLoader,
	LinearFilter,
	LinearMipmapLinearFilter,
	RGBAFormat,
	SRGBColorSpace,
	UnsignedByteType,
} from 'three';

const VTFLoader = function ( manager ) {

	this.manager = ( manager !== undefined ) ? manager : DefaultLoadingManager;

};

VTFLoader.prototype = {

	constructor: VTFLoader,

	load: function ( url, onLoad, onProgress, onError ) {

		const scope = this;
		const loader = new FileLoader( this.manager );
		loader.setPath( this.path );
		loader.setResponseType( 'arraybuffer' );
		loader.load( url, function ( buffer ) {

			try {

				onLoad( scope.parse( buffer ) );

			} catch ( err ) {

				if ( onError ) onError( err );
				else throw err;

			}

		}, onProgress, onError );

	},

	parse: function ( buffer ) {

		const bytes = new Uint8Array( buffer );
		const view = new DataView( buffer );
		const tag = String.fromCharCode( bytes[ 0 ], bytes[ 1 ], bytes[ 2 ], bytes[ 3 ] );
		if ( tag !== 'VTF\0' ) throw new Error( 'VTFLoader: missing VTF signature' );

		const major = view.getUint32( 4, true );
		const minor = view.getUint32( 8, true );
		if ( major !== 7 || minor > 5 ) throw new Error( `VTFLoader: unsupported version ${ major }.${ minor }` );
		const headerSize = view.getUint32( 12, true );
		const width = view.getUint16( 16, true );
		const height = view.getUint16( 18, true );
		const flags = view.getUint32( 20, true );
		const frames = Math.max( 1, view.getUint16( 24, true ) );
		const format = view.getUint32( 52, true );
		const mipCount = Math.max( 1, view.getUint8( 56 ) );
		const lowResFormat = view.getUint32( 57, true );
		const lowResWidth = view.getUint8( 61 );
		const lowResHeight = view.getUint8( 62 );
		const depth = minor >= 2 ? Math.max( 1, view.getUint16( 63, true ) ) : 1;
		const faces = ( flags & 0x4000 ) !== 0 ? 6 : 1;

		function imageSize( w, h, fmt ) {

			switch ( fmt ) {

			case 0: case 1: case 12: return w * h * 4;
			case 2: case 3: return w * h * 3;
			case 13: return Math.max( 1, Math.ceil( w / 4 ) ) * Math.max( 1, Math.ceil( h / 4 ) ) * 8;
			case 14: case 15: return Math.max( 1, Math.ceil( w / 4 ) ) * Math.max( 1, Math.ceil( h / 4 ) ) * 16;
			default: throw new Error( `VTFLoader: unsupported image format ${ fmt }` );

			}

		}

		const lowResBytes = ( lowResFormat === 0xffffffff || lowResWidth === 0 || lowResHeight === 0 )
			? 0
			: imageSize( lowResWidth, lowResHeight, lowResFormat );
		let skipped = 0;
		for ( let mip = mipCount - 1; mip >= 1; mip -- ) {

			skipped += imageSize( Math.max( 1, width >> mip ), Math.max( 1, height >> mip ), format ) * frames * faces * depth;

		}

		const offset = headerSize + lowResBytes + skipped;
		const size = imageSize( width, height, format );
		if ( offset + size > bytes.length ) {

			throw new Error( `VTFLoader: truncated VTF (need ${ size } bytes at ${ offset }, have ${ bytes.length })` );

		}

		const src = bytes.subarray( offset, offset + size );
		let rgba;
		if ( format === 13 || format === 14 || format === 15 ) {

			rgba = decodeDxt( src, width, height, format );

		} else {

			rgba = decodeUncompressed( src, width, height, format );

		}

		const texture = new DataTexture( rgba, width, height, RGBAFormat, UnsignedByteType );
		texture.colorSpace = SRGBColorSpace;
		texture.flipY = false;
		texture.wrapS = ClampToEdgeWrapping;
		texture.wrapT = ClampToEdgeWrapping;
		texture.magFilter = LinearFilter;
		texture.minFilter = LinearMipmapLinearFilter;
		texture.generateMipmaps = true;
		texture.needsUpdate = true;
		return texture;

	},

};

function expand5( v ) {

	return ( v << 3 ) | ( v >> 2 );

}

function expand6( v ) {

	return ( v << 2 ) | ( v >> 4 );

}

function decodeDxtColorBlock( data, off, width, height, bx, by, forceFourColor, writeDxt1Alpha, rgba ) {

	const c0 = data[ off ] | ( data[ off + 1 ] << 8 );
	const c1 = data[ off + 2 ] | ( data[ off + 3 ] << 8 );
	const r = [ expand5( ( c0 >> 11 ) & 0x1f ), expand5( ( c1 >> 11 ) & 0x1f ), 0, 0 ];
	const g = [ expand6( ( c0 >> 5 ) & 0x3f ), expand6( ( c1 >> 5 ) & 0x3f ), 0, 0 ];
	const b = [ expand5( c0 & 0x1f ), expand5( c1 & 0x1f ), 0, 0 ];
	const a = [ 255, 255, 255, 255 ];
	if ( forceFourColor || c0 > c1 ) {

		r[ 2 ] = ( 2 * r[ 0 ] + r[ 1 ] ) / 3 | 0;
		g[ 2 ] = ( 2 * g[ 0 ] + g[ 1 ] ) / 3 | 0;
		b[ 2 ] = ( 2 * b[ 0 ] + b[ 1 ] ) / 3 | 0;
		r[ 3 ] = ( r[ 0 ] + 2 * r[ 1 ] ) / 3 | 0;
		g[ 3 ] = ( g[ 0 ] + 2 * g[ 1 ] ) / 3 | 0;
		b[ 3 ] = ( b[ 0 ] + 2 * b[ 1 ] ) / 3 | 0;

	} else {

		r[ 2 ] = ( r[ 0 ] + r[ 1 ] ) >> 1;
		g[ 2 ] = ( g[ 0 ] + g[ 1 ] ) >> 1;
		b[ 2 ] = ( b[ 0 ] + b[ 1 ] ) >> 1;
		a[ 3 ] = 0;

	}

	const bits = data[ off + 4 ] | ( data[ off + 5 ] << 8 ) | ( data[ off + 6 ] << 16 ) | ( data[ off + 7 ] << 24 );
	for ( let i = 0; i < 16; i ++ ) {

		const px = bx * 4 + ( i & 3 );
		const py = by * 4 + ( i >> 2 );
		if ( px >= width || py >= height ) continue;
		const sel = ( bits >>> ( 2 * i ) ) & 3;
		const di = ( py * width + px ) * 4;
		rgba[ di ] = r[ sel ];
		rgba[ di + 1 ] = g[ sel ];
		rgba[ di + 2 ] = b[ sel ];
		if ( writeDxt1Alpha ) rgba[ di + 3 ] = a[ sel ];

	}

}

function decodeDxtAlphaBlock( data, off, width, height, bx, by, format, rgba ) {

	for ( let i = 0; i < 16; i ++ ) {

		const px = bx * 4 + ( i & 3 );
		const py = by * 4 + ( i >> 2 );
		if ( px >= width || py >= height ) continue;
		let alpha;
		if ( format === 14 ) {

			const byte = data[ off + ( i >> 1 ) ];
			alpha = ( ( i & 1 ) === 0 ? byte & 0x0f : byte >> 4 ) * 17;

		} else {

			const a0 = data[ off ];
			const a1 = data[ off + 1 ];
			const alphas = [ a0, a1, 0, 0, 0, 0, 0, 0 ];
			if ( a0 > a1 ) {

				for ( let k = 1; k <= 6; k ++ ) alphas[ 1 + k ] = ( ( 7 - k ) * a0 + k * a1 ) / 7 | 0;

			} else {

				for ( let k = 1; k <= 4; k ++ ) alphas[ 1 + k ] = ( ( 5 - k ) * a0 + k * a1 ) / 5 | 0;
				alphas[ 6 ] = 0;
				alphas[ 7 ] = 255;

			}

			const bit = i * 3;
			const byte = bit >> 3;
			const shift = bit & 7;
			let value = data[ off + 2 + byte ] >> shift;
			if ( shift > 5 ) value |= data[ off + 2 + byte + 1 ] << ( 8 - shift );
			alpha = alphas[ value & 7 ];

		}

		rgba[ ( py * width + px ) * 4 + 3 ] = alpha;

	}

}

function decodeDxt( data, width, height, format ) {

	const rgba = new Uint8Array( width * height * 4 );
	const blockBytes = format === 13 ? 8 : 16;
	const blocksX = Math.max( 1, Math.ceil( width / 4 ) );
	const blocksY = Math.max( 1, Math.ceil( height / 4 ) );
	for ( let by = 0; by < blocksY; by ++ ) {

		for ( let bx = 0; bx < blocksX; bx ++ ) {

			const off = ( by * blocksX + bx ) * blockBytes;
			if ( format === 13 ) {

				decodeDxtColorBlock( data, off, width, height, bx, by, false, true, rgba );

			} else {

				decodeDxtAlphaBlock( data, off, width, height, bx, by, format, rgba );
				decodeDxtColorBlock( data, off + 8, width, height, bx, by, true, false, rgba );

			}

		}

	}

	return rgba;

}

function decodeUncompressed( data, width, height, format ) {

	const count = width * height;
	const rgba = new Uint8Array( count * 4 );
	for ( let i = 0; i < count; i ++ ) {

		const si = ( format === 2 || format === 3 ) ? i * 3 : i * 4;
		const di = i * 4;
		switch ( format ) {

		case 0: rgba[ di ] = data[ si ]; rgba[ di + 1 ] = data[ si + 1 ]; rgba[ di + 2 ] = data[ si + 2 ]; rgba[ di + 3 ] = data[ si + 3 ]; break;
		case 1: rgba[ di ] = data[ si + 3 ]; rgba[ di + 1 ] = data[ si + 2 ]; rgba[ di + 2 ] = data[ si + 1 ]; rgba[ di + 3 ] = data[ si ]; break;
		case 2: rgba[ di ] = data[ si ]; rgba[ di + 1 ] = data[ si + 1 ]; rgba[ di + 2 ] = data[ si + 2 ]; rgba[ di + 3 ] = 255; break;
		case 3: rgba[ di ] = data[ si + 2 ]; rgba[ di + 1 ] = data[ si + 1 ]; rgba[ di + 2 ] = data[ si ]; rgba[ di + 3 ] = 255; break;
		case 12: rgba[ di ] = data[ si + 2 ]; rgba[ di + 1 ] = data[ si + 1 ]; rgba[ di + 2 ] = data[ si ]; rgba[ di + 3 ] = data[ si + 3 ]; break;
		default: throw new Error( `VTFLoader: unsupported image format ${ format }` );

		}

	}

	return rgba;

}

export { VTFLoader };
