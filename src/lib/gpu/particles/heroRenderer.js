// Raw-WebGPU hero renderer (no gpu-curtains meshes — see Phase 2b).
// Per frame, in the caller's encoder:
//   1. reflection: mirrored grains -> reflection target (own depth)
//   2. main (4x MSAA): grains (opaque, depth write) then floor (blended, depth write
//      for the DOF CoC; it draws last, so it occludes nothing)
//   3. lens (desktop, bloom on, aperture > 0): half-res CoC, tile max, and a
//      half-res DOF gather that skips tiles with nothing blurry (dof.wgsl.js)
//   4. bloom: prefilter + down/up chain (fluid's shaders via passes.js) on the
//      sharp scene; halation is the chain's wide part (b2 after up2)
//   5. finish: scene (+ DOF layer by per-pixel CoC) + bloom + halation -> AgX
//      -> CA -> vignette -> output (composited by the scene)
// Grain pipelines also bind the scene's static per-grain attrib buffer
// (binding 4: baked ao/shadow/depthFrac from volume.js); the 64 B particle
// layout and the compute pass are untouched.
import { GRAINS_WGSL } from './shaders/grains.wgsl.js';
import { FLOOR_WGSL } from './shaders/floor.wgsl.js';
import { heroFinishFrag } from './shaders/finish.wgsl.js';
import { DOF_COC_FRAG, DOF_TILE_FRAG, DOF_GATHER_FRAG } from './shaders/dof.wgsl.js';
import { BLOOM_PREFILTER_FRAG, BLOOM_BLUR_FRAG } from '../fluid/shaders/post.wgsl.js';
import { createTarget, createPass, runPass, clearPassCaches } from '../fluid/passes.js';
import { FRAME_UNIFORM_BYTES } from './frameUniforms.js';
import { packDof, DOF_UNIFORM_FLOATS, dofTargetSizes } from './lens.js';

const COLOR = 'rgba16float';
const DEPTH = 'depth24plus';
const PREMULTIPLIED = {
	color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
	alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
};
const ADDITIVE = {
	color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
	alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
};
const MSAA = 4; // main pass; the grain and DOF shaders assume 4 samples
const CLEAR = { r: 0, g: 0, b: 0, a: 0 };

export function createHeroRenderer(device, { reflectionScale = 0.5, bloom = true } = {}) {
	const grainsModule = device.createShaderModule({ label: 'hero-grains', code: GRAINS_WGSL });
	const floorModule = device.createShaderModule({ label: 'hero-floor', code: FLOOR_WGSL });

	const pipeline = (label, module, vs, fs, count) =>
		device.createRenderPipeline({
			label,
			layout: 'auto',
			vertex: { module, entryPoint: vs },
			fragment: { module, entryPoint: fs, targets: [{ format: COLOR, blend: PREMULTIPLIED }] },
			primitive: { topology: 'triangle-list', cullMode: 'none' },
			depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
			multisample: { count }
		});
	const grains = pipeline('hero-grains', grainsModule, 'vsMain', 'fsMain', MSAA);
	const mirror = pipeline('hero-grains-mirror', grainsModule, 'vsMirror', 'fsMirror', 1);
	const floor = pipeline('hero-floor', floorModule, 'vsFloor', 'fsFloor', MSAA);

	const frameBuffer = device.createBuffer({
		label: 'hero-frame',
		size: FRAME_UNIFORM_BYTES,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
	});
	const sampler = device.createSampler({
		magFilter: 'linear',
		minFilter: 'linear',
		addressModeU: 'clamp-to-edge',
		addressModeV: 'clamp-to-edge'
	});

	// One pass object per bloom step: runPass writes uniforms with
	// queue.writeBuffer, which lands before the whole encoder executes, so a
	// single pass reused per level would see only the last level's texelSize.
	const blurPass = (label, blend) =>
		createPass(device, {
			label,
			fragment: BLOOM_BLUR_FRAG,
			uniformSize: 16,
			samplerTypes: ['linear'],
			targetFormat: COLOR,
			...(blend ? { blend } : {})
		});
	const dofPass = (label, fragment, samplerTypes, targetFormat) =>
		createPass(device, {
			label,
			fragment,
			uniformSize: DOF_UNIFORM_FLOATS * 4,
			samplerTypes,
			targetFormat
		});
	const passes = {
		prefilter: createPass(device, {
			label: 'hero-bloom-prefilter',
			fragment: BLOOM_PREFILTER_FRAG,
			uniformSize: 48,
			samplerTypes: ['linear'],
			targetFormat: COLOR
		}),
		down1: blurPass('hero-bloom-down1'),
		down2: blurPass('hero-bloom-down2'),
		down3: blurPass('hero-bloom-down3'),
		up2: blurPass('hero-bloom-up2', ADDITIVE),
		up1: blurPass('hero-bloom-up1', ADDITIVE),
		// DOF only runs where the lens does (bloom: desktop).
		...(bloom
			? {
					dofCoc: dofPass('hero-dof-coc', DOF_COC_FRAG, ['linear'], 'rg16float'),
					dofTile: dofPass('hero-dof-tile', DOF_TILE_FRAG, [], 'r16float'),
					dofGather: dofPass('hero-dof-gather', DOF_GATHER_FRAG, ['linear'], COLOR)
				}
			: {}),
		finish: createPass(device, {
			label: 'hero-finish',
			fragment: heroFinishFrag(bloom),
			uniformSize: 64,
			samplerTypes: ['linear'],
			targetFormat: COLOR
		})
	};

	const preU = new Float32Array(12);
	const texelU = {
		down1: new Float32Array(4),
		down2: new Float32Array(4),
		down3: new Float32Array(4),
		up2: new Float32Array(4),
		up1: new Float32Array(4)
	};
	const finishU = new Float32Array(16); // finish params, then the DOF block
	const dofU = new Float32Array(DOF_UNIFORM_FLOATS);

	let t = null;
	let cache = null;

	const attachment = (w, h, label, format, sampleCount, usage = 0) =>
		device.createTexture({
			label,
			size: { width: w, height: h },
			format,
			sampleCount,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | usage
		});

	function destroyTargets() {
		if (!t) return;
		for (const target of [t.main, t.reflection, t.output, t.dofCoc, t.dofTile, t.dof, ...t.bloom])
			target?.destroy();
		t.mainColor.destroy();
		t.mainDepth.destroy();
		t.reflectionDepth.destroy();
		t = null;
	}

	function resize(width, height) {
		destroyTargets();
		const w = Math.max(1, width | 0);
		const h = Math.max(1, height | 0);
		const rw = Math.max(1, Math.round(w * reflectionScale));
		const rh = Math.max(1, Math.round(h * reflectionScale));
		const bw = Math.max(1, w >> 2);
		const bh = Math.max(1, h >> 2);
		const dofSize = dofTargetSizes(w, h);
		t = {
			w,
			h,
			main: createTarget(device, w, h, COLOR, 'hero-main'),
			mainColor: attachment(w, h, 'hero-main-msaa', COLOR, MSAA), // resolves into main
			// Read by the DOF passes (texture_depth_multisampled_2d, textureLoad).
			mainDepth: attachment(w, h, 'hero-main-depth', DEPTH, MSAA, GPUTextureUsage.TEXTURE_BINDING),
			reflection: createTarget(device, rw, rh, COLOR, 'hero-reflection'),
			reflectionDepth: attachment(rw, rh, 'hero-reflection-depth', DEPTH, 1),
			bloom: [0, 1, 2, 3].map((i) =>
				createTarget(device, Math.max(1, bw >> i), Math.max(1, bh >> i), COLOR, `hero-bloom-${i}`)
			),
			output: createTarget(device, w, h, COLOR, 'hero-output'),
			// Lens targets only where the lens can run (bloom: desktop).
			...(bloom
				? {
						dofCoc: createTarget(device, ...dofSize.half, 'rg16float', 'hero-dof-coc'),
						dofTile: createTarget(device, ...dofSize.tile, 'r16float', 'hero-dof-tile'),
						dof: createTarget(device, ...dofSize.half, COLOR, 'hero-dof')
					}
				: {})
		};
		t.mainColorView = t.mainColor.createView();
		t.mainDepthView = t.mainDepth.createView();
		t.reflectionDepthView = t.reflectionDepth.createView();
		cache = null;
		clearPassCaches(passes);
	}

	function bindGroups(particleBuffer, attribBuffer, fluidView) {
		if (
			cache &&
			cache.particleBuffer === particleBuffer &&
			cache.attribBuffer === attribBuffer &&
			cache.fluidView === fluidView
		)
			return cache;
		const grainEntries = [
			{ binding: 0, resource: { buffer: frameBuffer } },
			{ binding: 1, resource: { buffer: particleBuffer } },
			{ binding: 2, resource: fluidView },
			{ binding: 3, resource: sampler },
			{ binding: 4, resource: { buffer: attribBuffer } }
		];
		cache = {
			particleBuffer,
			attribBuffer,
			fluidView,
			grains: device.createBindGroup({
				layout: grains.getBindGroupLayout(0),
				entries: grainEntries
			}),
			mirror: device.createBindGroup({
				layout: mirror.getBindGroupLayout(0),
				entries: grainEntries
			}),
			floor: device.createBindGroup({
				layout: floor.getBindGroupLayout(0),
				entries: [
					{ binding: 0, resource: { buffer: frameBuffer } },
					{ binding: 1, resource: t.reflection.view },
					{ binding: 2, resource: fluidView },
					{ binding: 3, resource: sampler }
				]
			})
		};
		return cache;
	}

	function texel(u, target) {
		u[0] = target.texelSizeX;
		u[1] = target.texelSizeY;
		return u;
	}

	function applyDof(encoder, lens) {
		packDof(dofU, { ...lens, width: t.w, height: t.h });
		runPass(device, encoder, passes.dofCoc, {
			target: t.dofCoc,
			uniforms: dofU,
			textureViews: [t.main.view, t.mainDepthView],
			loadOp: 'clear'
		});
		runPass(device, encoder, passes.dofTile, {
			target: t.dofTile,
			uniforms: dofU,
			textureViews: [t.dofCoc.view],
			loadOp: 'clear'
		});
		runPass(device, encoder, passes.dofGather, {
			target: t.dof,
			uniforms: dofU,
			textureViews: [t.main.view, t.dofCoc.view, t.dofTile.view],
			loadOp: 'clear'
		});
	}

	function applyBloom(encoder, threshold, sceneView) {
		const [b0, b1, b2, b3] = t.bloom;
		const knee = threshold * 0.5 + 0.0001;
		preU[0] = t.main.texelSizeX;
		preU[1] = t.main.texelSizeY;
		preU[4] = threshold - knee; // curve.x @16
		preU[5] = knee * 2; // curve.y
		preU[6] = 0.25 / knee; // curve.z
		preU[7] = threshold; // threshold @28
		runPass(device, encoder, passes.prefilter, {
			target: b0,
			uniforms: preU,
			textureViews: [sceneView]
		});
		runPass(device, encoder, passes.down1, {
			target: b1,
			uniforms: texel(texelU.down1, b0),
			textureViews: [b0.view]
		});
		runPass(device, encoder, passes.down2, {
			target: b2,
			uniforms: texel(texelU.down2, b1),
			textureViews: [b1.view]
		});
		runPass(device, encoder, passes.down3, {
			target: b3,
			uniforms: texel(texelU.down3, b2),
			textureViews: [b2.view]
		});
		runPass(device, encoder, passes.up2, {
			target: b2,
			uniforms: texel(texelU.up2, b3),
			textureViews: [b3.view],
			loadOp: 'load'
		});
		runPass(device, encoder, passes.up1, {
			target: b1,
			uniforms: texel(texelU.up1, b2),
			textureViews: [b2.view],
			loadOp: 'load'
		});
	}

	function render(
		encoder,
		{
			particleBuffer,
			attribBuffer,
			count,
			frame,
			fluidView,
			bloomIntensity,
			bloomThreshold,
			vignette,
			exposure,
			saturation,
			halation,
			chromaticAberration,
			lens
		}
	) {
		if (!t || !particleBuffer || !attribBuffer || !fluidView) return;
		device.queue.writeBuffer(frameBuffer, 0, frame);
		const bg = bindGroups(particleBuffer, attribBuffer, fluidView);

		let pass = encoder.beginRenderPass({
			label: 'hero-reflection',
			colorAttachments: [
				{ view: t.reflection.view, loadOp: 'clear', storeOp: 'store', clearValue: CLEAR }
			],
			depthStencilAttachment: {
				view: t.reflectionDepthView,
				depthClearValue: 1,
				depthLoadOp: 'clear',
				depthStoreOp: 'discard'
			}
		});
		pass.setPipeline(mirror);
		pass.setBindGroup(0, bg.mirror);
		pass.draw(6, count);
		pass.end();

		pass = encoder.beginRenderPass({
			label: 'hero-main',
			colorAttachments: [
				{
					view: t.mainColorView,
					resolveTarget: t.main.view,
					loadOp: 'clear',
					storeOp: 'discard',
					clearValue: CLEAR
				}
			],
			depthStencilAttachment: {
				view: t.mainDepthView,
				depthClearValue: 1,
				depthLoadOp: 'clear',
				depthStoreOp: bloom ? 'store' : 'discard' // read by the DOF passes
			}
		});
		pass.setPipeline(grains);
		pass.setBindGroup(0, bg.grains);
		pass.draw(6, count);
		pass.setPipeline(floor);
		pass.setBindGroup(0, bg.floor);
		pass.draw(6);
		pass.end();

		// Lens stack (DOF, halation, CA) rides the bloom gate: off on mobile and
		// at bloomIntensity 0.
		const useBloom = bloom && bloomIntensity > 0;
		const useDof = useBloom && lens?.aperture > 0;
		if (useDof) applyDof(encoder, lens);
		if (useBloom) applyBloom(encoder, bloomThreshold, t.main.view);

		finishU[0] = 1 / t.w;
		finishU[1] = 1 / t.h;
		finishU[2] = useBloom ? bloomIntensity : 0;
		finishU[3] = vignette;
		finishU[4] = Number.isFinite(exposure) ? exposure : 0;
		finishU[5] = Number.isFinite(saturation) ? saturation : 1;
		finishU[6] = useBloom && Number.isFinite(halation) ? Math.max(halation, 0) : 0;
		finishU[7] =
			useBloom && Number.isFinite(chromaticAberration) ? Math.max(chromaticAberration, 0) : 0;
		if (useDof) finishU.set(dofU, 8);
		else finishU.fill(0, 8); // dof.cocScale 0: lens off
		const views = [t.main.view, t.bloom[1].view, t.bloom[2].view];
		if (bloom) views.push(t.dof.view, t.mainDepthView);
		runPass(device, encoder, passes.finish, {
			target: t.output,
			uniforms: finishU,
			textureViews: views,
			loadOp: 'clear'
		});
	}

	return {
		resize,
		render,
		get outputTexture() {
			return t?.output.texture ?? null;
		},
		destroy() {
			destroyTargets();
			frameBuffer.destroy();
			for (const p of Object.values(passes)) p.uniformBuffer.destroy();
		}
	};
}
