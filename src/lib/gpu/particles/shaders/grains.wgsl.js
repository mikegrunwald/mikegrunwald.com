import { FRAME_STRUCT_WGSL } from '../frameUniforms.js';
import { COMMON_WGSL } from './common.wgsl.js';

// Lit flakes. Each grain is a small quad lying perpendicular to its normal,
// rotated by its spin about a seeded axis. vsMirror/fsMirror draw the same
// grains reflected across the floor for the planar reflection target.
// Lighting treats the logo as one form: particles[i].normal is the bevel's
// form normal and attribs[i] the baked ao/shadow/depthFrac (volume.js); both
// fade out as a grain is pushed off home. Output is linear HDR (AgX later).
export const GRAINS_WGSL = /* wgsl */ `
${FRAME_STRUCT_WGSL}
${COMMON_WGSL}
struct Particle { pos: vec4f, vel: vec4f, home: vec4f, normal: vec4f };
@group(0) @binding(0) var<uniform> u: Frame;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var fluidTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var<storage, read> attribs: array<vec4f>; // ao, shadow, depthFrac, _

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) corner: vec2f,
  @location(3) screenUv: vec2f,
  @location(4) @interpolate(flat) seed: f32,
  @location(5) @interpolate(flat) speed: f32,
  @location(6) @interpolate(flat) brightness: f32,
  @location(7) @interpolate(flat) occl: vec3f, // ao, shadow, depthFrac after the fade
};

fn hidden() -> VSOut {
  var o: VSOut;
  o.position = vec4f(0.0, 0.0, 0.0, 0.0); // w = 0 -> clipped, never rasterized
  o.world = vec3f(0.0);
  o.normal = vec3f(0.0, 0.0, 1.0);
  o.corner = vec2f(0.0);
  o.screenUv = vec2f(0.0);
  o.seed = 0.0;
  o.speed = 0.0;
  o.brightness = 0.0;
  o.occl = vec3f(1.0, 1.0, 0.0);
  return o;
}

fn rotateAxis(v: vec3f, axis: vec3f, angle: f32) -> vec3f {
  let c = cos(angle);
  let s = sin(angle);
  return v * c + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - c);
}

fn hashAxis(seed: f32) -> vec3f {
  let h = fract(sin(vec3f(seed * 12.9898, seed * 78.233, seed * 37.719)) * 43758.5453) * 2.0 - 1.0;
  return normalize(h + vec3f(1e-4, 0.0, 0.0));
}

fn flake(ii: u32, vi: u32, viewProj: mat4x4f) -> VSOut {
  let p = particles[ii];
  if (!(finite3(p.pos.xyz) && finite3(p.home.xyz) && finite3(p.normal.xyz) && isFiniteF(p.vel.w) && isFiniteF(p.normal.w))) {
    return hidden();
  }
  let seed = p.pos.w;
  let n0 = normalize(p.normal.xyz + vec3f(0.0, 0.0, 1e-5));
  let n = normalize(rotateAxis(n0, hashAxis(seed), p.vel.w));
  let helper = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(n.y) < 0.99);
  let t = normalize(cross(n, helper));
  let b = cross(n, t);
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  let c = corners[vi];
  let size = u.flakeSize * p.normal.w;
  let world = p.pos.xyz + (t * (c.x * 1.4) + b * (c.y * 0.8)) * size;
  let clip = viewProj * vec4f(world, 1.0);
  var o: VSOut;
  o.position = clip;
  o.world = world;
  // Displacement fade: a grain pushed off home drops its baked occlusion and
  // swaps the form normal for its spun random one, so a lifted interior grain
  // sparkles instead of rendering as a dark speck.
  var a = attribs[ii].xyz;
  if (!finite3(a)) { a = vec3f(1.0, 1.0, 0.0); }
  // Window starts above rest drift: curl alone holds grains ~0.018 (median)
  // to ~0.045 (p99) box heights off home, so 0..0.03 would fade them idle.
  let fade = smoothstep(0.04, 0.1, distance(p.pos.xyz, p.home.xyz));
  var randN = rotateAxis(hashAxis(seed * 1.618 + 0.37), hashAxis(seed), p.vel.w);
  if (dot(randN, u.camPos - world) < 0.0) { randN = -randN; }
  let m = mix(n0, randN, fade);
  o.normal = select(n0, normalize(m), dot(m, m) > 1e-8);
  o.occl = mix(clamp(a, vec3f(0.0), vec3f(1.0)), vec3f(1.0, 1.0, 0.0), fade);
  o.corner = c;
  let ndc = clip.xy / max(clip.w, 1e-5);
  o.screenUv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  o.seed = seed;
  o.speed = length(p.vel.xyz);
  o.brightness = p.home.w;
  return o;
}

@vertex
fn vsMain(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  return flake(ii, vi, u.viewProj);
}

@vertex
fn vsMirror(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  return flake(ii, vi, u.mirrorViewProj);
}

// Rounded-rect flake silhouette: > 1 outside.
fn shapeMask(corner: vec2f) -> f32 {
  return length(max(abs(corner) - vec2f(0.55), vec2f(0.0))) / 0.45;
}

fn shade(in: VSOut) -> vec3f {
  let V = normalize(u.camPos - in.world);
  // Form normal, no double-sided flip: back and interior grains seen through
  // gaps must stay on the shadow side.
  let N = normalize(in.normal);
  let L = normalize(u.keyDir);
  let Hv = normalize(L + V);
  let ao = in.occl.x;
  let shadow = in.occl.y;
  let depthFrac = in.occl.z;
  let facing = clamp(dot(N, V), 0.0, 1.0);
  let ndl = dot(N, L);
  let albedo = toLinear(u.albedo);

  // Key: wrap diffuse x baked self-shadow. Ambient: hemisphere, cool sky
  // above / warm floor bounce below, x baked AO, darker deep in the body.
  let key = clamp((ndl + 0.35) / 1.35, 0.0, 1.0) * shadow * u.keyIntensity;
  let hemi = mix(vec3f(0.30, 0.20, 0.14), vec3f(0.55, 0.75, 1.0), N.y * 0.5 + 0.5);
  let light = vec3f(key) + hemi * (u.ambient * ao * (1.0 - 0.6 * depthFrac));
  // Colour ramp: shadow -> deep teal, lit -> brand cyan; AgX rolls the
  // brightest toward white.
  let base = mix(vec3f(0.0, 0.16, 0.19), albedo, smoothstep(0.05, 0.8, dot(light, vec3f(1.0 / 3.0))));
  let diffuse = base * light * in.brightness * (1.0 - u.metallic);

  // Low-roughness normalized Blinn on the form normal: bevel ridges catch a
  // highlight line. Thin-film iridescence tints the specular only.
  let shin = mix(256.0, 12.0, u.roughness);
  let film = 0.5 + 0.5 * cos(6.28318 * (facing * 1.5 + in.seed * 0.35 + vec3f(0.0, 0.33, 0.67)));
  let specTint = mix(vec3f(1.0), albedo, u.metallic) * mix(vec3f(1.0), film * 1.6, u.iridescence);
  let spec = pow(max(dot(N, Hv), 0.0), shin) * (shin + 8.0) / 25.13
    * max(ndl, 0.0) * shadow * u.keyIntensity * u.specStrength;

  // Fresnel against a synthetic studio gradient (dark warm floor -> cool
  // softbox sky); the fluid is only a faint coloured light.
  let R = reflect(-V, N);
  let studio = mix(vec3f(0.03, 0.025, 0.02), vec3f(0.55, 0.65, 0.8), smoothstep(-0.3, 0.7, R.y));
  let F0 = mix(vec3f(0.04), albedo, u.metallic);
  let fresnel = F0 + (vec3f(1.0) - F0) * pow(1.0 - facing, 5.0);
  let env = studio * fresnel * (1.0 - u.roughness * 0.75) * ao;
  let fluidUv = clamp(in.screenUv + vec2f(N.x, -N.y) * 0.08, vec2f(0.0), vec2f(1.0));
  let fluid = toLinear(textureSampleLevel(fluidTex, samp, fluidUv, 0.0).rgb);
  let fluidLight = fluid * (base + fresnel) * u.envStrength;

  // Shimmer: a seeded share of grains twinkle; fast grains glint brighter.
  let glintPick = step(1.0 - u.twinkleShare, fract(in.seed * 13.7));
  let twinkle = pow(max(sin(u.time * (2.0 + fract(in.seed * 7.1) * 7.0) + in.seed * 100.0), 0.0), 24.0);
  let sparkle = glintPick * twinkle * 3.0;
  let motionGlint = 1.0 + min(u.glintGain * in.speed, 3.0);
  let rim = toLinear(u.rimColor) * pow(1.0 - facing, 3.0) * 0.4 * ao;

  var color = diffuse + specTint * spec * (1.0 + sparkle) * motionGlint + env + rim + fluidLight;

  let dist = length(u.camPos - in.world);
  let fogAmt = 1.0 - exp(-u.fogDensity * max(dist - u.fogStart, 0.0));
  let fogColor = toLinear(textureSampleLevel(fluidTex, samp, clamp(in.screenUv, vec2f(0.0), vec2f(1.0)), 0.0).rgb) * 0.6
    + vec3f(0.001, 0.0015, 0.0025);
  color = mix(color, fogColor, fogAmt);
  return safe3(color);
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  if (shapeMask(in.corner) > 1.0) { discard; }
  return vec4f(shade(in) * u.opacity, u.opacity);
}

// shortcut: mirror grains reuse the real camera's view vector for shading,
// so the reflection shows the camera-facing lighting; fine under a rough
// floor, revisit if the floor becomes a sharp mirror.
@fragment
fn fsMirror(in: VSOut) -> @location(0) vec4f {
  if (shapeMask(in.corner) > 1.0 || in.world.y < u.floorY) { discard; }
  return vec4f(shade(in) * u.opacity, u.opacity);
}
`;
