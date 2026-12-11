import { FRAME_STRUCT_WGSL } from '../frameUniforms.js';
import { COMMON_WGSL } from './common.wgsl.js';

// Lit flakes. Each grain is a small quad lying perpendicular to its normal,
// rotated by its spin about a seeded axis. vsMirror/fsMirror draw the same
// grains reflected across the floor for the planar reflection target.
export const GRAINS_WGSL = /* wgsl */ `
${FRAME_STRUCT_WGSL}
${COMMON_WGSL}
struct Particle { pos: vec4f, vel: vec4f, home: vec4f, normal: vec4f };
@group(0) @binding(0) var<uniform> u: Frame;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var fluidTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) corner: vec2f,
  @location(3) screenUv: vec2f,
  @location(4) @interpolate(flat) seed: f32,
  @location(5) @interpolate(flat) speed: f32,
  @location(6) @interpolate(flat) brightness: f32,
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
  if (!(finite3(p.pos.xyz) && finite3(p.normal.xyz) && isFiniteF(p.vel.w) && isFiniteF(p.normal.w))) {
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
  o.normal = n;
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
  var N = normalize(in.normal);
  if (dot(N, V) < 0.0) { N = -N; } // double-sided flakes
  let L = normalize(u.keyDir);
  let H = normalize(L + V);
  let facing = clamp(dot(N, V), 0.0, 1.0);
  let diffuse = max(dot(N, L), 0.0);
  let highlight = pow(max(dot(N, H), 0.0), mix(256.0, 12.0, u.roughness));

  // Thin-film-style hue rotation with viewing angle, folded into specular.
  let film = 0.5 + 0.5 * cos(6.28318 * (facing * 1.5 + in.seed * 0.35 + vec3f(0.0, 0.33, 0.67)));
  let base = mix(vec3f(0.04), u.albedo, u.metallic);
  let specColor = base * mix(vec3f(1.0), film * 1.6, u.iridescence);
  let fresnel = specColor + (vec3f(1.0) - specColor) * pow(1.0 - facing, 5.0);

  // Environment: dark sky gradient + the live fluid, offset along the
  // reflected vector so flakes mirror the smoke being stirred.
  let R = reflect(-V, N);
  let envUv = clamp(in.screenUv + vec2f(R.x, -R.y) * 0.08, vec2f(0.0), vec2f(1.0));
  let fluid = textureSampleLevel(fluidTex, samp, envUv, 0.0).rgb;
  let sky = mix(vec3f(0.015, 0.02, 0.035), vec3f(0.10, 0.14, 0.20), clamp(R.y * 0.5 + 0.5, 0.0, 1.0));
  let env = sky + fluid * u.envStrength;

  // Shimmer: a seeded share of grains twinkle; fast grains glint brighter.
  let glintPick = step(1.0 - u.twinkleShare, fract(in.seed * 13.7));
  let twinkle = pow(max(sin(u.time * (2.0 + fract(in.seed * 7.1) * 7.0) + in.seed * 100.0), 0.0), 24.0);
  let sparkle = glintPick * twinkle * 3.0;
  let motionGlint = 1.0 + min(u.glintGain * in.speed, 3.0);
  let rim = u.rimColor * pow(1.0 - facing, 3.0) * 0.6;

  var color = u.albedo * in.brightness * (1.0 - u.metallic) * (0.22 + 0.9 * diffuse)
    + specColor * highlight * (1.0 + sparkle) * motionGlint
    + env * fresnel * (1.0 - u.roughness * 0.75)
    + rim;

  let dist = length(u.camPos - in.world);
  let fogAmt = 1.0 - exp(-u.fogDensity * max(dist - u.fogStart, 0.0));
  let fogColor = textureSampleLevel(fluidTex, samp, clamp(in.screenUv, vec2f(0.0), vec2f(1.0)), 0.0).rgb * 0.6
    + vec3f(0.01, 0.015, 0.025);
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
