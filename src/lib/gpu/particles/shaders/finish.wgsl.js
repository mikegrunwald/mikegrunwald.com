// Fullscreen finish: scene + bloom (additive, keeps the scene's alpha so the
// glow adds over the fluid) + vignette. Runs through fluid/passes.js
// createPass, whose shared vertex reads `uniforms.texelSize`.
export const HERO_FINISH_FRAG = /* wgsl */ `
struct Uniforms {
  texelSize: vec2f,
  bloomIntensity: f32,
  vignette: f32,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let s = textureSample(sceneTex, linearSampler, in.vUv);
  let b = textureSample(bloomTex, linearSampler, in.vUv).rgb * uniforms.bloomIntensity;
  let v = 1.0 - uniforms.vignette * smoothstep(0.35, 1.0, length(in.vUv - vec2f(0.5)) * 1.3);
  return vec4f((s.rgb + b) * v, s.a);
}
`;
