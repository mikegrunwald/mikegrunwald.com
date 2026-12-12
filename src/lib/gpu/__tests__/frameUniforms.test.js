import { describe, it, expect } from 'vitest';
import {
	FRAME_STRUCT_WGSL,
	FRAME_LAYOUT,
	FRAME_UNIFORM_FLOATS,
	FRAME_UNIFORM_BYTES,
	packFrame
} from '../particles/frameUniforms.js';

const TYPES = {
	f32: { align: 4, size: 4 },
	vec2f: { align: 8, size: 8 },
	vec3f: { align: 16, size: 12 },
	vec4f: { align: 16, size: 16 },
	mat4x4f: { align: 16, size: 64 }
};

function wgslOffsets(src) {
	const body = src.slice(src.indexOf('{') + 1, src.lastIndexOf('}'));
	const fields = body
		.split('\n')
		.map((l) => l.trim().replace(/,$/, ''))
		.filter(Boolean)
		.map((l) => l.split(':').map((s) => s.trim()));
	let offset = 0;
	let maxAlign = 4;
	const out = {};
	for (const [name, type] of fields) {
		const t = TYPES[type];
		offset = Math.ceil(offset / t.align) * t.align;
		out[name] = [offset / 4, t.size / 4];
		offset += t.size;
		maxAlign = Math.max(maxAlign, t.align);
	}
	return { fields: out, size: Math.ceil(offset / maxAlign) * maxAlign };
}

describe('Frame uniform layout', () => {
	it('matches the WGSL struct under WGSL alignment rules', () => {
		const { fields, size } = wgslOffsets(FRAME_STRUCT_WGSL);
		expect(fields).toEqual(FRAME_LAYOUT);
		expect(size).toBe(FRAME_UNIFORM_BYTES);
		expect(FRAME_UNIFORM_FLOATS * 4).toBe(FRAME_UNIFORM_BYTES);
	});

	it('packs each field at its offset', () => {
		const values = {};
		for (const [name, [, len]] of Object.entries(FRAME_LAYOUT)) {
			values[name] = len === 1 ? 7 : Array.from({ length: len }, (_, i) => i + 1);
		}
		const out = packFrame(new Float32Array(FRAME_UNIFORM_FLOATS), values);
		const [o] = FRAME_LAYOUT.albedo;
		expect(Array.from(out.slice(o, o + 3))).toEqual([1, 2, 3]);
		expect(out[FRAME_LAYOUT.roughness[0]]).toBe(7);
		expect(out[FRAME_LAYOUT.mirrorViewProj[0] + 15]).toBe(16);
		// the bead/reflection scalars fill the struct's last slot (no padding left)
		expect(FRAME_LAYOUT.frameDt[0]).toBe(FRAME_UNIFORM_FLOATS - 1);
	});

	it('throws on a missing field', () => {
		expect(() => packFrame(new Float32Array(FRAME_UNIFORM_FLOATS), {})).toThrow(/viewProj/);
	});
});
