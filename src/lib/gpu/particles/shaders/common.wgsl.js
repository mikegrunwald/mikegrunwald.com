// Shared WGSL guards for the hero passes (NaN/Inf can hang or blank a frame).
export const COMMON_WGSL = /* wgsl */ `
fn isFiniteF(x: f32) -> bool { return (bitcast<u32>(x) & 0x7f800000u) != 0x7f800000u; }
fn finite3(v: vec3f) -> bool { return isFiniteF(v.x) && isFiniteF(v.y) && isFiniteF(v.z); }
fn safe3(c: vec3f) -> vec3f {
  if (!finite3(c)) { return vec3f(0.0); }
  return max(c, vec3f(0.0));
}
// sRGB-ish display value (panel colours, the fluid texture) -> linear for the
// HDR scene that the finish pass tone-maps with AgX.
fn toLinear(c: vec3f) -> vec3f { return pow(max(c, vec3f(0.0)), vec3f(2.2)); }
`;
