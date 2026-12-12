import { COMMON_WGSL } from './common.wgsl.js';

// Hero depth of field (lens stack, Phase C). Two fluid/passes.js createPass
// passes on the premultiplied linear HDR scene, before bloom:
//   gather    (half res): 24 golden-angle taps (centre + 23) over the max CoC
//             radius. Scatter-as-gather: each tap counts only if its OWN CoC
//             reaches the centre, taps behind the centre are clamped to the
//             centre's CoC (blurry background never bleeds over nearer
//             content), and sharp taps (CoC < SHARP) never count at all, so
//             this layer holds no in-focus colour and its bilinear upsample
//             cannot halo the crisp logo onto the transparent background.
//             Colour and depth are textureLoad-ed at the same full-res pixel
//             so a tap's colour and CoC always agree. Alpha is averaged too.
//   composite (full res): sharp scene -> gathered layer by the pixel's CoC.
// CoC math mirrors particles/lens.js (linearDepth, cocPx; packDof fills the
// uniform). shortcut: a bead thrown toward the camera over the in-focus logo
// is NOT blurred at all (its logo neighbours are sharp taps and CoC-0 pixels,
// so it gathers only itself and its spill is dropped); over the transparent
// background it comes back dimmed and speckled (24 sparse taps over a ~2 px
// bead). Upgrade if thrown-bead bokeh matters: a separate near-field layer
// (premultiplied, max-filtered CoC) composited over the result, plus a 1/coc^2
// tap weight.
const DOF_COMMON = /* wgsl */ `
struct Uniforms {
  texelSize: vec2f,
  near: f32,
  far: f32,
  focus: f32,
  band: f32,
  cocScale: f32,
  maxCoc: f32,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
${COMMON_WGSL}
const SHARP = 1.0; // device px

fn linearZ(d: f32) -> f32 {
  return uniforms.near * uniforms.far / max(uniforms.far - d * (uniforms.far - uniforms.near), 1e-6);
}

fn cocAt(z: f32) -> f32 {
  let c = clamp(uniforms.cocScale * max(abs(z - uniforms.focus) - uniforms.band, 0.0) / z, 0.0, uniforms.maxCoc);
  return select(0.0, c, isFiniteF(c));
}
`;

export const DOF_GATHER_FRAG = /* wgsl */ `
${DOF_COMMON}
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;

fn ign(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let hi = vec2i(textureDimensions(depthTex)) - vec2i(1);
  let c = min(vec2i(in.position.xy) * 2, hi);
  let zC = linearZ(textureLoad(depthTex, c, 0));
  let cocC = cocAt(zC);
  let rot = ign(in.position.xy) * 6.2831853;
  var sum = vec4f(0.0);
  var wsum = 0.0;
  for (var i = 0; i < 24; i++) {
    var off = vec2f(0.0);
    if (i > 0) {
      let fi = f32(i);
      off = vec2f(cos(fi * 2.39996323 + rot), sin(fi * 2.39996323 + rot)) * uniforms.maxCoc * sqrt((fi - 0.5) / 23.0);
    }
    let p = clamp(c + vec2i(round(off)), vec2i(0), hi);
    let z = linearZ(textureLoad(depthTex, p, 0));
    var coc = cocAt(z);
    if (z > zC) { coc = min(coc, cocC); }
    let w = select(0.0, clamp(coc - length(vec2f(p - c)) + 1.0, 0.0, 1.0), coc >= SHARP);
    sum += w * textureLoad(sceneTex, p, 0);
    wsum += w;
  }
  if (wsum < 1e-4) { return vec4f(0.0); }
  let o = sum / wsum;
  return select(vec4f(0.0), o, finite3(o.rgb) && isFiniteF(o.a));
}
`;

export const DOF_COMPOSITE_FRAG = /* wgsl */ `
${DOF_COMMON}
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var dofTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var linearSampler: sampler;

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let p = vec2i(in.position.xy);
  let s = textureLoad(sceneTex, p, 0);
  let coc = cocAt(linearZ(textureLoad(depthTex, p, 0)));
  // Half-res texel (i,j) is centred on full-res pixel (2i,2j).
  let uv = ((in.position.xy - 0.5) * 0.5 + 0.5) / vec2f(textureDimensions(dofTex));
  let b = textureSampleLevel(dofTex, linearSampler, uv, 0.0);
  return mix(s, b, smoothstep(SHARP, SHARP + 1.5, coc));
}
`;
