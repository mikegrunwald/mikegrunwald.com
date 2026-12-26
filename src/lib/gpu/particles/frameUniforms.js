// Render-pass uniform shared by grains.wgsl.js and floor.wgsl.js. The JS
// layout is pinned to the WGSL struct by frameUniforms.test.js (it parses
// this string with WGSL alignment rules) — the old renderer once wrote its
// tint into a vec3 padding hole and rendered every particle black.
export const FRAME_STRUCT_WGSL = /* wgsl */ `
struct Frame {
  viewProj: mat4x4f,
  mirrorViewProj: mat4x4f,
  camPos: vec3f,
  time: f32,
  camRight: vec3f,
  floorY: f32,
  camUp: vec3f,
  opacity: f32,
  albedo: vec3f,
  roughness: f32,
  keyDir: vec3f,
  metallic: f32,
  rimColor: vec3f,
  iridescence: f32,
  targetSize: vec2f,
  grainSize: f32,
  twinkleShare: f32,
  glintGain: f32,
  fogDensity: f32,
  floorGloss: f32,
  floorFade: f32,
  floorBlur: f32,
  shadowStrength: f32,
  envStrength: f32,
  logoHalfWidth: f32,
  fogStart: f32,
  keyIntensity: f32,
  ambient: f32,
  specStrength: f32,
  beadiness: f32,
  reflectionStrength: f32,
  reflectionFalloff: f32,
  frameDt: f32,
  minRadiusPx: f32,
}`;

export const FRAME_LAYOUT = {
	viewProj: [0, 16],
	mirrorViewProj: [16, 16],
	camPos: [32, 3],
	time: [35, 1],
	camRight: [36, 3],
	floorY: [39, 1],
	camUp: [40, 3],
	opacity: [43, 1],
	albedo: [44, 3],
	roughness: [47, 1],
	keyDir: [48, 3],
	metallic: [51, 1],
	rimColor: [52, 3],
	iridescence: [55, 1],
	targetSize: [56, 2],
	grainSize: [58, 1],
	twinkleShare: [59, 1],
	glintGain: [60, 1],
	fogDensity: [61, 1],
	floorGloss: [62, 1],
	floorFade: [63, 1],
	floorBlur: [64, 1],
	shadowStrength: [65, 1],
	envStrength: [66, 1],
	logoHalfWidth: [67, 1],
	fogStart: [68, 1],
	keyIntensity: [69, 1],
	ambient: [70, 1],
	specStrength: [71, 1],
	beadiness: [72, 1],
	reflectionStrength: [73, 1],
	reflectionFalloff: [74, 1],
	frameDt: [75, 1],
	minRadiusPx: [76, 1]
};

export const FRAME_UNIFORM_FLOATS = 80; // 77 used, padded to the struct's 16 B alignment
export const FRAME_UNIFORM_BYTES = FRAME_UNIFORM_FLOATS * 4;

export function packFrame(out, values) {
	for (const [name, [offset, len]] of Object.entries(FRAME_LAYOUT)) {
		if (name.startsWith('_pad')) continue;
		const v = values[name];
		if (v === undefined) throw new Error(`packFrame: missing ${name}`);
		// Non-finite scalars (panel/NaN) pack as 0 so no NaN reaches the shaders.
		if (len === 1) out[offset] = Number.isFinite(v) ? v : 0;
		else for (let i = 0; i < len; i++) out[offset + i] = v[i];
	}
	return out;
}
