// Fullscreen finish: linear HDR scene (already DOF'd) + bloom + halation ->
// AgX tone map (+ exposure, post-AgX saturation lift) -> chromatic aberration
// -> vignette. Halation is the bloom chain's wide part (b2 after up2) as a
// warm red glow: its luminance, not its colour, so cyan sources still halate.
// It is added only outside the silhouette (the linear (1 - a) part): inside,
// the plateau's soft-knee bloom leak would lift red ~0.03 after AgX and the
// saturation lift, pulling brand cyan toward pastel.
// CA is radial and comes after re-premultiply, so the whole tone-mapped
// colour is evaluated at three uvs (R out, G centre, B in); alpha stays the
// centre's, so fringes add light on the transparent background, never a dark
// rim. No lens distortion (it would break the DOM-box fit).
// The scene is premultiplied, so the covered part is unpremultiplied,
// tone-mapped and re-premultiplied; the
// bloom outside the silhouette (alpha ~0) is added linearly, as the glow over
// the fluid always was: tone-mapping it would lift faint tails into a haze.
// The canvas is non-sRGB (bgra8unorm), so AgX's display-encoded output goes
// out as-is. Runs through fluid/passes.js createPass, whose shared vertex
// reads `uniforms.texelSize`.
// heroFinishFrag(true) (desktop, where the lens can run) also blends the DOF
// gather layer (half res, bilinear) over the sharp scene by each pixel's own
// CoC from the depth buffer (same size as this target): a low-res CoC would
// feather the logo's edge, where depth-1 background sits at max CoC. dof.cocScale
// 0 = lens off. The bloom chain reads the sharp scene: it is quarter res and
// far wider than the max CoC, so only out-of-focus highlights bloom a touch more.
import { COMMON_WGSL } from './common.wgsl.js';
import { DOF_STRUCT_WGSL, dofMath } from './dof.wgsl.js';

export const heroFinishFrag = (dof) => /* wgsl */ `
${DOF_STRUCT_WGSL}
struct Uniforms {
  texelSize: vec2f,
  bloomIntensity: f32,
  vignette: f32,
  exposure: f32,
  saturation: f32,
  halation: f32,
  chromaticAberration: f32, // radial offset, fraction of the centre distance
  dof: Dof,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var haloTex: texture_2d<f32>;
${
	dof
		? `@group(0) @binding(4) var dofTex: texture_2d<f32>;
@group(0) @binding(5) var depthTex: texture_depth_multisampled_2d;
@group(0) @binding(6) var linearSampler: sampler;
${COMMON_WGSL}
${dofMath('uniforms.dof')}`
		: '@group(0) @binding(4) var linearSampler: sampler;'
}

// Minimal AgX (Benjamin Wrensch's fit of the Blender AgX base contrast curve,
// inset/outset matrices; column-major like GLSL mat3).
fn agxCurve(x: vec3f) -> vec3f {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

fn agx(c: vec3f) -> vec3f {
  let inset = mat3x3f(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  let outset = mat3x3f(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  let minEv = -12.47393;
  let maxEv = 4.026069;
  var v = inset * max(c, vec3f(1e-10));
  v = (clamp(log2(v), vec3f(minEv), vec3f(maxEv)) - minEv) / (maxEv - minEv);
  v = outset * agxCurve(v);
  let luma = dot(v, vec3f(0.2126, 0.7152, 0.0722));
  return clamp(luma + uniforms.saturation * (v - luma), vec3f(0.0), vec3f(1.0));
}

const HALATION_TINT = vec3f(1.0, 0.32, 0.12);

// Tone-mapped premultiplied colour at uv (textureSampleLevel: called in a
// branch and per CA channel); dofW blends in the DOF layer.
fn shade(uv: vec2f, dofW: f32) -> vec4f {
  var s = textureSampleLevel(sceneTex, linearSampler, uv, 0.0);
  ${dof ? 'if (dofW > 0.0) { s = mix(s, textureSampleLevel(dofTex, linearSampler, uv, 0.0), dofW); }' : ''}
  let halo = dot(textureSampleLevel(haloTex, linearSampler, uv, 0.0).rgb, vec3f(0.2126, 0.7152, 0.0722));
  let b = textureSampleLevel(bloomTex, linearSampler, uv, 0.0).rgb * uniforms.bloomIntensity;
  let gain = exp2(uniforms.exposure);
  let a = clamp(s.a, 0.0, 1.0);
  var rgb = (1.0 - a) * (b + HALATION_TINT * halo * uniforms.halation) * gain;
  if (a > 1e-4) {
    rgb += a * agx((s.rgb / a + b) * gain);
  }
  return vec4f(rgb, s.a);
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  var dofW = 0.0;
  ${
		dof
			? `if (uniforms.dof.cocScale > 0.0) {
    let p = min(vec2i(in.position.xy), vec2i(textureDimensions(depthTex)) - vec2i(1));
    // Sharpest sample, like the CoC pass: a bead's partly covered rim stays crisp.
    var coc = 1e9;
    for (var i = 0; i < 4; i++) { coc = min(coc, cocAt(linearZ(textureLoad(depthTex, p, i)))); }
    dofW = smoothstep(SHARP, SHARP + 1.5, coc);
  }`
			: ''
	}
  var o = shade(in.vUv, dofW);
  let ca = uniforms.chromaticAberration;
  if (ca > 0.0) {
    let d = in.vUv - vec2f(0.5);
    o.r = shade(vec2f(0.5) + d * (1.0 + ca), dofW).r;
    o.b = shade(vec2f(0.5) + d * (1.0 - ca), dofW).b;
  }
  let v = 1.0 - uniforms.vignette * smoothstep(0.35, 1.0, length(in.vUv - vec2f(0.5)) * 1.3);
  return vec4f(o.rgb * v, o.a);
}
`;
