import { FRAME_STRUCT_WGSL } from '../frameUniforms.js';
import { COMMON_WGSL } from './common.wgsl.js';

// Lit beads. Each grain is a camera-facing disc, swept into a capsule along
// its screen motion this frame (slow beads stay round), opaque and
// depth-tested with a 4x MSAA edge. vsMirror/fsMirror draw the same
// beads reflected across the floor for the planar reflection target.
// Lighting treats the logo as one form: particles[i].normal is the bevel's
// form normal and attribs[i] the baked ao/shadow/depthFrac (volume.js); the
// shading normal mixes it with the bead's own sphere normal (beadiness), and
// a grain pushed off home fades to a pure lit sphere. Output is linear HDR
// (AgX later).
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
  @location(1) @interpolate(flat) formN: vec3f,
  @location(2) local: vec2f, // capsule coords in bead radii: x along the sweep
  @location(3) screenUv: vec2f,
  @location(4) @interpolate(flat) seed: f32,
  @location(5) @interpolate(flat) speed: f32,
  @location(6) @interpolate(flat) brightness: f32,
  @location(7) @interpolate(flat) occl: vec3f, // ao, shadow, depthFrac after the fade
  @location(8) @interpolate(flat) sweep: vec4f, // axis in (camRight, camUp), half-length in radii, fade
  @location(9) @interpolate(flat) center: vec4f, // bead centre (world), spin
};

// Smallest mean bead radius in target px: below this a disc can't look round.
const MIN_RADIUS_PX = 1.75;

fn hidden() -> VSOut {
  var o: VSOut;
  o.position = vec4f(0.0, 0.0, 0.0, 0.0); // w = 0 -> clipped, never rasterized
  o.world = vec3f(0.0);
  o.formN = vec3f(0.0, 0.0, 1.0);
  o.local = vec2f(0.0);
  o.screenUv = vec2f(0.0);
  o.seed = 0.0;
  o.speed = 0.0;
  o.brightness = 0.0;
  o.occl = vec3f(1.0, 1.0, 0.0);
  o.sweep = vec4f(1.0, 0.0, 0.0, 0.0);
  o.center = vec4f(0.0);
  return o;
}

// flip = (1, -1, 1) in the mirror pass: mirrorViewProj = viewProj * mirrorY,
// so offsetting along the y-flipped camRight/camUp lands, after the
// reflection, on the real camera's right/up, and reflected beads face the
// camera (stay round) exactly like the main ones.
fn bead(ii: u32, vi: u32, viewProj: mat4x4f, flip: vec3f) -> VSOut {
  let p = particles[ii];
  if (!(finite3(p.pos.xyz) && finite3(p.vel.xyz) && finite3(p.home.xyz) && finite3(p.normal.xyz) && isFiniteF(p.vel.w) && isFiniteF(p.normal.w))) {
    return hidden();
  }
  let C = p.pos.xyz;
  let clipC = viewProj * vec4f(C, 1.0);
  // Defensive: the range limit keeps beads off the lens, but never draw a
  // screen-filling disc if one ever gets there.
  if (clipC.w < 0.3) { return hidden(); }
  let seed = p.pos.w;
  let R = u.camRight;
  let U = u.camUp;

  // Sweep: project this frame's motion (vel * dt) to NDC, then back into the
  // camera plane at the bead's depth by inverting the 2x2 clip-xy map of
  // camRight/camUp (same map for the mirror pass, see flip above).
  let cR = (u.viewProj * vec4f(R, 0.0)).xy;
  let cU = (u.viewProj * vec4f(U, 0.0)).xy;
  let pxPerWorld = 0.5 * u.targetSize.y * length(cU) / clipC.w;
  let size = max(u.grainSize, MIN_RADIUS_PX / pxPerWorld);
  let r = size * p.normal.w;
  let det = cR.x * cU.y - cR.y * cU.x;
  let prev = viewProj * vec4f(C - p.vel.xyz * u.frameDt, 1.0);
  var ax = vec2f(1.0, 0.0);
  var halfLen = 0.0;
  if (prev.w > 1e-4 && abs(det) > 1e-8) {
    let d = clipC.xy / clipC.w - prev.xy / prev.w;
    let ab = vec2f(cU.y * d.x - cU.x * d.y, cR.x * d.y - cR.y * d.x) * (clipC.w / det);
    let len = length(ab);
    // Half a radius of dead zone keeps drifting beads round; capped at 8.5
    // mean radii, ~10 CSS px at the default size on the logo plane.
    let sweepLen = min(max(len - 0.5 * r, 0.0), 8.5 * size);
    if (finite3(vec3f(ab, len)) && sweepLen > 0.0) {
      ax = ab / len;
      halfLen = 0.5 * sweepLen / r;
    }
  }
  let axisW = ax.x * R + ax.y * U;
  let perpW = ax.x * U - ax.y * R;

  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)
  );
  // 1.5 radii: room for the outer half of the ~1 px coverage edge.
  let c = corners[vi] * vec2f(1.5 + halfLen, 1.5);
  // Capsule spans from the bead back along its motion (the swept disc).
  let offset = (axisW * (c.x - halfLen) + perpW * c.y) * r;
  let world = C + flip * offset;
  let clip = viewProj * vec4f(world, 1.0);

  var o: VSOut;
  o.position = clip;
  o.world = world;
  o.formN = normalize(p.normal.xyz + vec3f(0.0, 0.0, 1e-5));
  o.local = c;
  // Displacement fade: a grain pushed off home drops its baked occlusion and
  // turns into a pure lit sphere, so a lifted interior grain reads as a bead,
  // not a dark speck.
  var a = attribs[ii].xyz;
  if (!finite3(a)) { a = vec3f(1.0, 1.0, 0.0); }
  // Window starts above rest drift: curl alone holds grains ~0.018 (median)
  // to ~0.045 (p99) box heights off home, so 0..0.03 would fade them idle.
  let fade = smoothstep(0.04, 0.1, distance(C, p.home.xyz));
  o.occl = mix(clamp(a, vec3f(0.0), vec3f(1.0)), vec3f(1.0, 1.0, 0.0), fade);
  o.sweep = vec4f(ax, halfLen, fade);
  o.center = vec4f(C, p.vel.w);
  let ndc = clip.xy / max(clip.w, 1e-5);
  o.screenUv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  o.seed = seed;
  o.speed = length(p.vel.xyz);
  o.brightness = p.home.w;
  return o;
}

@vertex
fn vsMain(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  return bead(ii, vi, u.viewProj, vec3f(1.0));
}

@vertex
fn vsMirror(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  return bead(ii, vi, u.mirrorViewProj, vec3f(1.0, -1.0, 1.0));
}

// Nearest point on the capsule's core segment -> disc coords in radii.
fn capsuleDisc(local: vec2f, halfLen: f32) -> vec2f {
  return vec2f(local.x - clamp(local.x, -halfLen, halfLen), local.y);
}

// Screen-space dither threshold (interleaved gradient noise).
fn ign(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

// ~1 px antialiased capsule edge; call before any discard (fwidth).
fn coverage(q: vec2f) -> f32 {
  let d = length(q);
  return clamp((1.0 - d) / max(fwidth(d), 1e-4) + 0.5, 0.0, 1.0);
}

// Shading normal: form normal mixed with the bead's sphere normal (disc
// coords + sqrt(1 - r^2) toward the camera), and pure sphere once displaced.
fn beadNormal(in: VSOut, q: vec2f) -> vec3f {
  let ax = in.sweep.xy;
  let qw = (q.x * ax.x - q.y * ax.y) * u.camRight + (q.x * ax.y + q.y * ax.x) * u.camUp;
  let toCam = normalize(u.camPos - in.center.xyz);
  let sphereN = normalize(qw + toCam * sqrt(max(1.0 - dot(q, q), 0.0)) + toCam * 1e-4);
  let m = mix(mix(in.formN, sphereN, u.beadiness), sphereN, in.sweep.w);
  return select(sphereN, normalize(m), dot(m, m) > 1e-6);
}

fn shade(in: VSOut, N: vec3f) -> vec3f {
  let V = normalize(u.camPos - in.world);
  // N leans on the form normal with no double-sided flip: back and interior
  // grains seen through gaps must stay on the shadow side.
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

  // Low-roughness normalized Blinn on the shading normal: bevel ridges catch
  // a highlight line, loose beads a specular dot. Thin-film iridescence tints the specular only.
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

  // Shimmer: a seeded share of beads flash briefly (sharp ~5% duty pulse,
  // phase nudged by spin so moving beads flash off-beat), added on top of the
  // shading so each flash is one bright bead; fast beads glint brighter.
  let glintPick = step(1.0 - u.twinkleShare, fract(in.seed * 13.7));
  let phase = u.time * (1.5 + fract(in.seed * 7.1) * 4.0) + in.seed * 100.0 + in.center.w;
  let flash = glintPick * pow(max(sin(phase), 0.0), 64.0) * 4.0 * ao * shadow;
  let motionGlint = 1.0 + min(u.glintGain * in.speed, 3.0);
  let rim = toLinear(u.rimColor) * pow(1.0 - facing, 3.0) * 0.4 * ao;

  var color = diffuse + specTint * (spec * motionGlint + flash) + env + rim + fluidLight;

  let dist = length(u.camPos - in.world);
  let fogAmt = 1.0 - exp(-u.fogDensity * max(dist - u.fogStart, 0.0));
  let fogColor = toLinear(textureSampleLevel(fluidTex, samp, clamp(in.screenUv, vec2f(0.0), vec2f(1.0)), 0.0).rgb) * 0.6
    + vec3f(0.001, 0.0015, 0.0025);
  color = mix(color, fogColor, fogAmt);
  return safe3(color);
}

// Which of the pixel's 4 MSAA samples the capsule covers (the standard 4x
// sample positions); call before any discard (derivatives).
fn sampleCoverage(in: VSOut) -> u32 {
  let dx = dpdx(in.local);
  let dy = dpdy(in.local);
  var offsets = array<vec2f, 4>(
    vec2f(-0.125, -0.375), vec2f(0.375, -0.125), vec2f(-0.375, 0.125), vec2f(0.125, 0.375)
  );
  var mask = 0u;
  for (var i = 0u; i < 4u; i++) {
    let q = capsuleDisc(in.local + dx * offsets[i].x + dy * offsets[i].y, in.sweep.z);
    if (dot(q, q) < 1.0) { mask |= 1u << i; }
  }
  return mask;
}

struct GrainOut {
  @location(0) color: vec4f,
  @builtin(sample_mask) mask: u32,
};

// Opaque and depth-writing, no sorting: the rim is smoothed by per-sample
// coverage, never partial alpha, so a rim drawn first can't punch a
// see-through hole into a bead behind it.
@fragment
fn fsMain(in: VSOut) -> GrainOut {
  let mask = sampleCoverage(in);
  // Below the floor is never drawn (compute lands beads on it; safety).
  if (mask == 0u || in.world.y < u.floorY) { discard; }
  let q = capsuleDisc(in.local, in.sweep.z);
  return GrainOut(vec4f(shade(in, beadNormal(in, q)) * u.opacity, u.opacity), mask);
}

// The reflection target has one sample and is blurred by the floor, so its
// ~1 px rim is a screen-door (dithered discard against coverage).
// shortcut: mirror grains reuse the real camera's view vector for shading,
// so the reflection shows the camera-facing lighting; fine under a rough
// floor, revisit if the floor becomes a sharp mirror.
@fragment
fn fsMirror(in: VSOut) -> @location(0) vec4f {
  let q = capsuleDisc(in.local, in.sweep.z);
  let cov = coverage(q);
  if (cov <= ign(in.position.xy) || in.world.y < u.floorY) { discard; }
  // Reflection dies out with the bead's height above the floor (rgb and
  // alpha: the floor reads refl.a).
  let fade = exp(-u.reflectionFalloff * max(in.center.y - u.floorY, 0.0));
  let a = u.opacity * fade;
  return vec4f(shade(in, beadNormal(in, q)) * a, a);
}
`;
