import { FRAME_STRUCT_WGSL } from '../frameUniforms.js';
import { COMMON_WGSL } from './common.wgsl.js';

// Glossy floor at y = floorY: planar reflection (sampled at the fragment's
// own screen position), fluid-tinted gloss, analytic contact shadow, and a
// distance fade so the fluid backdrop shows through far away, plus a near
// fade so it never reaches the camera.
export const FLOOR_WGSL = /* wgsl */ `
${FRAME_STRUCT_WGSL}
${COMMON_WGSL}
@group(0) @binding(0) var<uniform> u: Frame;
@group(0) @binding(1) var reflectionTex: texture_2d<f32>;
@group(0) @binding(2) var fluidTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;

struct FloorOut {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
};

@vertex
fn vsFloor(@builtin(vertex_index) vi: u32) -> FloorOut {
  var xz = array<vec2f, 6>(
    vec2f(-30.0, -40.0), vec2f(30.0, -40.0), vec2f(-30.0, 12.0),
    vec2f(-30.0, 12.0), vec2f(30.0, -40.0), vec2f(30.0, 12.0)
  );
  let w = vec3f(xz[vi].x, u.floorY, xz[vi].y);
  var o: FloorOut;
  o.position = u.viewProj * vec4f(w, 1.0);
  o.world = w;
  return o;
}

fn hash2(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}

@fragment
fn fsFloor(in: FloorOut) -> @location(0) vec4f {
  let uv = in.position.xy / u.targetSize;
  let cell = floor(in.world.xz * 40.0);
  let ripple = (vec2f(hash2(cell), hash2(cell + vec2f(7.0))) - 0.5) * 0.004 * u.floorBlur;
  let px = vec2f(u.floorBlur * 2.0) / u.targetSize;
  var refl = textureSampleLevel(reflectionTex, samp, uv + ripple, 0.0) * 0.4;
  refl += textureSampleLevel(reflectionTex, samp, uv + ripple + vec2f(px.x, 0.0), 0.0) * 0.15;
  refl += textureSampleLevel(reflectionTex, samp, uv + ripple - vec2f(px.x, 0.0), 0.0) * 0.15;
  refl += textureSampleLevel(reflectionTex, samp, uv + ripple + vec2f(0.0, px.y), 0.0) * 0.15;
  refl += textureSampleLevel(reflectionTex, samp, uv + ripple - vec2f(0.0, px.y), 0.0) * 0.15;

  let V = normalize(u.camPos - in.world);
  let facing = clamp(V.y, 0.0, 1.0);
  let fres = 0.04 + 0.96 * pow(1.0 - facing, 5.0);
  // reflectionStrength scales only the mirrored beads (rgb and alpha); the
  // mirror pass already fades them with height above the floor.
  let gloss = u.floorGloss * mix(0.35, 1.0, fres) * u.reflectionStrength;
  let fluid = toLinear(textureSampleLevel(fluidTex, samp, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).rgb);

  let dx = max(abs(in.world.x) - u.logoHalfWidth, 0.0);
  let dz = in.world.z;
  let shadow = exp(-(dx * dx + dz * dz) * 14.0) * u.shadowStrength;
  // Near fade, scaled by eye distance so it lands at the same screen spot on
  // any viewport (gone ~one box-height below the logo base):
  // the lens-shifted camera would otherwise see near floor under every row
  // once the logo scrolls up. Factor is 1 at the logo (shadow/reflection).
  let cz = max(u.camPos.z, 0.5);
  let nearFade = 1.0 - smoothstep(0.35 * cz, 0.55 * cz, in.world.z);
  let fade = exp(-u.floorFade * max(-in.world.z, 0.0)) * smoothstep(-30.0, -10.0, -abs(in.world.x)) * nearFade;

  let color = safe3((fluid * 0.18 + refl.rgb * gloss) * (1.0 - shadow) * fade);
  let alpha = clamp(0.25 + refl.a * gloss + shadow * 0.6, 0.0, 1.0) * fade;
  return vec4f(color, alpha); // premultiplied
}
`;
