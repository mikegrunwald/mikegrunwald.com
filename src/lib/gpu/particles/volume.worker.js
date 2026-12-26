import { sampleVolumeSpawn } from './volume.js';
import { mulberry32 } from '../utils/rng.js';

self.onmessage = ({ data: { imageData, seed, options } }) => {
	const spawn = sampleVolumeSpawn(imageData, { ...options, rng: mulberry32(seed) });
	const { pos, normal, brightness, attrib, bounds } = spawn;
	self.postMessage({ pos, normal, brightness, attrib, bounds }, [
		pos.buffer,
		normal.buffer,
		brightness.buffer,
		attrib.buffer
	]);
};
