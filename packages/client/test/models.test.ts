import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const folder = new URL('../public/models/', import.meta.url);
const files = readdirSync(folder);
const dragons = ['okibi', 'shizuku', 'hibana'];
const TRIANGLES = 15_000;
const DRAGON_BYTES = 700 * 1024;

interface Gltf {
  accessors: { count: number }[];
  images?: unknown[];
  extensionsRequired?: string[];
  meshes: { primitives: { attributes: Record<string, number>; indices: number }[] }[];
}

function read(name: string): Gltf {
  const bytes = readFileSync(new URL(`${name}.glb`, folder));
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString()) as Gltf;
}

describe.each(dragons)('%s model', (name) => {
  it('is light enough for a phone', () => {
    const triangles = read(name).meshes.flatMap((m) => m.primitives).reduce((sum, p) => sum + read(name).accessors[p.indices]!.count / 3, 0);
    expect(triangles).toBeGreaterThan(1000);
    expect(triangles).toBeLessThanOrEqual(TRIANGLES);
    const bytes = files.filter((file) => file.startsWith(`${name}.`) || file.startsWith(`${name}-`)).reduce((sum, file) => sum + statSync(new URL(file, folder)).size, 0);
    expect(bytes).toBeLessThanOrEqual(DRAGON_BYTES);
  });

  it('can be shaded and textured', () => {
    for (const { attributes } of read(name).meshes.flatMap((m) => m.primitives)) expect(Object.keys(attributes).sort()).toEqual(['NORMAL', 'POSITION', 'TEXCOORD_0']);
    expect(files).toContain(`${name}.webp`);
    expect(files).toContain(`${name}-mask.webp`);
  });

  it('loads under the security policy, which blocks blob downloads and WebAssembly', () => {
    expect(read(name).images ?? []).toEqual([]);
    expect(read(name).extensionsRequired ?? []).toEqual(['KHR_mesh_quantization']);
  });
});
