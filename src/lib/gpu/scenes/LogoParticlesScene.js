// === Hero 3D grains (2026-12, docs/superpowers/specs/2026-12-11-hero-3d-grains-design.md) ===
// The notes below (gpu-curtains API resolutions #1-#17) remain accurate for
// the ComputePass, WritableBufferBinding, fluid-velocity Texture/Sampler and
// FullscreenPlane composite bridge, which this scene still uses unchanged.
// Notes describing the 2D sprite render path, `logoLocalToNdc`,
// particleRenderer.js and the NDC-shift tilt are HISTORICAL: the renderer is
// now particles/heroRenderer.js (raw WebGPU, own camera from
// particles/camera.js fitted to the DOM box every frame) and tilt is a camera
// orbit. Particle layout is now 64 B: pos/vel/home/normal as vec4f.
//
// gpu-curtains 0.16.3 API resolution notes (Task 4, [VERIFY-API] markers from
// task-4-brief.md). Verified against node_modules/gpu-curtains/dist/types/**/*.d.ts
// (shapes) and the corresponding dist/esm/**/*.mjs runtime source (actual
// generation/behavior — types alone don't show it). Tasks 5-8 build directly
// on these; re-verify against the installed version before trusting them if
// gpu-curtains gets bumped.
//
// 1. Instancing on a `Plane` — `instancesCount` is a top-level `Plane`/
//    `PlaneGeometry` constructor param, not nested under `geometry`.
//    PlaneParams extends PlaneGeometryParams extends GeometryBaseParams =
//    `Omit<Partial<GeometryOptions>, 'verticesOrder'>`, and `GeometryOptions`
//    declares `instancesCount: number` (types/Geometries.d.ts). Runtime default
//    is `1` (PlaneGeometry.mjs constructor: `instancesCount = 1`). So
//    `new Plane(engine.curtains, element, { instancesCount: this.params.count, ... })`
//    is correct as drafted. Default `widthSegments`/`heightSegments` are both
//    `1`, giving a single indexed quad (4 vertices) per instance — exactly the
//    sprite base geometry we want; no need to pass either.
//    [Task 2 update: the projected `Plane` described here has been REMOVED —
//    see the Task 2 block below. Kept for history/context on the buffer
//    layout it established, which the new unprojected renderer still uses.]
//
// 2. Storage buffer shape — THE BIGGEST DEVIATION FROM THE BRIEF'S DRAFT.
//    `storages` is `Record<bindingName, BufferBindingParams>` (types/BindGroups.d.ts
//    `ReadWriteInputBindings`), and `BufferBindingParams.struct` is
//    `Record<string, Input>` where each `Input` is `{ type, value }` — there is
//    NO top-level `value` on the binding itself (the brief's draft
//    `storages: { particles: { value: data } }` shape does not exist).
//    For a LOCKED interleaved-struct-per-instance (AoS) layout, the correct
//    gpu-curtains pattern is FOUR separate flat arrays, one per field, each
//    typed `array<vec2f>` and each of length `count * 2`:
//      struct: {
//        pos:  { type: 'array<vec2f>', value: posArr  },
//        vel:  { type: 'array<vec2f>', value: velArr  },
//        home: { type: 'array<vec2f>', value: homeArr },
//        seed: { type: 'array<vec2f>', value: seedArr },
//      }
//    BufferBinding.mjs#setInputsAlignment detects >1 array-typed struct fields
//    of matching element counts and auto-interleaves them into a single AoS
//    GPU buffer (comment: "Used to compute alignment when dealing with arrays
//    of Struct") — i.e. gpu-curtains does the AoS packing FOR us from four
//    caller-supplied SoA arrays; we do not build the interleaved Float32Array
//    by hand. setWGSLFragment's WGSL generation has TWO branches depending on
//    whether any plain (non-array) fields are mixed in alongside the array
//    fields: mixed → wraps the array in an `{ elements: array<...> }`
//    container struct; ALL-array (our case, all 4 fields are `array<vec2f>`)
//    → generates the struct directly with no wrapper:
//      struct Particles { pos: vec2f, vel: vec2f, home: vec2f, seed: vec2f };
//      @group(x) @binding(y) var<storage, read> particles: array<Particles>;
//    (Confirmed empirically, not just by reading source: an earlier version
//    of this file assumed the wrapped form and got a real WGSL compile error
//    — "cannot index into expression of type 'array<Particles>'" — from
//    trying `particles.elements[i]` against this actually-generated type.)
//    Field declaration order matches struct-object key insertion order
//    (pos, vel, home, seed) — confirmed by tracing `Object.keys(this.inputs)`
//    through `setInputsAlignment`. Access in the shader is
//    `particles[instanceIndex].pos` etc, exactly matching the brief's
//    original shader draft (no fix needed there, despite the storages param
//    shape underneath it being wrong — see above).
//    The struct TYPE name ("Particles") and the binding VARIABLE name
//    ("particles") differ only in case: `toKebabCase` in gpu-curtains'
//    utils.mjs is actually PascalCase despite the name
//    (`camelCase.charAt(0).toUpperCase() + camelCase.slice(1)`), so a
//    same-named binding key never collides with its own generated struct
//    type — no `label` override needed. (Also already proven safe in the
//    uniform case by GrainPass.js's `uniforms: { params: {...} }`, which
//    generates `struct Params {...}; var<uniform> params: Params;`.)
//    `usage: ['storage']` is NOT needed: BindGroup.mjs#createBindingBuffer
//    unconditionally includes `binding.bindingType` ("storage", from the
//    `storages` vs `uniforms` key) in the GPUBuffer usage flags regardless of
//    the `usage` option, so it would be redundant.
//    `access: 'read'` is the BufferBinding constructor default; passed
//    explicitly below only for documentation (Task 5's compute pass will flip
//    its own binding to `read_write`, this render-side binding stays `read`).
//
// 3. Default Plane vertex shader matrix/position chunk —
//    `getOutputPosition(position: vec3f) -> vec4f` (core/shaders/chunks/vertex/
//    head/get-position-helpers.mjs), auto-injected into every vertex shader
//    head by RenderPipelineEntry.mjs#patchShaders:
//      fn getOutputPosition(position: vec3f) -> vec4f {
//        return camera.projection * camera.view * matrices.model * vec4f(position, 1.0);
//      }
//    The `Attributes` struct (Geometry.mjs#setWGSLFragment) is likewise
//    auto-injected and provides `@location(0) position: vec3f` / `uv: vec2f`
//    (PlaneGeometry.mjs's default attribute names) plus
//    `@builtin(vertex_index)`/`@builtin(instance_index)` fields ON the struct
//    itself — we do not declare either struct ourselves in particles.wgsl.js,
//    and (confirmed via a real compile error, "'@builtin(instance_index)'
//    appears multiple times as pipeline input") must NOT also declare a
//    separate `@builtin(instance_index)` function parameter; instance index
//    is read as `attributes.instanceIndex`.
//    [Task 2 update: no longer relevant — the render path no longer uses a
//    gpu-curtains Plane/Geometry at all, see the Task 2 block below.]
//
// 4. `plane.domElement.boundingRect` fields (needed by Task 6's coordinate
//    transform) — `DOMElementBoundingRect extends RectCoords, RectBBox,
//    DOMPosition` (core/DOM/DOMElement.d.ts): `{ top, right, bottom, left,
//    width, height, x, y }`, all CSS-pixel numbers (RectCoords: top/right/
//    bottom/left; RectBBox adds width/height; DOMPosition adds x/y). Standard
//    DOMRect-shaped object.
//    DOMObject3D.mjs#documentToWorldSpace confirms the DOM-sync mechanism:
//    the mesh's world position is computed from `this.boundingRect` relative
//    to `this.renderer.boundingRect` (the renderer's OWN canvas bounding
//    rect) — i.e. the synced DOM element's on-screen rect must overlap the
//    WebGPU canvas's on-screen rect for the mesh to be visible at all. This is
//    why the dev route's `[data-gpu-logo]` box is positioned to overlap the
//    fluid canvas (see +page.svelte `.logo-host`), not placed in a separate
//    page section the way Task 3's temp bake-check canvas was.
//    [Task 2 update: there is no more `plane.domElement` — this scene now
//    reads `element.getBoundingClientRect()` directly every frame (see the
//    Task 2 block below), which returns the identical CSS-px DOMRect shape.]
//
// 5. Draw order vs the fluid's FullscreenPlane — `renderOrder` is a real
//    `MeshBaseParams`/`MeshBaseRenderParams` field, but it does not need to do
//    the work here. Scene.mjs's own stacking order (JSDoc + the
//    `renderPassEntries` sort passes) draws, in order: (1) ComputePass,
//    (2) pingPong, (3) opaque UNPROJECTED meshes (FullscreenPlane / RenderBundle),
//    (4) transparent UNPROJECTED meshes, (5) prePass ShaderPass, (6) opaque
//    PROJECTED meshes (Mesh/DOMMesh/Plane), (7) transparent PROJECTED meshes.
//    FluidScene's display mesh is a `FullscreenPlane` (unprojected, category
//    3/4); this scene's particle field is a `Plane`/DOMMesh (projected,
//    category 6/7) — so it structurally draws AFTER the fluid regardless of
//    `renderOrder` value. The grain ShaderPass is a separate post-processing
//    pass applied to the whole composited canvas texture afterward (already
//    proven in Phase 1 per GrainPass.js), so it draws after both. `renderOrder:
//    1` is kept below purely as documentation of intent, not because it
//    changes behavior.
//    [Task 2 update: the particle field is now ALSO a `FullscreenPlane`
//    (category 3/4, same as the fluid's), so `renderOrder` now DOES do real
//    work — see Task 2 note below on ordering within that category.]

// --- Task 5 additions: [VERIFY-API] resolution notes ---------------------
// (Task 5, [VERIFY-API] markers from p2-task-5-brief.md.) Verified against
// node_modules/gpu-curtains/dist/types/**/*.d.ts and the
// corresponding dist/esm/**/*.mjs runtime source.
//
// 6. Sharing the particle storage buffer between the render `Plane` and a
//    compute-shader `ComputePass` — THE CORE OF THIS TASK.
//    `WritableBufferBinding.mjs`'s constructor UNCONDITIONALLY overwrites its
//    own params before calling `super()`: `bindingType = "storage";
//    visibility = ["compute"];` (no `??` guard — any `visibility` passed in
//    is discarded). This means a `WritableBufferBinding` (`access:
//    'read_write'`, required for the compute shader to write) can NEVER be
//    visible to the vertex stage, and the render Plane's vertex shader reads
//    `particles[attributes.instanceIndex]` (see particles.wgsl.js). WebGPU
//    itself independently forbids a `storage` (read/write) buffer binding
//    from being visible to the vertex stage at all (only `read-only-storage`
//    is legal there) — so the SAME `WritableBufferBinding` instance literally
//    cannot be handed to both the Plane and the ComputePass; two different
//    binding objects are required, one per access level.
//    The documented mechanism for that split is `BufferBindingParams.buffer`
//    ("Optional already existing Buffer to use instead of creating a new
//    one. Allow to reuse an already created Buffer but with different read
//    or visibility values, or with a different WGSL struct." —
//    BufferBinding.d.ts). `BufferBinding`'s constructor does
//    `this.buffer = this.options.buffer ?? new Buffer()` (BufferBinding.mjs)
//    — passing an existing binding's `.buffer` (its `Buffer` wrapper, not a
//    raw `GPUBuffer`) makes the two `BufferBinding`/`WritableBufferBinding`
//    instances share the literal same `Buffer` object. `BindGroup.mjs`'s
//    `fillEntries()` only calls `createBindingBuffer` (which allocates the
//    actual `GPUBuffer`) `if (!binding.buffer.GPUBuffer && !binding.parent)`
//    — so whichever bind group is set up first allocates the real
//    `GPUBuffer` once, and the second consumer finds it already there and
//    reuses it. `getBindGroupLayoutBindingType()` (core/bindings/utils.mjs)
//    independently derives each bind group's own layout entry `type`
//    ('read-only-storage' for `access: 'read'`, valid in the vertex stage;
//    'storage' for `access: 'read_write'`, compute/fragment only) from each
//    binding's OWN `bindingType`/`access` — since the render-side and
//    compute-side bindings are separate JS objects living in separate
//    `BindGroup`s (Plane's render bind group vs ComputePass's compute bind
//    group), each gets the layout entry appropriate to its own access level
//    while pointing at the same underlying `GPUBuffer` resource. This is
//    exactly the WebGPU "shared storage buffer, different binding types per
//    pipeline" pattern (the okaydev "Dive into WebGPU part 4" pattern the
//    brief references).
//    Passing the same `struct` shape (with real initial values, not zeros)
//    to BOTH binding instances is safe, not a hazard: `BufferBinding.mjs
//    #setBindings` builds a FRESH internal wrapper object per struct field
//    (`const binding = {}`) and copies from the passed-in `struct[key]`
//    object rather than mutating it in place, so the same struct object (or
//    two structurally-identical ones) can be handed to both constructors
//    without cross-contamination.
//    CORRECTION (Task 6 review): the render-side binding NEVER performs a
//    write, not even an initial one — `BufferBinding.mjs#update()` starts
//    with `if (this.options.buffer) { this.shouldUpdate = false; return; }`,
//    an unconditional short-circuit for any binding constructed with the
//    `buffer:` option. `BindGroup.mjs#updateBufferBindings()` calls
//    `binding.update()` immediately before checking `binding.shouldUpdate`
//    in the same loop iteration, so the `shouldUpdate = true` that
//    `setBufferAttributes()` set at construction is cleared before that
//    check ever runs, on every call including the first. The compute-side
//    `WritableBufferBinding` (constructed WITHOUT `buffer:` — it owns the
//    `Buffer`) has no such guard in its own `update()` path, so it is the
//    single writer for this shared `GPUBuffer`. In practice that write only
//    ever fires once (the initial upload): this scene never reassigns the
//    compute binding's `.inputs.*.value`s afterward either, so `shouldUpdate`
//    never re-arms on the CPU side — from frame 1 onward the compute
//    shader's own `particles[i] = p;` writes mutate the GPUBuffer directly in
//    VRAM, with no further `queueWriteBuffer` calls from either binding.
//    Concretely: the compute-side `WritableBufferBinding` is constructed
//    FIRST (it owns/creates the `Buffer`); the render-side plain
//    `BufferBinding` (`bindingType: 'storage'`, `access: 'read'`, default
//    (unset) `visibility` — `Binding`'s base constructor defaults to ALL
//    THREE stages when omitted, Binding.mjs) is constructed second, passing
//    `buffer: computeBinding.buffer`. `BufferBinding` and
//    `WritableBufferBinding` are both direct named exports of the
//    `gpu-curtains` package root (`dist/esm/index.mjs` re-exports them), so
//    no deep-import path is needed. Both instances are then handed to their
//    respective materials via the generic `bindings: [binding]` constructor
//    param (`BindGroupInputs.bindings: BindGroupBindingElement[]`,
//    types/BindGroups.d.ts) INSTEAD OF the `storages` shorthand param used
//    in Task 4 — `storages` always routes through
//    `BindGroup.mjs#createInputBindings`, which hardcodes `visibility:
//    binding.access === 'read_write' ? ['compute'] : binding.visibility` and
//    offers no way to pass an existing `Buffer` in, so it cannot express
//    this split; explicit `bindings:` is required.
//    [Task 2 update: the render-side `BufferBinding` described above has been
//    REMOVED — see Task 2 note #14 below for why it's no longer needed.]
//
// 7. `ComputePass` dispatch order relative to the Plane's render — already
//    resolved by Task 4's [VERIFY-API #5] above: Scene.mjs's render order is
//    (1) ComputePass, (2) pingPong, (3)-(7) meshes — so with the default
//    `autoRender: true` (ComputePassOptions, ComputePass.d.ts) the compute
//    dispatch always runs BEFORE this scene's Plane renders in the same
//    frame, with no extra hook needed; particles are same-frame-fresh.
//    [Task 2 update: `autoRender` is now explicitly `false` and the dispatch
//    is manual — see Task 2 note #12 below; this note's ordering conclusion
//    no longer applies (there is no more automatic scene-driven dispatch at
//    all for this ComputePass).]
//
// 8. `ComputePipelineEntry.mjs#patchShaders` (dist/esm/core/pipelines/
//    ComputePipelineEntry.mjs) only prepends bind-group struct/variable WGSL
//    fragments to the compute shader head — unlike a render `Geometry`, it
//    injects no `Attributes`-style builtin-param struct of its own. So the
//    compute entry point declares `@builtin(global_invocation_id) id: vec3u`
//    as a plain function parameter with no collision risk (see
//    particlesCompute.wgsl.js header for the full note).

// --- Task 6 additions: [VERIFY-API] resolution notes ----------------------
// (Task 6, [VERIFY-API] markers from p2-task-6-brief.md.) Verified against
// node_modules/gpu-curtains/dist/types/**/*.d.ts + dist/esm/**/*.mjs.
//
// 9. Binding a texture into a `ComputePass` — `ComputePassParams` extends
//    `MaterialParams` extends `MaterialInputBindingsParams`
//    (types/Materials.d.ts), which declares `textures?: MaterialTexture[]`
//    and `samplers?: Sampler[]` — arrays of already-constructed gpu-curtains
//    `Texture`/`Sampler` wrapper instances (NOT raw GPUTexture/GPUSampler),
//    passed as top-level `ComputePass` constructor options exactly like
//    `bindings`/`uniforms`. `Material.mjs#addTexture`/`#addSampler` only wire
//    a texture/sampler into the bind group if its `name` string appears in
//    `options.shaders.compute.code` (confirmed: the same reachability check
//    used for vertex/fragment also scans `.compute.code` — the FullscreenPlane
//    pattern from FluidScene.js generalizes to compute passes unchanged), so
//    referencing `fluidVelocity`/`fluidSampler` in particlesCompute.wgsl.js's
//    WGSL is sufficient; we do not declare `var fluidVelocity`/`var
//    fluidSampler` ourselves.
//    A `Texture`'s default `visibility` is `['fragment']` only
//    (types/Textures.d.ts `TextureVisibility` doc comment: "Default to
//    'fragment'") — passing `visibility: ['compute']` explicitly when
//    constructing the fluid-velocity `Texture` below is load-bearing;
//    without it the compute bind-group layout omits the entry and the
//    pipeline fails to compile/bind. A `Sampler`'s underlying
//    `SamplerBinding` is built via the base `Binding` constructor with no
//    `visibility` passed (Sampler.mjs `createBinding()`), which defaults to
//    ALL THREE stages (`Binding.mjs`, same default already proven for
//    `BufferBinding`/`WritableBufferBinding` in note #6 above) — no explicit
//    visibility needed on the `Sampler`.
//    Same zero-copy aliasing pattern as FluidScene.js's `curtainsTexture`
//    bridge: construct `new Texture(engine.curtains, { fixedSize, format:
//    'rg16float', visibility: ['compute'], autoDestroy: false })`, destroy
//    the placeholder GPUTexture it allocates, then `copyGPUTexture(...)` onto
//    `fluidScene.sim.velocitySharedTexture.texture` — a STABLE (non-swapping)
//    target per FluidSimulation.js's Task 6 addition, so (unlike
//    FluidScene's ping-ponging `dye.read` debug case) this bridge only needs
//    to re-run on resize, not every frame; `velocityShared` itself is
//    refreshed in place via `copyTextureToTexture` inside
//    `FluidSimulation.render()`.
//    Resize caveat: `fixedSize` makes `Texture#resize()` a no-op, and
//    `FluidSimulation.resize()` destroys+recreates `velocityShared` (new
//    GPUTexture identity) on every renderer resize. This scene re-runs
//    `copyGPUTexture` onto the fresh texture from its own `engine.onResize`
//    subscription — correct ONLY if `FluidScene`'s own `onResize` (which
//    calls `sim.resize()`) was registered first, since `engine.onResize`'s
//    `Set`-based fan-out (resizeHub) preserves insertion order. True in both
//    known hosts (FluidScene is always constructed, and thus subscribed,
//    before LogoParticlesScene) but not independently enforced — flagged as
//    a carry-forward concern in the Task 6 report.
//
// 10. `fluidScene` may be `null` (e.g. a future dev harness without a fluid
//    layer). The compute shader is one static WGSL string with a runtime
//    (not static) `if (sim.coupling > 0.0)` branch around the
//    `fluidVelocity`/`fluidSampler` reads, so per `passes.js`'s
//    "WGSL bindings not statically reachable are stripped by layout:'auto'"
//    note, these bindings ARE reachable (the branch is real control flow,
//    not dead code) and therefore always required by the pipeline's
//    auto-generated layout, independent of whether `sim.coupling` is ever
//    nonzero at runtime. So a real GPU resource must always be bound; we
//    cannot literally omit the texture when `fluidScene` is `null`. Instead:
//    construct the `Texture` at a harmless 1x1 `fixedSize` and skip the
//    `copyGPUTexture` aliasing step (leaving its own placeholder GPUTexture,
//    zero-initialized per the WebGPU spec, bound but never sampled) AND
//    force `sim.coupling.value = 0` every frame in `update()` regardless of
//    `this.params.coupling` — the branch never executes, so the placeholder
//    is inert. This satisfies the brief's "guard coupling (uniform 0 + skip
//    texture binding)" option without an invalid/missing bind-group entry.

// --- Task 8 additions: [VERIFY-API] resolution notes ----------------------
// (Task 8, Step 1b tilt. [VERIFY-API] marker from p2-task-8-brief.md.)
// Verified against node_modules/gpu-curtains/dist/types + dist/esm.
//
// 11. `plane.rotation` (DOMObject3D -> ProjectedObject3D -> Object3D) is a
//    real settable `Vec3`, not a plain object — Object3D.mjs's constructor
//    does `this.transforms.rotation = new Vec3(); this.rotation.onChange(()
//    => this.applyRotation());`, and Vec3.mjs's `set x()`/`set y()`/`set z()`
//    each unconditionally invoke `this._onChangeCallback()` when the value
//    actually changes. So direct `plane.rotation.x = value` / `.y = value`
//    (as used in update() below) DOES mark the model matrix dirty via
//    `applyRotation()` on every assignment — no special setter, no
//    `plane.rotation = new Vec3(x, y, 0)` replacement-object dance, and no
//    extra "mark dirty" call needed. DOMObject3D.mjs does not override
//    rotation handling (its own `onChange` wiring is only for
//    `documentPosition`), so this is unmodified base Object3D behavior.
//    [Task 2 update: there is no more `plane`/rotation to set — tilt is now
//    baked directly into the unprojected render uniform's `tilt`/`tiltDepth`
//    fields, read by particlesRender.wgsl.js's vertex shader as a screen-
//    space NDC offset. Same eased tilt math, different destination.]

// --- Task 2 (P2b) additions: [VERIFY-API] resolution notes ----------------
// (Task 2, [VERIFY-API] markers from p2b-task-2-brief.md.) Verified against
// node_modules/gpu-curtains/dist/types + dist/esm. Consumes Task 1's
// `createParticleRenderer`/`logoLocalToNdc` (see particleRenderer.js) to
// replace the projected `Plane` render path entirely with an unprojected
// offscreen render + FullscreenPlane composite (FluidScene's own pattern).
//
// 12. Manual compute dispatch, ONE encoder per frame, no double-dispatch.
//    `ComputePass`'s constructor destructures `autoRender` (ComputePass.mjs):
//    when explicitly `false`, `addToScene(true)` still pushes this pass onto
//    `renderer.computePasses` (so `.remove()`'s bookkeeping/cleanup still
//    works) but SKIPS `renderer.scene.addComputePass(this)` — i.e. gpu-
//    curtains' own automatic per-frame scene walk NEVER dispatches this
//    ComputePass. We still want its `ComputeMaterial` (lazy pipeline compile,
//    bind-group creation/update, uniform value sync via
//    `computePass.uniforms.sim.*.value = ...`) for free, so `update()` still
//    calls the real public `computePass.onBeforeRenderPass()` every frame —
//    exactly the call already proven safe in the Task 1 report's pane
//    verification ("Forced the shared particle GPUBuffer into existence...
//    by calling `logoScene.computePass.onBeforeRenderPass()` directly") —
//    which lazily compiles the pipeline/bind groups and pushes any dirty
//    uniform values to the GPU, with NO dispatch and NO draw.
//    The actual dispatch is issued by hand on our OWN manually-created
//    `GPUComputePassEncoder`, deliberately NOT via `computePass.render(pass)`
//    / `ComputeMaterial.render(pass)`. Reason (the T5 report's proven
//    pitfall): `Material.render()` calls `this.setPipeline(pass)` ->
//    `renderer.pipelineManager.setCurrentPipeline(pass, pipelineEntry)`
//    (PipelineManager.mjs), which SKIPS the actual `pass.setPipeline(...)`
//    WebGPU call whenever `pipelineEntry.index === currentPipelineIndex` — a
//    single index tracked GLOBALLY on the shared `renderer.pipelineManager`,
//    not per native pass object. [Task 3 correction] `resetCurrentPipeline()`
//    (which clears that cache) is NOT only called by `GPURenderer.renderOnce()`
//    and on device restoration — `core/scenes/Scene.mjs` also calls it every
//    frame from its own ordinary `render()` path, once per `renderSinglePassEntry()`
//    (after each render pass entry) and once per compute pass in the compute
//    loop. The earlier grep behind this note was scoped only to
//    `dist/esm/core/renderers/*.mjs` and missed these `core/scenes/Scene.mjs`
//    call sites, which is why it wrongly concluded the ordinary per-frame path
//    never resets the cache. T5's pane-verification pitfall is still real, just
//    for a narrower reason: driving the sim via nothing but repeated manual
//    `material.render(pass)` calls, with NO curtains scene `render()` interleaved
//    at all (a standalone pane script, not the normal per-frame engine loop),
//    left `currentPipelineIndex` stuck on our own pipeline after the first call,
//    silently dropping every subsequent frame's `pass.setPipeline()` (symptom:
//    exactly one effective step) — because with no `Scene.render()` call
//    happening in between, nothing was resetting the cache in that repro. In
//    normal production frames `Scene.render()` DOES run between our manual
//    dispatches and would reset the cache anyway; we still bypass
//    `PipelineManager` entirely (raw pass encoding, below) rather than depend on
//    that ordering, since our own dispatch is issued outside gpu-curtains' own
//    per-frame walk (`autoRender: false`, note above) and nothing guarantees its
//    relative timing against `Scene.render()`. We instead
//    replicate `ComputeMaterial.render()`'s own bind-group-set/dispatch body
//    by hand with the RAW pass encoder, exactly T5's documented workaround:
//      pass.setPipeline(material.pipelineEntry.pipeline);
//      for (const bg of material.bindGroups) pass.setBindGroup(bg.index, bg.bindGroup);
//      pass.dispatchWorkgroups(...material.dispatchSize);
//    `material.pipelineEntry.pipeline` is the compiled `GPUComputePipeline`
//    (PipelineEntry.mjs: `this.pipeline = null` then set by
//    `createComputePipeline`/`createComputePipelineAsync` once ready);
//    `material.bindGroups` is the `Material` base class's public array of
//    already-built `BindGroup`s (each with `.index`/`.bindGroup`, Material.mjs);
//    `material.dispatchSize` is the ceil'd `[x,y,z]` array (ComputeMaterial.mjs
//    constructor). Gated on `computePass.ready` (public getter, flips true
//    once `material.ready` — i.e. bind groups built AND pipeline compiled)
//    so the first async-compile frames safely no-op instead of touching a
//    null pipeline.
//    Then, in the SAME command encoder (created fresh every frame in
//    `update()`), `particleRenderer.render(encoder, {...})` runs the
//    unprojected draw into its own offscreen target — satisfying the brief's
//    "one command encoder, fresh each frame" requirement end to end.
//
// 13. Composite bridge — reuses FluidScene.js's exact `Texture` +
//    `copyGPUTexture` + `FullscreenPlane` pattern verbatim (see FluidScene.js's
//    own header comment for the zero-copy aliasing mechanism). `particleRenderer
//    .outputTexture` (particleRenderer.js) is a single STABLE (non-swapping)
//    target recreated only by its own `resize()` — same shape as FluidScene's
//    `sim.output` — so, like FluidScene's `curtainsTexture`, this bridge only
//    needs to re-run once at construction and once per `engine.onResize`, not
//    every frame. `renderOrder` is real, load-bearing work here (unlike the
//    old projected Plane, which drew after the fluid structurally regardless
//    of its `renderOrder` value per note #5 above): this composite plane is a
//    `FullscreenPlane` — an UNPROJECTED, transparent mesh, the SAME Scene.mjs
//    category (3/4) as the fluid's own display plane. Scene.mjs sorts within
//    that category ascending by `renderOrder` (confirmed: Scene.mjs L109/402,
//    `if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder`).
//    The fluid's plane never sets `renderOrder` (default 0); this composite
//    plane sets `renderOrder: 1`, so it draws strictly after the fluid within
//    that category. The grain `ShaderPass` is a separate post-processing pass
//    over the whole composited canvas texture, proven (Phase 1/Task 4 note #5)
//    to run after ALL scene meshes regardless — no interaction with this
//    ordering. Blend: identical `PREMULTIPLIED_BLEND` to FluidScene's own
//    composite plane and to the old projected Plane (both the canvas's own
//    `alphaMode: 'premultiplied'` and this scene's own offscreen render target
//    already output premultiplied color, per particlesRender.wgsl.js's
//    fragment: `vec4f(color, intensity)` with `color = white * intensity`).
//
// 14. Removed the render-side `BufferBinding` (`particlesRenderBinding`) from
//    Task 5/6. Its ENTIRE purpose (note #6 above) was making the shared
//    storage buffer legally bindable to the OLD Plane's VERTEX stage via a
//    gpu-curtains-generated `read-only-storage` bind-group-layout entry —
//    a gpu-curtains bind-group concern. The new unprojected `particleRenderer`
//    (particleRenderer.js) builds its OWN raw `GPURenderPipeline` via
//    `layout: 'auto'` directly from `particlesRender.wgsl.js`'s
//    `var<storage, read> particles` declaration — WebGPU derives the correct
//    `read-only-storage` bind-group-layout type from the shader source itself,
//    entirely independent of gpu-curtains. `particleRenderer.render()`'s only
//    contract on its `renderBinding` argument is `renderBinding.buffer.GPUBuffer`
//    (any object with that shape — see particleRenderer.js's own header note
//    and the Task 1 report's confirmation that this accessor works against
//    the SAME `BufferBinding.mjs`-constructed `.buffer` this file already
//    relies on for note #6's sharing mechanism). `this.particlesComputeBinding`
//    (the `WritableBufferBinding`) already exposes exactly that shape once its
//    OWN bind group has allocated the real `GPUBuffer` (same `.buffer.GPUBuffer`
//    accessor, `WritableBufferBinding extends BufferBinding`) — GPUBuffer
//    `usage` flags (`STORAGE`) don't distinguish read vs read_write at the
//    resource level (only the bind-group-LAYOUT entry type does, which is now
//    derived independently per pipeline), so handing the compute binding
//    straight to `particleRenderer.render({ renderBinding: this
//    .particlesComputeBinding, ... })` is safe. This also removes the
//    previously-flagged "render-side initial write redundancy" carry-forward
//    (T5 report concern #1) outright: there is now only ONE binding, so only
//    ONE initial 4.8 MB upload, not two byte-identical ones.
//
// 15. Per-frame rect sanity guard. `element.getBoundingClientRect()` replaces
//    the old `plane.domElement.boundingRect` DOM-sync (there is no more
//    DOMObject3D doing that automatically — see note #4's Task 2 update).
//    Rather than re-deriving the "is this rect/canvas usable" check, `update()`
//    calls Task 1's own pure, already-tested `logoLocalToNdc` with a cheap
//    probe point (`px: 0, py: 0`) and reads its `.ok` flag — exactly "per
//    logoLocalToNdc's ok=false logic" per the brief. `px`/`py` = 0 are always
//    finite, so the probe's `ok` reduces to exactly the rect/canvas
//    finite-and-positive checks `logoLocalToNdc` already performs; no
//    duplicate validity logic is written here. `ok: false` → skip the
//    compute dispatch AND `particleRenderer.render()` for this frame entirely
//    (the fluid scene is a fully independent `onFrame` subscriber — it is
//    never touched by this scene's early return).
//
// 16. Units: CSS px vs DEVICE px. `element.getBoundingClientRect()` is always
//    CSS px. The render uniform's `canvas` field MUST be in the SAME units
//    as `rect` for the shader's ratio math (`sx = (rect.x + px*rect.w) /
//    canvas.x`) to be correct — mixing a DEVICE-px canvas size against a
//    CSS-px rect would scale the mapped box by `1/dpr`, squeezing it into a
//    corner of the canvas on any HiDPI screen. So the uniform's `canvas`
//    field uses `engine.input.getSize()` (CSS px — `canvas.clientWidth`/
//    `clientHeight` with a `getBoundingClientRect()` fallback, engine.js),
//    the SAME CSS-px canvas measurement already used for the pointer-mapping
//    math below (and already used pre-Task-2 for the identical reason). This
//    is completely independent from the OFFSCREEN TEXTURE RESOLUTION
//    `particleRenderer` renders into and the composite `Texture`'s
//    `fixedSize` — both of those use `engine.getCanvasSize()` (DEVICE px,
//    already DPR-scaled, per engine.js's own resolution notes) purely for
//    visual sharpness, matching FluidScene's `curtainsTexture` sizing.
//    [Perf pass: the render size is now capped at min(dpr, 1.5) x CSS —
//    heroQuality.js postSize, see resizeRenderer().]
//    Feeding NDC coordinates (already resolution-independent, computed in
//    the vertex shader from the CSS-px ratio above) into a DEVICE-px-sized
//    render target is exactly how the old projected Plane behaved too (its
//    camera/viewport were sized in device px while its DOM-sync rect was CSS
//    px) — no new invariant, just made explicit since there's no more
//    gpu-curtains camera doing this transparently.
//
// 17. Suspended/degraded behavior (budgetGuard 'degrade' verdict) deviates
//    slightly from the pre-Task-2 scene, and this is intentional: previously,
//    once `suspended`, `update()` returned early BEFORE the pointer/tilt math
//    and BEFORE any uniform sync — but the Plane still visually tracked
//    scroll/resize every frame regardless, because DOMObject3D's DOM-sync ran
//    inside gpu-curtains' OWN per-frame scene walk, entirely independent of
//    whether this scene's `update()` did anything. Now that DOM-sync is
//    manual (`element.getBoundingClientRect()` inside `update()` itself),
//    an early return would ALSO freeze on-screen position — a real scroll-
//    tracking regression, not a faithful translation of the old behavior.
//    So: the rect probe, pointer/tilt math, and the render-uniform fill +
//    `particleRenderer.render()` call all keep running every frame even while
//    `suspended`; only the compute dispatch (the per-particle spring/curl/
//    pointer/fluid pass) is skipped while `suspended`. Degrade therefore
//    pauses compute only: the render cost (two instanced grain passes —
//    reflection + main — plus the floor and bloom) remains and is now the
//    heavier part of the frame.
//    `computePass.active` is no longer toggled/consulted anywhere (dead in
//    the old code path now that `autoRender: false` means curtains' own scene
//    walk never looks at it, and our manual dispatch gates on `this.suspended`
//    directly) — removed rather than left as a vestigial, misleading flag.

import {
	ComputePass,
	WritableBufferBinding,
	Texture,
	Sampler,
	FullscreenPlane
} from 'gpu-curtains';
import { bakeLogoImage } from '../particles/bakeLogo.js';
import { sampleVolumeSpawn } from '../particles/volume.js';
import VolumeWorker from '../particles/volume.worker.js?worker';
import { mulberry32 } from '../utils/rng.js';
import { prefersReducedMotion } from '../../efx/reducedMotion.js';
import { createBudgetGuard } from '../particles/budgetGuard.js';
import { tiltFalloff } from '../particles/tiltFalloff.js';
import { PARTICLES_COMPUTE } from '../particles/shaders/particlesCompute.wgsl.js';
import { createHeroRenderer } from '../particles/heroRenderer.js';
import {
	DEG,
	fitCamera,
	isRectOnScreen,
	mirrorY,
	multiply,
	projectToCss,
	scatterPoint
} from '../particles/camera.js';
import { packFrame, FRAME_UNIFORM_FLOATS } from '../particles/frameUniforms.js';
import {
	postSize,
	QUALITY_LEVELS,
	QUALITY_MAX,
	parseQualityOverride,
	createQualityGovernor,
	guardFrameMs
} from '../particles/heroQuality.js';

// Safety valve (2026-07-17): see the header block above this file's imports
// in git history; `?pcount=N` is clamped so a query string can't request an
// unbounded buffer. `?noparticles` is handled in +layout.svelte.
const MIN_PARTICLE_COUNT = 1000;
const MAX_PARTICLE_COUNT = 200000;
// Adaptive quality is down-only for the page session: a scene recreated by
// navigation starts at the level the last one reached.
let sessionQualityLevel = 0;
// Intro gather spike (hold 0.5 s + gather) is not a steady-state frame time.
const QUALITY_INTRO_SKIP_S = 1.5;
// Clip planes (fitCamera's defaults), shared with the DOF depth linearization.
const CAMERA_NEAR = 0.05;
const CAMERA_FAR = 80;
// Smallest mean bead radius in target px at full quality: below this a disc can't look round.
const MIN_RADIUS_PX = 1.75;

function resolveParticleCount(defaultCount) {
	if (typeof location === 'undefined') return defaultCount; // SSR/prerender guard
	const raw = new URLSearchParams(location.search).get('pcount');
	if (raw === null) return defaultCount;
	const n = Number.parseInt(raw, 10);
	if (!Number.isFinite(n)) return defaultCount;
	return Math.min(MAX_PARTICLE_COUNT, Math.max(MIN_PARTICLE_COUNT, n));
}

const PREMULTIPLIED_BLEND = {
	color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
	alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
};

const PARTICLES_COMPOSITE_FRAG = /* wgsl */ `
struct VSOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

@fragment fn main(fsInput: VSOutput) -> @location(0) vec4f {
  // The output is smaller than the canvas (render-scale cap) and the default
  // sampler repeats: clamp half a texel in so the edges never wrap.
  let h = 0.5 / vec2f(textureDimensions(particlesTexture));
  return textureSample(particlesTexture, defaultSampler, clamp(fsInput.uv, h, vec2f(1.0) - h)) * params.fade;
}
`;

const rgb = (c) => [c.r, c.g, c.b];

// Baked into the grains at spawn. keyDir is upper-left-front.
const FORM = { depth: 0.24, bevel: 0.1, keyDir: [-0.5, 0.7, 0.6] };

// Sampling the grains takes 150 ms on a laptop and 700 ms on a phone, so it runs in a
// worker, once per page session: coming back to the homepage reuses the result.
let spawnPromise = null;
function loadSpawn(options, seed) {
	spawnPromise ??= bakeLogoImage({ maskUrl: null })
		.then(
			(imageData) =>
				new Promise((resolve) => {
					const worker = new VolumeWorker();
					worker.onmessage = ({ data }) => {
						worker.terminate();
						resolve(data);
					};
					worker.onerror = (err) => {
						console.warn(
							'[particles] spawn worker failed, sampling on the main thread',
							err.message
						);
						worker.terminate();
						resolve(sampleVolumeSpawn(imageData, { ...options, rng: mulberry32(seed) }));
					};
					worker.postMessage({ imageData, seed, options });
				})
		)
		.catch((err) => {
			spawnPromise = null; // let the next visit retry
			throw err;
		});
	return spawnPromise;
}

export class LogoParticlesScene {
	static async create({ engine, element, fluidScene = null, seed = Date.now(), onGuardKill }) {
		const count = resolveParticleCount(engine.quality.tier === 'mobile' ? 60000 : 100000);
		const spawn = await loadSpawn({ count, ...FORM }, seed);
		// Own task: on a return visit the spawn is cached, and the new page is still being set up.
		await new Promise((resolve) => setTimeout(resolve));
		return new LogoParticlesScene({ engine, element, fluidScene, seed, spawn, count, onGuardKill });
	}

	constructor({ engine, element, fluidScene, seed, spawn, count, onGuardKill }) {
		this.engine = engine;
		this.element = element;
		this.fluidScene = fluidScene;
		this.destroyed = false;
		this.onGuardKill = onGuardKill;
		this.suspended = false;
		this.guard = createBudgetGuard();

		const isMobile = engine.quality.tier === 'mobile';
		this.params = {
			count,
			opacity: 1,
			color: { r: 51 / 255, g: 197 / 255, b: 243 / 255 }, // logo.svg fill #33C5F3
			// Sim — one world unit == one logo-box height, the same unit the 2D
			// field used. Softer spring than the 2D field's 2.0/1.3 so a push
			// travels ~10% farther (plus scatter) yet settles to 10% in ~3.4 s
			// (was ~4.3 s). Curl is scaled by 0.75 to keep idle drift (p99 off
			// home) where it was, under Task A's 0.04 displacement-fade start.
			spring: 1.2,
			damping: 1.4,
			curlStrength: 0.045,
			curlScale: 6.0,
			curlSpeed: 1.0,
			curlDepth: 0.35,
			pointerRadius: 0.01,
			pointerForce: 5.0,
			coupling: 2.0,
			scatter: 0.55, // F-scaled throw along a per-grain random direction
			scatterZ: 0.8, // F-scaled throw in depth (front toward camera, back away)
			introHold: 0.5, // s the scattered start holds before gathering
			introDuration: 0.2, // s for the pull toward the logo to reach full strength
			introSettle: 1.5, // s (time constant) for the range limit to close in behind the grains
			introFade: 0.4, // s for the scattered grains to fade in
			introSpread: 1.3, // scatter extent, × the visible view (applies on replay/reload)
			introDrift: 4.3, // extra curl drift while scattered (× curlStrength)
			follow: 1.0, // spring relaxes while a grain is moving (low-passed speed), so it rides the fluid before returning
			spinGain: 6.0,
			spinDecay: 1.5,
			// Form (depth/bevel construction-time only: baked at spawn)
			depth: FORM.depth,
			bevel: FORM.bevel,
			// Bead radius (box heights): 1 unit ~735 CSS px on a 1456x835
			// viewport at 88dvh, so a ~2.2 px bead; x0.7-1.3 per grain.
			grainSize: 0.0015,
			beadiness: 0.6, // shading normal: form normal -> bead sphere normal
			// Material (linear HDR; defaults put the lit plateau near #33C5F3
			// after AgX at exposure/saturation below)
			keyIntensity: 3.0,
			ambient: 0.3,
			specStrength: 0.15,
			roughness: 0.25,
			metallic: 0.15,
			iridescence: 0.35,
			envStrength: 0.15,
			twinkleShare: 0.03,
			glintGain: 2.0,
			rimColor: { r: 0.55, g: 0.8, b: 1.0 },
			keyDir: [...FORM.keyDir], // self-shadow is baked for this at spawn
			fogDensity: 0.12,
			// Floor
			floorGloss: 0.55,
			floorBlur: 1.0,
			floorFade: 0.18,
			shadowStrength: 0.55,
			reflectionStrength: 0.35,
			reflectionFalloff: 3.0, // per box height above the floor
			// Camera (degrees / seconds)
			fov: 30,
			pitch: 6,
			orbitYaw: 6,
			orbitPitch: 4,
			driftAmount: 1.5,
			driftPeriod: 12,
			tiltEase: 0.067,
			// Finish
			bloomIntensity: isMobile ? 0 : 0.6,
			bloomThreshold: 1.8, // linear HDR: plateau peaks ~1.6 (soft knee from 0.9 leaks a little); highlights bloom
			vignette: 0.25,
			exposure: -0.55,
			saturation: 1.95,
			// Lens (desktop only; off with bloom). DOF focus is automatic: the
			// logo's depth slab stays at CoC 0, so only thrown beads, the
			// reflection and the far floor soften (max CoC 8 CSS px).
			aperture: 0.02, // lens diameter, box heights
			focusOffset: 0, // box heights past the auto focus plane
			halation: 0.3,
			chromaticAberration: 0.0015,
			// Adaptive quality level (heroQuality.js QUALITY_LEVELS), read-only:
			// set by the governor or pinned with ?quality=N.
			qualityLevel: 0
		};

		// Mobile starts at level 1: DOF is already off there, so level 0 would
		// only cost a measuring window.
		const override = typeof location === 'undefined' ? null : parseQualityOverride(location.search);
		this.qualityGovernor =
			override === null
				? createQualityGovernor({ level: Math.max(sessionQualityLevel, isMobile ? 1 : 0) })
				: null;
		this.params.qualityLevel = override ?? this.qualityGovernor.level;

		// Not the spawn's own sequence, which would line the scatter up with the grains.
		const rng = mulberry32(seed + 1);
		const homeArr = new Float32Array(count * 4);
		for (let i = 0; i < count; i++) {
			homeArr[i * 4] = spawn.pos[i * 4];
			homeArr[i * 4 + 1] = spawn.pos[i * 4 + 1];
			homeArr[i * 4 + 2] = spawn.pos[i * 4 + 2];
			homeArr[i * 4 + 3] = spawn.brightness[i];
		}
		this.floorY = spawn.bounds.minY - 0.005;
		this.logoHalfWidth = Math.max(-spawn.bounds.minX, spawn.bounds.maxX);

		// Gather intro: grains start scattered over the whole view and gather
		// into the logo (update() ramps the spring and range limit in). Reduced
		// motion starts them home.
		this.introStart = null;
		this.introDone = prefersReducedMotion();
		this._spawnPos = spawn.pos;
		this._homeArr = homeArr;
		this._normalArr = spawn.normal;
		// floorY/clamp need no depth term: the bevel keeps the xy outline and
		// the clamp box is far beyond the ±depth/2 body.
		this.halfDepth = this.params.depth / 2;
		const startPos = this.introDone ? spawn.pos : this.scatterPositions(rng);
		// Defensive position clamp only: must stay beyond the intro scatter on any
		// aspect ratio. The per-grain range limit (home ± 1 box height, 0.6 in z)
		// binds first.
		this.clampExtent = [20, 20, 20];

		// Verified 2026-12-11: four array<vec4f> fields interleave to 64 B
		// (struct Particles { pos, vel, home, normal: vec4f }).
		this.particlesComputeBinding = new WritableBufferBinding({
			label: 'particles',
			name: 'particles',
			struct: {
				pos: { type: 'array<vec4f>', value: startPos },
				vel: { type: 'array<vec4f>', value: new Float32Array(count * 4) },
				home: { type: 'array<vec4f>', value: homeArr },
				normal: { type: 'array<vec4f>', value: spawn.normal }
			}
		});

		// Static per-grain bake (ao, shadow, depthFrac, _), read only by the
		// grain shader; never touched by the compute pass.
		this.attribBuffer = engine.device.createBuffer({
			label: 'hero-grain-attrib',
			size: spawn.attrib.byteLength,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
		});
		engine.device.queue.writeBuffer(this.attribBuffer, 0, spawn.attrib);

		// Fluid-velocity coupling texture + sampler — unchanged from the 2D
		// scene (header notes #9/#10): alias the fluid's velocityShared target,
		// or keep an inert 1x1 placeholder with coupling forced to 0.
		this.hasFluid = !!fluidScene?.sim?.velocitySharedTexture;
		const velocitySrc = this.hasFluid ? fluidScene.sim.velocitySharedTexture : null;
		this.fluidVelocitySampler = new Sampler(engine.curtains, {
			label: 'fluid-velocity-sampler',
			name: 'fluidSampler',
			magFilter: 'linear',
			minFilter: 'linear',
			addressModeU: 'clamp-to-edge',
			addressModeV: 'clamp-to-edge'
		});
		this.fluidVelocityTexture = new Texture(engine.curtains, {
			label: 'fluid-velocity-coupling',
			name: 'fluidVelocity',
			format: 'rg16float',
			fixedSize: velocitySrc
				? { width: velocitySrc.width, height: velocitySrc.height }
				: { width: 1, height: 1 },
			visibility: ['compute'], // load-bearing — Texture defaults to fragment-only
			autoDestroy: false
		});
		if (velocitySrc) {
			this.fluidVelocityTexture.texture?.destroy();
			this.fluidVelocityTexture.copyGPUTexture(velocitySrc.texture);
		}

		// Render-side env/floor/fog fluid colour: the fluid's own output target
		// (raw GPUTexture view, re-read each frame because sim.resize() replaces
		// it). Without a fluid, a 1x1 black texture we own.
		this.blackTexture = engine.device.createTexture({
			label: 'hero-black-1x1',
			size: { width: 1, height: 1 },
			format: 'rgba16float',
			usage: GPUTextureUsage.TEXTURE_BINDING
		});
		this.blackView = this.blackTexture.createView();

		this.computePass = new ComputePass(engine.curtains, {
			label: 'logo-particles-sim',
			autoRender: false,
			shaders: { compute: { code: PARTICLES_COMPUTE } },
			dispatchSize: Math.ceil(count / 64),
			bindings: [this.particlesComputeBinding],
			textures: [this.fluidVelocityTexture],
			samplers: [this.fluidVelocitySampler],
			uniforms: {
				sim: {
					struct: {
						dt: { type: 'f32', value: 0 },
						time: { type: 'f32', value: 0 },
						spring: { type: 'f32', value: this.params.spring },
						damping: { type: 'f32', value: this.params.damping },
						curlStrength: { type: 'f32', value: this.params.curlStrength },
						curlScale: { type: 'f32', value: this.params.curlScale },
						curlSpeed: { type: 'f32', value: this.params.curlSpeed },
						curlDepth: { type: 'f32', value: this.params.curlDepth },
						pointer: { type: 'vec2f', value: [0, 0] },
						pointerRadius: { type: 'f32', value: this.params.pointerRadius },
						pointerForce: { type: 'f32', value: this.params.pointerForce },
						pointerVel: { type: 'f32', value: 0 },
						pointerActive: { type: 'f32', value: 0 },
						coupling: { type: 'f32', value: this.params.coupling },
						boxHeightPx: { type: 'f32', value: 1 },
						spinGain: { type: 'f32', value: this.params.spinGain },
						spinDecay: { type: 'f32', value: this.params.spinDecay },
						tanHalfFov: { type: 'f32', value: 0.27 },
						viewProj: { type: 'mat4x4f', value: new Float32Array(16) },
						camPos: { type: 'vec3f', value: [0, 0, 3] },
						camRight: { type: 'vec3f', value: [1, 0, 0] },
						camUp: { type: 'vec3f', value: [0, 1, 0] },
						camForward: { type: 'vec3f', value: [0, 0, -1] },
						canvasSize: { type: 'vec2f', value: [1, 1] },
						fluidTexel: { type: 'vec2f', value: [0, 0] },
						clampExtent: { type: 'vec3f', value: this.clampExtent },
						scatter: { type: 'f32', value: this.params.scatter },
						scatterZ: { type: 'f32', value: this.params.scatterZ },
						follow: { type: 'f32', value: this.params.follow },
						reach: { type: 'f32', value: 1 },
						floorY: { type: 'f32', value: this.floorY }
					}
				}
			}
		});

		this.renderer = createHeroRenderer(engine.device, {
			reflectionScale: isMobile ? 0.25 : 0.5,
			bloom: !isMobile
		});
		// Placeholder size: resizeRenderer() aliases the renderer output.
		this.particlesCompositeTexture = new Texture(engine.curtains, {
			label: 'logo-particles-composite',
			name: 'particlesTexture',
			format: 'rgba16float',
			fixedSize: { width: 1, height: 1 },
			autoDestroy: false
		});
		this.particlesCompositeTexture.texture?.destroy();
		this.postMaxDpr = QUALITY_LEVELS[this.params.qualityLevel].maxDpr;
		this.resizeRenderer();

		this.compositePlane = new FullscreenPlane(engine.curtains, {
			label: 'logo-particles-composite',
			shaders: { fragment: { code: PARTICLES_COMPOSITE_FRAG } },
			transparent: true,
			targets: [{ blend: PREMULTIPLIED_BLEND }],
			textures: [this.particlesCompositeTexture],
			uniforms: { params: { struct: { fade: { type: 'f32', value: this.introDone ? 1 : 0 } } } },
			renderOrder: 1 // draws after the fluid's renderOrder-0 plane
		});

		this._frame = new Float32Array(FRAME_UNIFORM_FLOATS);
		this._lastFrameTime = performance.now();
		this._simTime = 0;
		this._sweepDt = 1 / 60;
		const level = QUALITY_LEVELS[this.params.qualityLevel];
		this._dof = level.dof ? 1 : 0;
		this._grains = level.grains;
		this._prevPtrX = 0;
		this._prevPtrY = 0;
		// Eased orbit offsets (radians), replacing the old NDC tilt.
		this.orbitX = 0; // pitch offset
		this.orbitY = 0; // yaw offset
		this.camera = null;
		// Touch devices: no hover, so the orbit would chase the last tap. Spec:
		// drift only there (the fluid/pointer push still applies).
		this.canHover = typeof matchMedia === 'function' ? matchMedia('(hover: hover)').matches : true;

		// Resize: FluidScene subscribed first (constructed first), so its new
		// velocity/output targets already exist here (header note #9 caveat).
		this.unsubResize = engine.onResize(() => {
			if (this.destroyed) return;
			if (this.hasFluid) {
				const fresh = this.fluidScene?.sim?.velocitySharedTexture;
				if (fresh) this.fluidVelocityTexture.copyGPUTexture(fresh.texture);
			}
			this.resizeRenderer();
			this.qualityGovernor?.hold(); // a drag-resize rebuilds targets every frame
		});

		this.unsubFrame = engine.onFrame(() => this.update());
		this.unsubBusy = engine.busyWhile(() => this.compositePlane.visible);
	}

	// Render targets at the capped render scale (heroQuality.js postSize); the
	// composite texture aliases the fresh output.
	resizeRenderer() {
		const { width, height } = this.engine.getCanvasSize();
		this.renderSize = postSize(width, height, this.engine.quality.dpr, this.postMaxDpr);
		// Scaled with the target, so a quality step doesn't change the beads' size on screen.
		const full = postSize(width, height, this.engine.quality.dpr);
		this.minRadiusPx = (MIN_RADIUS_PX * this.renderSize.height) / full.height;
		this.renderer.resize(this.renderSize.width, this.renderSize.height);
		this.particlesCompositeTexture.copyGPUTexture(this.renderer.outputTexture);
	}

	setQualityLevel(level) {
		this.params.qualityLevel = level;
		sessionQualityLevel = Math.max(sessionQualityLevel, level);
		console.info(`[particles] quality level ${level} (frame time over budget)`);
		const { maxDpr } = QUALITY_LEVELS[level];
		if (maxDpr === this.postMaxDpr) return;
		this.postMaxDpr = maxDpr;
		this.resizeRenderer();
	}

	// Scattered intro start: grains spread over the whole visible view, above
	// the floor; seeds (w) are kept from the spawn. The logo box is taken as
	// centred in the view (it is at scroll 0), so the scatter scrolls with it.
	scatterPositions(rng) {
		const { width, height } = this.element.getBoundingClientRect();
		const canvas = this.engine.input.getSize();
		const cam = fitCamera({
			rect: {
				left: (canvas.width - width) / 2,
				top: (canvas.height - height) / 2,
				width,
				height
			},
			canvas,
			fovY: this.params.fov * DEG,
			halfDepth: this.halfDepth,
			pitch: this.params.pitch * DEG
		});
		const out = new Float32Array(this._spawnPos);
		if (!cam) return out; // unusable rect: start home
		const aspect = canvas.width / canvas.height;
		for (let i = 0; i < out.length; i += 4)
			out.set(scatterPoint(cam, aspect, this.floorY + 0.01, this.params.introSpread, rng), i);
		return out;
	}

	// Debug panel: re-scatter every grain and play the gather again.
	replayIntro() {
		if (this.destroyed) return;
		const pos = this.scatterPositions(Math.random);
		const n = pos.length / 4;
		const data = new Float32Array(n * 16); // pos, vel (0), home, normal per grain
		for (let i = 0; i < n; i++) {
			data.set(pos.subarray(i * 4, i * 4 + 4), i * 16);
			data.set(this._homeArr.subarray(i * 4, i * 4 + 4), i * 16 + 8);
			data.set(this._normalArr.subarray(i * 4, i * 4 + 4), i * 16 + 12);
		}
		this.engine.device.queue.writeBuffer(this.particlesComputeBinding.buffer.GPUBuffer, 0, data);
		this.introStart = null;
		this.introDone = false;
	}

	update() {
		if (this.destroyed || this.engine.hidden) return;

		const now = performance.now();
		// Time the render loop spent stopped is not a slow frame.
		const rawFrameMs = now - Math.max(this._lastFrameTime, this.engine.resumedAt);
		const dt = Math.min(rawFrameMs / 1000, 0.033);
		this._lastFrameTime = now;
		this._simTime += dt;
		// Smoothed: streak length follows it, so one uneven frame would flash every moving grain.
		this._sweepDt += (dt - this._sweepDt) * 0.05;

		// Watchdog gets the RAW frame time (the 33 ms clamp would hide slow frames),
		// once adaptive quality has nothing left to cut (heroQuality.js guardFrameMs).
		const heapMB = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : undefined;
		const frameMs = guardFrameMs(rawFrameMs, this.qualityGovernor?.level < QUALITY_MAX);
		const verdict = this.guard.sample({ frameMs, heapMB });
		if (verdict === 'kill') {
			console.error('[particles] killed: budget guard exceeded (slow frames and/or heap growth)');
			this.onGuardKill?.();
			return;
		}
		if (verdict === 'degrade' && !this.suspended) {
			this.suspended = true;
			this.params.opacity *= 0.5;
			console.warn('[particles] degraded: slow frames — compute paused, opacity halved');
		}

		const r = this.element.getBoundingClientRect();
		const rect = { left: r.left, top: r.top, width: r.width, height: r.height };
		const { width: cw, height: ch } = this.engine.input.getSize(); // CSS px
		const canvas = { width: cw, height: ch };

		// Pointer -> logo-local (0..1 across the box) for orbit falloff, and
		// canvas CSS px for the compute pointer term.
		const ptr = this.engine.input.pointers[0];
		const localX = (ptr.texcoordX * cw - rect.left) / rect.width;
		const localY = (ptr.texcoordY * ch - rect.top) / rect.height;
		// Own frame-to-frame delta: input.js deltas go stale when the mouse stops.
		const dxT = ptr.texcoordX - this._prevPtrX;
		const dyT = ptr.texcoordY - this._prevPtrY;
		this._prevPtrX = ptr.texcoordX;
		this._prevPtrY = ptr.texcoordY;
		const speed = dt > 0 ? Math.hypot(dxT, dyT) / dt : 0;

		// Logo scrolled out of view: no compute, no render. Hide the composite
		// too, since its texture aliases the renderer output (else the last
		// frame stays on screen). _lastFrameTime/_prevPtr above keep ticking, so
		// resuming takes a normal dt and pointer delta, not a catch-up step.
		const onScreen = isRectOnScreen(rect, ch);
		if (this.compositePlane.visible !== onScreen) this.compositePlane.visible = onScreen;
		// Adaptive quality: only rendered, steady-state frames count.
		const introSpike =
			this.introStart === null
				? !this.introDone
				: this._simTime - this.introStart < QUALITY_INTRO_SKIP_S;
		// Frame time capped by GPU time: slow only if the GPU is actually the
		// bottleneck, not when vsync paces the page below 60 Hz.
		const govMs = Math.min(rawFrameMs, this._gpuMs ?? rawFrameMs);
		if (this.qualityGovernor?.sample(govMs, !onScreen || introSpike))
			this.setQualityLevel(this.qualityGovernor.level);
		if (!onScreen) return;

		// Orbit toward the pointer with the old tilt's continuous falloff.
		const nx = Math.min(Math.max(localX * 2 - 1, -1), 1);
		const ny = Math.min(Math.max(localY * 2 - 1, -1), 1);
		const falloff = tiltFalloff(localX, localY);
		const orbitFalloff = this.canHover ? falloff : 0;
		const targetYaw = nx * this.params.orbitYaw * DEG * orbitFalloff;
		const targetPitch = -ny * this.params.orbitPitch * DEG * orbitFalloff;
		this.orbitY += (targetYaw - this.orbitY) * this.params.tiltEase;
		this.orbitX += (targetPitch - this.orbitX) * this.params.tiltEase;
		if (!Number.isFinite(this.orbitX)) this.orbitX = 0;
		if (!Number.isFinite(this.orbitY)) this.orbitY = 0;

		const w = (Math.PI * 2) / Math.max(this.params.driftPeriod, 0.1);
		const drift = this.params.driftAmount * DEG;
		const yaw = this.orbitY + Math.sin(this._simTime * w) * drift;
		const pitch =
			this.params.pitch * DEG + this.orbitX + Math.sin(this._simTime * w * 0.73 + 1.3) * drift;

		const cam = fitCamera({
			rect,
			canvas,
			fovY: this.params.fov * DEG,
			halfDepth: this.halfDepth,
			yaw,
			pitch,
			near: CAMERA_NEAR,
			far: CAMERA_FAR
		});
		if (!cam) return; // unusable rect (detached/zero-size): skip this frame; fluid keeps running.
		this.camera = { ...cam, canvas };

		let g = 1; // intro gather, 0 scattered -> 1 gathered
		if (!this.suspended) {
			const sim = this.computePass.uniforms.sim;
			const p = this.params;
			sim.dt.value = dt;
			sim.time.value = this._simTime;
			// Gather intro: g eases 0 -> 1 after a short hold; the spring ramps in
			// with it, and extra curl keeps the scattered grains drifting until
			// they're pulled. The range limit then closes in slower than the grains
			// fly home (loose 1 -> 0): faster, and it yanks the far ones into a box.
			let loose = 0;
			if (!this.introDone) {
				if (this.computePass.ready) this.introStart ??= this._simTime; // nothing moves until it compiles
				const t = this._simTime - (this.introStart ?? this._simTime) - p.introHold;
				const x = Math.min(Math.max(t / Math.max(p.introDuration, 0.01), 0), 1);
				g = x * x * (3 - 2 * x);
				loose = Math.exp(-Math.max(t, 0) / p.introSettle);
				if (loose < 0.01) this.introDone = true;
			}
			sim.spring.value = p.spring * g;
			sim.reach.value = 1 + 9 * loose;
			sim.damping.value = p.damping;
			sim.curlStrength.value = p.curlStrength * (1 + p.introDrift * (1 - g));
			sim.curlScale.value = p.curlScale;
			sim.curlSpeed.value = p.curlSpeed;
			sim.curlDepth.value = p.curlDepth;
			sim.pointerRadius.value = p.pointerRadius;
			sim.pointerForce.value = p.pointerForce;
			sim.coupling.value = this.hasFluid ? p.coupling : 0;
			sim.spinGain.value = p.spinGain;
			sim.spinDecay.value = p.spinDecay;
			sim.scatter.value = p.scatter;
			sim.scatterZ.value = p.scatterZ;
			sim.follow.value = p.follow * (1 - loose); // speed must not weaken the pull home
			sim.pointer.value = [ptr.texcoordX * cw, ptr.texcoordY * ch];
			sim.pointerVel.value = Math.min(speed, 8);
			sim.pointerActive.value = falloff > 0 ? 1 : 0;
			sim.boxHeightPx.value = rect.height;
			sim.tanHalfFov.value = cam.tanHalfFov;
			sim.viewProj.value = cam.viewProj;
			sim.camPos.value = cam.eye;
			sim.camRight.value = cam.right;
			sim.camUp.value = cam.up;
			sim.camForward.value = cam.forward;
			sim.canvasSize.value = [cw, ch];
			if (this.hasFluid) {
				const v = this.fluidScene.sim.velocity;
				sim.fluidTexel.value = [v.texelSizeX, v.texelSizeY];
			}
		}

		const shown =
			this.introStart === null ? 0 : (this._simTime - this.introStart) / this.params.introFade;
		this.compositePlane.uniforms.params.fade.value =
			this.introDone || this.suspended ? 1 : Math.min(shown, 1);

		// Lazily compile/update the compute material (no dispatch) — header note #12.
		this.computePass.onBeforeRenderPass();
		if (!this.computePass.ready) return;
		const particleBuffer = this.particlesComputeBinding.buffer?.GPUBuffer;
		if (!particleBuffer) return;

		const encoder = this.engine.device.createCommandEncoder({ label: 'logo-particles-frame' });
		if (!this.suspended) {
			const material = this.computePass.material;
			const pass = encoder.beginComputePass({ label: 'logo-particles-sim' });
			pass.setPipeline(material.pipelineEntry.pipeline);
			for (const bindGroup of material.bindGroups)
				pass.setBindGroup(bindGroup.index, bindGroup.bindGroup);
			pass.dispatchWorkgroups(...material.dispatchSize);
			pass.end();
		}

		const { width: rw, height: rh } = this.renderSize;
		const p = this.params;
		const quality = QUALITY_LEVELS[p.qualityLevel] ?? QUALITY_LEVELS[0];
		// A quality step fades over up to 0.5 s instead of popping.
		const ramp = (from, to) => from + Math.min(Math.max(to - from, -2 * dt), 2 * dt);
		this._dof = ramp(this._dof, quality.dof ? 1 : 0);
		this._grains = ramp(this._grains, quality.grains);
		packFrame(this._frame, {
			viewProj: cam.viewProj,
			mirrorViewProj: multiply(cam.viewProj, mirrorY(this.floorY)),
			camPos: cam.eye,
			time: this._simTime,
			camRight: cam.right,
			floorY: this.floorY,
			camUp: cam.up,
			opacity: p.opacity,
			albedo: rgb(p.color),
			roughness: p.roughness,
			keyDir: p.keyDir,
			metallic: p.metallic,
			rimColor: rgb(p.rimColor),
			iridescence: p.iridescence,
			targetSize: [rw, rh],
			minRadiusPx: this.minRadiusPx,
			grainSize: p.grainSize,
			twinkleShare: p.twinkleShare,
			glintGain: p.glintGain,
			fogDensity: p.fogDensity,
			floorGloss: p.floorGloss,
			floorFade: p.floorFade,
			floorBlur: p.floorBlur,
			shadowStrength: p.shadowStrength,
			envStrength: p.envStrength,
			logoHalfWidth: this.logoHalfWidth,
			fogStart: cam.distance,
			keyIntensity: p.keyIntensity,
			ambient: p.ambient,
			specStrength: p.specStrength,
			beadiness: p.beadiness,
			reflectionStrength: p.reflectionStrength,
			reflectionFalloff: p.reflectionFalloff,
			// Motion sweep length; 0 while the compute is paused (velocities frozen).
			frameDt: this.suspended ? 0 : this._sweepDt
		});

		this.renderer.render(encoder, {
			particleBuffer,
			attribBuffer: this.attribBuffer,
			count: Math.max(1, Math.round(p.count * this._grains)), // prefix; compute runs all
			frame: this._frame,
			fluidView: (this.hasFluid && this.fluidScene.sim.output?.view) || this.blackView,
			bloomIntensity: p.bloomIntensity,
			bloomThreshold: p.bloomThreshold,
			vignette: p.vignette,
			exposure: p.exposure,
			saturation: p.saturation,
			halation: p.halation,
			chromaticAberration: p.chromaticAberration,
			lens: {
				eye: cam.eye,
				forward: cam.forward,
				near: CAMERA_NEAR,
				far: CAMERA_FAR,
				halfWidth: this.logoHalfWidth,
				halfDepth: this.halfDepth,
				focusOffset: p.focusOffset,
				aperture: p.aperture * g * this._dof, // scattered grains stay sharp
				tanHalfFov: cam.tanHalfFov,
				pixelRatio: rh / ch // target px per CSS px: max CoC stays 8 CSS px
			}
		});

		this.engine.queue.submit([encoder.finish()]);
		// GPU busy time for the quality governor: submit -> work done. Unlike
		// frame time it doesn't grow on a 30 Hz-capped display (low-power mode),
		// which would otherwise walk the ladder to the bottom for nothing.
		const submitted = performance.now();
		this.engine.queue.onSubmittedWorkDone().then(() => {
			this._gpuMs = performance.now() - submitted;
		});
	}

	// Dev parity instrument (/dev/fluid-parity): mean CSS-px distance between
	// each grain's projected position and its projected home. Same signature
	// as the 2D version so baseline numbers compare directly.
	async measureDisplacementPx({ centerPx, radiusPx }) {
		const src = this.particlesComputeBinding.buffer?.GPUBuffer;
		if (!src || this.destroyed || !this.camera) return null;
		const device = this.engine.device;
		const read = device.createBuffer({
			label: 'particles-parity-readback',
			size: src.size,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
		});
		const encoder = device.createCommandEncoder({ label: 'particles-parity-readback' });
		encoder.copyBufferToBuffer(src, 0, read, 0, src.size);
		device.queue.submit([encoder.finish()]);
		await read.mapAsync(GPUMapMode.READ);
		const f = new Float32Array(read.getMappedRange().slice(0));
		read.unmap();
		read.destroy();
		const { viewProj, canvas } = this.camera;
		const n = f.length / 16;
		let sum = 0;
		let used = 0;
		for (let i = 0; i < n; i++) {
			const o = i * 16;
			const b = projectToCss(viewProj, [f[o + 8], f[o + 9], f[o + 10]], canvas);
			if (Math.hypot(b.x - centerPx[0], b.y - centerPx[1]) > radiusPx) continue;
			const a = projectToCss(viewProj, [f[o], f[o + 1], f[o + 2]], canvas);
			sum += Math.hypot(a.x - b.x, a.y - b.y);
			used++;
		}
		return used ? sum / used : null;
	}

	destroy() {
		this.destroyed = true;
		this.unsubFrame();
		this.unsubBusy();
		this.unsubResize?.();
		// Unregister gpu-curtains wrappers explicitly (autoDestroy: false wrappers
		// are never removed on their own — see the final-review note in history).
		if (!this.hasFluid) this.fluidVelocityTexture.texture?.destroy();
		this.engine.curtains.renderer.removeTexture(this.fluidVelocityTexture);
		this.engine.curtains.renderer.removeSampler(this.fluidVelocitySampler);
		this.computePass.remove();
		this.compositePlane.remove();
		this.engine.curtains.renderer.removeTexture(this.particlesCompositeTexture);
		this.renderer.destroy();
		this.attribBuffer.destroy();
		this.blackTexture.destroy();
	}
}
