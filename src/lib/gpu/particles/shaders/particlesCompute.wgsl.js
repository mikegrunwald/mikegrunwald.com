import { COMMON_WGSL } from './common.wgsl.js';
// Compute-shader particle simulation (spring return-home, damping, curl-noise
// idle drift). Runs as a gpu-curtains `ComputePass` writing the storage buffer
// that particles/heroRenderer.js reads (grains.wgsl.js binds this
// WritableBufferBinding's raw GPUBuffer as read-only storage and pulls
// per-grain instances in the vertex stage) — see LogoParticlesScene.js header
// comment for the buffer-sharing mechanism.
// [Legacy note: the original render `Plane` and its `BufferBinding`
// counterpart are REMOVED, as is the later 2D sprite renderer. The
// interleaved layout (now 64 B/particle, see below) is still
// load-bearing for both sides.]
//
// [VERIFY-API] Storage struct/binding declaration — SAME auto-interleave
// mechanism as the removed render side used (particles.wgsl.js, deleted in
// Phase 2b / LogoParticlesScene.js [VERIFY-API #2], now historical): the
// four `array<vec4f>` struct fields (pos, vel, home,
// normal) passed to the `WritableBufferBinding` constructed in
// LogoParticlesScene.js are auto-interleaved by gpu-curtains into
//   struct Particles { pos: vec4f, vel: vec4f, home: vec4f, normal: vec4f };
//   @group(x) @binding(y) var<storage, read_write> particles: array<Particles>;
// We do NOT declare either the struct or the binding variable here — do not
// redeclare `particles`, and access instances as `particles[i]` (locked
// 64 B/particle layout, no `.elements` wrapper).
//
// [VERIFY-API] `sim` uniform struct — declared via the ComputePass's
// `uniforms: { sim: { struct: {...} } }` constructor param in
// LogoParticlesScene.js, which gpu-curtains auto-generates as
//   struct Sim { dt: f32, time: f32, ... };
//   @group(x) @binding(y) var<uniform> sim: Sim;
// and auto-injects into the compute shader head (same
// BufferBinding.mjs#setWGSLFragment / ComputePipelineEntry.mjs#patchShaders
// mechanism proven for uniforms elsewhere in this codebase, e.g. GrainPass.js
// `params`). We do not declare `struct Sim` or `var sim` ourselves.
//
// [VERIFY-API] Compute entry-point builtins — unlike a render `Plane`'s
// `Geometry`, which auto-injects an `Attributes` struct carrying
// `@builtin(vertex_index)`/`@builtin(instance_index)` (see particles.wgsl.js
// [VERIFY-API]) [Phase 2b update: that Plane and particles.wgsl.js are
// REMOVED; kept as historical contrast only], `ComputePipelineEntry.mjs#patchShaders` (dist/esm/core/
// pipelines/ComputePipelineEntry.mjs) ONLY prepends binding struct/variable
// WGSL fragments to the shader head — it injects no entry-function signature
// or builtin-param struct of its own. So declaring
// `@builtin(global_invocation_id) id: vec3u` as a plain function parameter
// here (matching the brief's draft) is correct and does not collide with
// anything gpu-curtains generates.
//
// sim uniform struct (3D hero): dt, time, spring, damping, curl*, pointer*, coupling,
// boxHeightPx, spin*, tanHalfFov, viewProj, camPos/Right/Up/Forward, canvasSize
// (CSS px), fluidTexel, clampExtent, scatter, scatterZ, follow, reach, floorY — see
// LogoParticlesScene.js.
//
// [VERIFY-API] `fluidVelocity`/`fluidSampler` bindings — declared via the
// ComputePass's `textures`/`samplers` constructor params in
// LogoParticlesScene.js (gpu-curtains `Texture`/`Sampler` instances, NOT raw
// GPUTexture/GPUSampler — see types/Materials.d.ts `MaterialInputBindingsParams`).
// `Material.mjs#addTexture`/`#addSampler` only bind a texture/sampler into the
// bind group if its `name` string appears in `options.shaders.compute.code`
// (confirmed: the same reachability check also scans `.compute.code`, not
// just vertex/fragment), so declaring `textureSampleLevel(fluidVelocity,
// fluidSampler, ...)` below is sufficient — we do not declare `var
// fluidVelocity`/`var fluidSampler` ourselves, gpu-curtains auto-injects them
// (`getTextureBindingWGSLVarType`: default `type: 'texture'` + rg16float ->
// `var fluidVelocity: texture_2d<f32>;`, filterable since rg16float supports
// linear sampling). A `Texture`'s default `visibility` is `['fragment']`
// only (types/Textures.d.ts `TextureVisibility`) — LogoParticlesScene passes
// `visibility: ['compute']` explicitly when constructing it, or the compute
// bind-group layout would omit the entry entirely and the pipeline would fail
// to compile/bind.
// 3D hero sim (2026-12). gpu-curtains injects, from LogoParticlesScene.js:
//   struct Particles { pos: vec4f, vel: vec4f, home: vec4f, normal: vec4f };
//   var<storage, read_write> particles: array<Particles>;
//   struct Sim {...}; var<uniform> sim: Sim;
//   var fluidVelocity: texture_2d<f32>; var fluidSampler: sampler;
// The fluid and pointer terms are the WGSL twins of particles/forces.js —
// keep them in lock-step (forces.test.js is the parity proof).
export const PARTICLES_COMPUTE = /* wgsl */ `
${COMMON_WGSL}

fn hash33(p: vec3f) -> vec3f {
  let q = vec3f(
    dot(p, vec3f(127.1, 311.7, 74.7)),
    dot(p, vec3f(269.5, 183.3, 246.1)),
    dot(p, vec3f(113.5, 271.9, 124.6))
  );
  return -1.0 + 2.0 * fract(sin(q) * 43758.5453123);
}

fn noise3(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = dot(hash33(i + vec3f(0.0, 0.0, 0.0)), f - vec3f(0.0, 0.0, 0.0));
  let n100 = dot(hash33(i + vec3f(1.0, 0.0, 0.0)), f - vec3f(1.0, 0.0, 0.0));
  let n010 = dot(hash33(i + vec3f(0.0, 1.0, 0.0)), f - vec3f(0.0, 1.0, 0.0));
  let n110 = dot(hash33(i + vec3f(1.0, 1.0, 0.0)), f - vec3f(1.0, 1.0, 0.0));
  let n001 = dot(hash33(i + vec3f(0.0, 0.0, 1.0)), f - vec3f(0.0, 0.0, 1.0));
  let n101 = dot(hash33(i + vec3f(1.0, 0.0, 1.0)), f - vec3f(1.0, 0.0, 1.0));
  let n011 = dot(hash33(i + vec3f(0.0, 1.0, 1.0)), f - vec3f(0.0, 1.0, 1.0));
  let n111 = dot(hash33(i + vec3f(1.0, 1.0, 1.0)), f - vec3f(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  );
}

fn potential(p: vec3f) -> vec3f {
  return vec3f(noise3(p), noise3(p + vec3f(31.4, 17.1, 5.9)), noise3(p + vec3f(-12.7, 44.3, 23.1)));
}

// Stable per-grain random unit vector (seed is 0..2pi).
fn hashUnit3(seed: f32) -> vec3f {
  let h = hash33(vec3f(seed, seed * 1.731, seed * 2.417));
  return h / max(length(h), 1e-4);
}

// Divergence-free 3D drift: curl of a vector noise potential.
fn curlNoise3(p: vec3f) -> vec3f {
  let e = 0.01;
  let dx = vec3f(e, 0.0, 0.0);
  let dy = vec3f(0.0, e, 0.0);
  let dz = vec3f(0.0, 0.0, e);
  let px0 = potential(p - dx);
  let px1 = potential(p + dx);
  let py0 = potential(p - dy);
  let py1 = potential(p + dy);
  let pz0 = potential(p - dz);
  let pz1 = potential(p + dz);
  let x = (py1.z - py0.z) - (pz1.y - pz0.y);
  let y = (pz1.x - pz0.x) - (px1.z - px0.z);
  let z = (px1.y - px0.y) - (py1.x - py0.x);
  return vec3f(x, y, z) / (2.0 * e);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&particles)) { return; }

  var p = particles[i];
  var pos = p.pos.xyz;
  let home = p.home.xyz;
  let seed = p.pos.w;

  // Follow: spin is a low-passed speed (grows with |vel|, decays at
  // spinDecay), so a grain the fluid is carrying gets a softer spring and
  // rides the flow, then firms up and returns once it slows. follow = 0
  // gives the plain spring.
  // Legacy parity recipe (44f1d5d force path): spring 2.0, damping 1.3,
  // curlStrength 0.06, scatter 0, scatterZ 0, follow 0. The range limit below
  // only acts beyond 0.7 box heights, so it does not affect that comparison.
  let toHome = home - pos;
  let carry = 1.0 / (1.0 + sim.follow * max(p.vel.w, 0.0));
  var force = toHome * sim.spring * carry;
  let drift = curlNoise3(pos * sim.curlScale + vec3f(sim.time * sim.curlSpeed, seed, seed * 0.37));
  force += drift * vec3f(1.0, 1.0, sim.curlDepth) * sim.curlStrength;

  let preScreen = force;
  // Screen-space terms (forces.js twins): project, then convert screen px
  // to world units at this grain's view depth along camera right/up.
  let clip = sim.viewProj * vec4f(pos, 1.0);
  let viewZ = dot(pos - sim.camPos, sim.camForward);
  if (clip.w > 1e-4 && viewZ > 1e-4) {
    let ndc = clip.xy / clip.w;
    let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    let worldPerPx = 2.0 * viewZ * sim.tanHalfFov / sim.canvasSize.y;

    if (sim.coupling > 0.0) {
      // Sim-texel units/s -> uv/s -> CSS px/s (y down), as the 2D field did.
      let v = textureSampleLevel(fluidVelocity, fluidSampler, uv, 0.0).xy;
      let vPx = v * sim.fluidTexel * sim.canvasSize;
      force += (vPx.x * sim.camRight - vPx.y * sim.camUp) * (sim.coupling * worldPerPx);
    }

    if (sim.pointerActive > 0.5) {
      let grainPx = uv * sim.canvasSize;
      let d = (grainPx - sim.pointer) / sim.boxHeightPx;
      let dist = length(d);
      if (dist < sim.pointerRadius) {
        let fall = 1.0 - dist / sim.pointerRadius;
        let n = normalize(d + vec2f(1e-5));
        let mag = fall * fall * sim.pointerForce * (0.35 + sim.pointerVel) * sim.boxHeightPx * worldPerPx;
        force += (n.x * sim.camRight - n.y * sim.camUp) * mag;
      }
    }
  }

  // Scatter: the frame's screen-space push F (fluid + pointer, above) also
  // throws the grain along a per-grain random direction and in depth, front
  // grains toward the camera, back grains away (20% flipped at random).
  // scatter = scatterZ = 0 leaves exactly the forces.js twin terms.
  let F = force - preScreen;
  let zSign = select(-1.0, 1.0, p.normal.z >= 0.0) * select(1.0, -1.0, fract(seed * 91.73) < 0.2);
  force += length(F) * (sim.scatter * hashUnit3(seed) - sim.scatterZ * zSign * sim.camForward);

  var vel = p.vel.xyz + force * sim.dt;
  vel *= max(0.0, 1.0 - sim.damping * sim.dt);
  pos += vel * sim.dt;

  // Range limit: each grain may roam an ellipsoid around its own home
  // (radius 1 box height, 0.6 in depth so beads never reach the lens).
  // Past 0.7 the outward part of its velocity is bled off, all of it by the
  // rim. Per-grain bounds have no shared plane, so thrown grains no longer
  // pool on the clamp box walls whatever the fluid does. sim.reach scales the
  // ellipsoid: 1 normally, large during the gather intro so the scattered
  // start isn't snapped back to the logo.
  let off = (pos - home) * vec3f(1.0, 1.0, 1.0 / 0.6) / max(sim.reach, 1e-3);
  let reach = length(off);
  if (reach > 0.7) {
    let outDir = normalize(off * vec3f(1.0, 1.0, 1.0 / 0.6));
    let bleed = smoothstep(0.7, 1.0, reach);
    vel -= outDir * max(dot(vel, outDir), 0.0) * bleed;
    pos = home + (pos - home) * min(1.0, 1.0 / reach);
  }

  var spin = p.vel.w + length(vel) * sim.spinGain * sim.dt;
  spin *= max(0.0, 1.0 - sim.spinDecay * sim.dt);

  // Defensive clamp (Phase 2b): never let a bad value escape into the draw.
  if (!(finite3(pos) && finite3(vel) && isFiniteF(spin))) {
    pos = home;
    vel = vec3f(0.0);
    spin = 0.0;
  }
  pos = clamp(pos, -sim.clampExtent, sim.clampExtent);

  // Floor: beads land and skid instead of sinking through (the old "line"
  // where grains crossed the reflection plane). r stays under the 0.005 gap
  // between floorY and the lowest home, so rest grains are never lifted.
  let r = 0.004;
  if (pos.y < sim.floorY + r) {
    // Skid friction only on a downward impact; per-second so it matches at
    // any refresh rate (9.75 = the old 0.85 per step at 60 Hz).
    if (vel.y < 0.0) {
      let k = exp(-9.75 * sim.dt);
      vel = vec3f(vel.x * k, -vel.y * 0.3, vel.z * k);
    }
    pos.y = sim.floorY + r;
  }

  p.pos = vec4f(pos, seed);
  p.vel = vec4f(vel, spin);
  particles[i] = p;
}
`;
