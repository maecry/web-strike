// Vendored from gkjohnson/source-engine-model-loader (MIT, see LICENSE), adapted for current Three.js:
// names bones, renders the default model of each body part, converts strips to triangles, skips removed
// material.skinning, and resolves only after every material texture has loaded.
import {
	Bone,
	BufferAttribute,
	BufferGeometry,
	DefaultLoadingManager,
	Group,
	MeshPhongMaterial,
	Skeleton,
	SkinnedMesh,
	TriangleStripDrawMode,
} from 'three';
import { toTrianglesDrawMode } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MDLLoader } from './MDLLoader.js';
import { VMTLoader } from './VMTLoader.js';
import { VTXLoader } from './VTXLoader.js';
import { VVDLoader } from './VVDLoader.js';

class SourceModelLoader {

	constructor( manager ) {

		this.manager = ( manager !== undefined ) ? manager : DefaultLoadingManager;

	}

	load( url, onLoad, onProgress, onError ) {

		const fail = err => {

			if ( onError ) onError( err );
			else console.error( err );

		};

		function reverseInPlace( array ) {

			const halfLen = array.length / 2;
			for ( let i = 0, i2 = array.length - 1; i < halfLen; i ++, i2 -- ) {

				const tmp = array[ i ];
				array[ i ] = array[ i2 ];
				array[ i2 ] = tmp;

			}

			return array;

		}

		function toGeometryIndex( vtxBuffer, model, mesh, stripGroup, strip ) {

			const vtxDataView = new DataView( vtxBuffer );
			const indexArray = new Uint32Array( strip.numIndices );

			for ( let i = 0, l = strip.numIndices; i < l; i ++ ) {

				const index = strip.indexOffset + i;
				const index2 = vtxDataView.getUint16( stripGroup.indexDataStart + index * 2, true );
				const index3 = vtxDataView.getUint16( stripGroup.vertexDataStart + index2 * 9 + 4, true );
				const index4 = mesh.vertexoffset + index3;
				const index5 = index4 + model.vertexindex / 48;

				indexArray[ i ] = index5;

			}

			reverseInPlace( indexArray );
			return new BufferAttribute( indexArray, 1, false );

		}

		const mdlpr = new Promise( ( resolve, reject ) => {

			new MDLLoader( this.manager ).load( `${ url }.mdl`, resolve, undefined, reject );

		} );

		const vvdpr = new Promise( ( resolve, reject ) => {

			new VVDLoader( this.manager ).load( `${ url }.vvd`, resolve, undefined, reject );

		} );

		const vtxpr = new Promise( ( resolve, reject ) => {

			new VTXLoader( this.manager ).load( `${ url }.dx90.vtx`, resolve, undefined, reject );

		} );

		Promise
			.all( [ mdlpr, vvdpr, vtxpr ] )
			.then( ( [ mdl, vvd, vtx ] ) => {

				const vmtLoader = new VMTLoader( this.manager );
				const tokens = url.split( '/models/' );
				tokens.pop();
				const path = tokens.join( '/models/' ) + '/materials/';

				const loadMaterial = ( textureName, dirs, dirIndex ) => {

					if ( dirIndex >= dirs.length ) {

						return Promise.resolve( new MeshPhongMaterial( { color: 0x888888 } ) );

					}

					const dir = dirs[ dirIndex ].replace( /\\/g, '/' ).toLowerCase().replace( /^\/+/, '' ).replace( /\/?$/, '/' );
					const vmtUrl = `${ path }${ dir }${ textureName.toLowerCase() }.vmt`;
					return new Promise( resolve => {

						vmtLoader.load( vmtUrl, material => {

							material.name = textureName;
							resolve( material );

						}, undefined, () => {

							resolve( loadMaterial( textureName, dirs, dirIndex + 1 ) );

						} );

					} );

				};

				const promises = mdl.textures.map( t => loadMaterial( t, mdl.textureDirectories, 0 ) );
				return Promise.all( promises ).then( materials => ( { materials, mdl, vvd, vtx } ) );

			} )
			.then( ( { mdl, vvd, vtx, materials } ) => {

				if ( mdl.header.checksum !== vvd.header.checksum || mdl.header.checksum !== vtx.header.checksum ) {

					console.warn( 'SourceModelLoader: File checksums do not match.' );

				}

				if ( mdl.numbodyparts !== vtx.numBodyParts ) {

					console.warn( 'SourceModelLoader: Number of body parts does not match.' );

				}

				const group = new Group();
				const bones = mdl.bones.map( b => {

					const bone = new Bone();
					bone.name = b.name;
					bone.position.set( b.pos.x, b.pos.y, b.pos.z );
					bone.quaternion.set( b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w );
					return bone;

				} );

				bones.forEach( ( b, i ) => {

					const parent = mdl.bones[ i ].parent;
					if ( parent === - 1 ) {

						group.add( b );

					} else {

						bones[ parent ].add( b );

					}

				} );

				const skeleton = new Skeleton( bones );
				group.updateMatrixWorld( true );

				const meshMaterial = ( mdlMesh ) => {

					const index = mdl.skinsTable[ 0 ][ mdlMesh.material ];
					return materials[ index ] || materials[ 0 ] || new MeshPhongMaterial();

				};

				vtx.bodyParts.forEach( ( vtxBodyPart, i ) => {

					const mdlBodyPart = mdl.bodyParts[ i ];
					if ( mdlBodyPart.nummodels !== vtxBodyPart.numModels ) {

						console.warn( 'SourceModelLoader: Number of models does not match.' );

					}

					// Render only the default model of each body part (bodygroup index 0).
					const vtxModel = vtxBodyPart.models[ 0 ];
					const mdlModel = mdlBodyPart.models[ 0 ];
					if ( ! vtxModel || ! mdlModel ) return;

					const vtxLod = vtxModel.lods[ 0 ];
					if ( ! vtxLod ) return;

					if ( mdlModel.nummeshes !== vtxLod.numMeshes ) {

						console.warn( 'SourceModelLoader: Number of meshes does not match.', mdlModel.nummeshes, vtxLod.numMeshes );
						return;

					}

					vtxLod.meshes.forEach( ( vtxMesh, i4 ) => {

						const mdlMesh = mdlModel.meshes[ i4 ];
						const material = meshMaterial( mdlMesh );

						vtxMesh.stripGroups.forEach( vtxStripGroup => {

							vtxStripGroup.strips.forEach( vtxStrip => {

								if ( vtxStrip.numIndices === 0 ) return;

								const indexAttr = toGeometryIndex( vtx.buffer, mdlModel, mdlMesh, vtxStripGroup, vtxStrip );
								let geometry = new BufferGeometry();
								geometry.setIndex( indexAttr );
								geometry.setAttribute( 'position', vvd.attributes.position );
								geometry.setAttribute( 'uv', vvd.attributes.uv );
								geometry.setAttribute( 'normal', vvd.attributes.normal );
								geometry.setAttribute( 'skinWeight', vvd.attributes.skinWeight );
								geometry.setAttribute( 'skinIndex', vvd.attributes.skinIndex );

								if ( vtxStrip.flags & 2 ) {

									geometry = toTrianglesDrawMode( geometry, TriangleStripDrawMode );

								}

								const mesh = new SkinnedMesh( geometry, material );
								mesh.frustumCulled = false;
								mesh.bind( skeleton );
								mesh.userData.materialIndex = mdlMesh.material;
								group.add( mesh );

							} );

						} );

					} );

				} );

				group.userData.skinsTable = mdl.skinsTable;
				group.userData.materials = materials;
				onLoad( { group, vvd, mdl, vtx, materials, bones, skeleton } );

			} )
			.catch( fail );

	}

}

export { SourceModelLoader };
