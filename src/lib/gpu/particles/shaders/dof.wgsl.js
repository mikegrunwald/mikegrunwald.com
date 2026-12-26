import { COMMON_WGSL } from './common.wgsl.js';
import { DOF_TILE } from '../lens.js';

// Hero depth of field (lens stack, Phase C). Three fluid/passes.js createPass
// passes on the premultiplied linear HDR scene (main + main depth); the blend
// back is in the finish pass (finish.wgsl.js), so there is no full-res
// composite target. All CoC values are in target px.
//   coc    (half res, rg16float): r = signed CoC (near < 0 < far) of the
//          SHARPEST of the texel's 2x2 target pixels (all 4 MSAA samples), so a texel touching the
//          in-focus logo is a sharp tap and its colour never enters the blur
//          (no halo of the crisp logo onto the transparent background).
//          g = |r| only where the 2x2 has colour (alpha) and is blurry: the
//          empty background is at depth 1 = max CoC but adds no colour.
//   tile   (DOF_TILE half texels square, r16float): max of g per tile.
//   gather (half res): returns 0 at once unless the 3x3 tiles around it hold
//          blurry colour. Exact, not an approximation: a tap outside those
//          tiles is > DOF_TILE half texels away, i.e. >= 18 target px, past
//          any CoC reach (weight 0 beyond maxCoc + 1; maxCoc is 8 CSS px x a
//          pixel ratio <= 2, so <= 16). Otherwise 24 golden-angle taps (centre
//          + 23) over the max CoC radius. Scatter-as-gather: a tap counts only
//          if its OWN CoC reaches the centre, taps behind the centre are
//          clamped to the centre's CoC (blurry background never bleeds over
//          nearer content; signed CoC is monotonic in depth, so it stands in
//          for the depth test), and sharp taps (CoC < SHARP) never count at
//          all. A tap's colour is the bilinear 2x2 box of main at the texel,
//          the same pixels its CoC came from. Alpha is averaged too.
// CoC math mirrors particles/lens.js (linearDepth, cocPx; packDof fills the
// uniform). shortcut: a bead thrown toward the camera over the in-focus logo
// is NOT blurred at all (its logo neighbours are sharp taps and CoC-0 pixels,
// so it gathers only itself and its spill is dropped); over the transparent
// background it comes back dimmed and speckled (24 sparse taps over a ~2 px
// bead). Upgrade if thrown-bead bokeh matters: a separate near-field layer
// (premultiplied, max-filtered CoC) composited over the result, plus a 1/coc^2
// tap weight.

// CoC helpers over a DOF uniform block `u` (layout: packDof).
export const dofMath = (u) => /* wgsl */ `
const SHARP = 1.0; // target px

fn linearZ(d: f32) -> f32 {
  return ${u}.near * ${u}.far / max(${u}.far - d * (${u}.far - ${u}.near), 1e-6);
}

fn cocAt(z: f32) -> f32 {
  let c = clamp(${u}.cocScale * max(abs(z - ${u}.focus) - ${u}.band, 0.0) / z, 0.0, ${u}.maxCoc);
  return select(0.0, c, isFiniteF(c));
}
`;

export const DOF_STRUCT_WGSL = /* wgsl */ `
struct Dof {
  texelSize: vec2f,
  near: f32,
  far: f32,
  focus: f32,
  band: f32,
  cocScale: f32,
  maxCoc: f32,
};
`;

const DOF_COMMON = /* wgsl */ `
${DOF_STRUCT_WGSL}
@group(0) @binding(0) var<uniform> uniforms: Dof;
${COMMON_WGSL}
${dofMath('uniforms')}
const TILE = ${DOF_TILE};
`;

export const DOF_COC_FRAG = /* wgsl */ `
${DOF_COMMON}
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_multisampled_2d;
@group(0) @binding(3) var linearSampler: sampler;

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let hi = vec2i(textureDimensions(depthTex)) - vec2i(1);
  let base = vec2i(in.position.xy) * 2;
  var s = 1e9;
  for (var k = 0; k < 4; k++) {
    for (var i = 0; i < 4; i++) {
      let z = linearZ(textureLoad(depthTex, min(base + vec2i(k & 1, k >> 1), hi), i));
      let c = select(-1.0, 1.0, z > uniforms.focus) * cocAt(z);
      if (abs(c) < abs(s)) { s = c; }
    }
  }
  // vUv sits on the 2x2 block's shared corner: one bilinear tap = its box.
  let a = textureSampleLevel(sceneTex, linearSampler, in.vUv, 0.0).a;
  let g = select(0.0, abs(s), a > 0.002 && abs(s) >= SHARP);
  return vec4f(s, g, 0.0, 0.0);
}
`;

export const DOF_TILE_FRAG = /* wgsl */ `
${DOF_COMMON}
@group(0) @binding(1) var cocTex: texture_2d<f32>;

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let hi = vec2i(textureDimensions(cocTex)) - vec2i(1);
  let base = vec2i(in.position.xy) * TILE;
  var m = 0.0;
  for (var y = 0; y < TILE; y++) {
    for (var x = 0; x < TILE; x++) {
      m = max(m, textureLoad(cocTex, min(base + vec2i(x, y), hi), 0).g);
    }
  }
  return vec4f(m, 0.0, 0.0, 0.0);
}
`;

export const DOF_GATHER_FRAG = /* wgsl */ `
${DOF_COMMON}
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var cocTex: texture_2d<f32>;
@group(0) @binding(3) var tileTex: texture_2d<f32>;
@group(0) @binding(4) var linearSampler: sampler;

fn ign(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let c = vec2i(in.position.xy);
  let tiles = vec2i(textureDimensions(tileTex)) - vec2i(1);
  var m = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      m = max(m, textureLoad(tileTex, clamp(c / TILE + vec2i(x, y), vec2i(0), tiles), 0).r);
    }
  }
  if (m < SHARP) { return vec4f(0.0); }

  let hi = vec2i(textureDimensions(cocTex)) - vec2i(1);
  let invDims = 1.0 / vec2f(textureDimensions(cocTex));
  let sC = textureLoad(cocTex, c, 0).r;
  let cocC = abs(sC);
  let rot = ign(in.position.xy) * 6.2831853;
  var dir = vec2f(cos(rot), sin(rot));
  let golden = vec2f(cos(2.39996323), sin(2.39996323));
  var sum = vec4f(0.0);
  var wsum = 0.0;
  for (var i = 0; i < 24; i++) {
    var off = vec2f(0.0); // target px
    if (i > 0) {
      dir = vec2f(dir.x * golden.x - dir.y * golden.y, dir.x * golden.y + dir.y * golden.x);
      off = dir * uniforms.maxCoc * sqrt((f32(i) - 0.5) / 23.0);
    }
    let p = clamp(c + vec2i(round(off * 0.5)), vec2i(0), hi);
    let s = textureLoad(cocTex, p, 0).r;
    var coc = abs(s);
    if (s > sC) { coc = min(coc, cocC); }
    let d = 2.0 * length(vec2f(p - c)); // half texels -> target px
    let w = select(0.0, clamp(coc - d + 1.0, 0.0, 1.0), coc >= SHARP);
    sum += w * textureSampleLevel(sceneTex, linearSampler, (vec2f(p) + 0.5) * invDims, 0.0);
    wsum += w;
  }
  if (wsum < 1e-4) { return vec4f(0.0); }
  let o = sum / wsum;
  return select(vec4f(0.0), o, finite3(o.rgb) && isFiniteF(o.a));
}
`;
