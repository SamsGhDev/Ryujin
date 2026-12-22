// Prepares a Meshy download for the game: npm run models -- <source.glb> <name>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { MeshoptSimplifier } from 'meshoptimizer';
import * as THREE from 'three';

const BYTE = 5120;
const FLOAT = 5126;
const UNSIGNED_INT = 5125;
const UNSIGNED_SHORT = 5123;
const COLOR_SIZE = 1024;
const MASK_SIZE = 512;
const TRIANGLES = 12_000;

interface Shape {
  /** Height in world units. */
  height: number;
  /** Turn that makes the head look towards +Z. */
  turn: number;
  /** Stretches a model that was sculpted too flat. */
  depth: number;
}

const shapes: Record<string, Shape> = {
  okibi: { height: 2.7, turn: 0, depth: 1 },
  shizuku: { height: 2.6, turn: Math.PI / 2, depth: 1.8 },
  hibana: { height: 2.8, turn: 0, depth: 1 },
};

const [source, name] = process.argv.slice(2);
const shape = shapes[name ?? ''];
if (!source || !name || !shape) throw new Error(`Usage: npm run models -- <source.glb> <${Object.keys(shapes).join('|')}>`);

/** One shared normal per position, so that neither facets nor texture seams show in the light. */
function smooth(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex()!;
  const sums = new Map<string, THREE.Vector3>();
  const key = (i: number): string => [position.getX(i), position.getY(i), position.getZ(i)].map((v) => Math.round(v * 1000)).join();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < index.count; i += 3) {
    const corners = [index.getX(i), index.getX(i + 1), index.getX(i + 2)] as const;
    [a, b, c].forEach((v, n) => v.fromBufferAttribute(position, corners[n]!));
    const face = b.clone().sub(a).cross(c.clone().sub(a));
    for (const corner of corners) sums.set(key(corner), (sums.get(key(corner)) ?? new THREE.Vector3()).add(face));
  }
  const normal = new THREE.Float32BufferAttribute(new Float32Array(position.count * 3), 3);
  for (let i = 0; i < position.count; i++) normal.setXYZ(i, ...sums.get(key(i))!.clone().normalize().toArray());
  geometry.setAttribute('normal', normal);
}

interface Source {
  geometry: THREE.BufferGeometry;
  picture: string;
}

/** Reads the one mesh and the colour picture of a GLB file. */
function readSource(path: string): Source {
  const bytes = readFileSync(path);
  const jsonLength = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  const slice = (view: number): Uint8Array<ArrayBuffer> => {
    const { byteOffset = 0, byteLength } = gltf.bufferViews[view];
    return new Uint8Array(bytes.subarray(28 + jsonLength + byteOffset, 28 + jsonLength + byteOffset + byteLength));
  };
  const accessor = (id: number) => ({ ...gltf.accessors[id], data: slice(gltf.accessors[id].bufferView).buffer });
  if (gltf.meshes.length !== 1 || gltf.meshes[0].primitives.length !== 1) throw new Error('Expected one mesh');
  if (gltf.nodes.length !== 1) throw new Error('Expected one node');
  const { matrix, translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] } = gltf.nodes[0];
  const placed = matrix ? new THREE.Matrix4().fromArray(matrix) : new THREE.Matrix4().compose(new THREE.Vector3(...translation), new THREE.Quaternion(...rotation), new THREE.Vector3(...scale));
  const { attributes, indices, material } = gltf.meshes[0].primitives[0];
  const index = accessor(indices);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(accessor(attributes.POSITION).data), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(accessor(attributes.TEXCOORD_0).data), 2));
  geometry.setIndex(new THREE.BufferAttribute(index.componentType === UNSIGNED_INT ? new Uint32Array(index.data) : Uint32Array.from(new Uint16Array(index.data)), 1));
  geometry.applyMatrix4(placed);
  const image = gltf.images[gltf.textures[gltf.materials[material].pbrMetallicRoughness.baseColorTexture.index].source];
  return { geometry, picture: `data:${image.mimeType};base64,${Buffer.from(slice(image.bufferView)).toString('base64')}` };
}

async function reduce(full: THREE.BufferGeometry, triangles: number): Promise<THREE.BufferGeometry> {
  await MeshoptSimplifier.ready;
  const position = full.getAttribute('position').array as Float32Array;
  const uv = full.getAttribute('uv').array as Float32Array;
  const [index] = MeshoptSimplifier.simplifyWithAttributes(full.getIndex()!.array as Uint32Array, position, 3, uv, 2, [1, 1], null, triangles * 3, 1, ['Permissive', 'Prune']);
  const [remap, count] = MeshoptSimplifier.compactMesh(index);
  const small = { position: new Float32Array(count * 3), uv: new Float32Array(count * 2) };
  remap.forEach((to, from) => {
    if (to === 0xffffffff) return;
    small.position.set(position.subarray(from * 3, from * 3 + 3), to * 3);
    small.uv.set(uv.subarray(from * 2, from * 2 + 2), to * 2);
  });
  return new THREE.BufferGeometry()
    .setAttribute('position', new THREE.BufferAttribute(small.position, 3))
    .setAttribute('uv', new THREE.BufferAttribute(small.uv, 2))
    .setIndex(new THREE.BufferAttribute(index, 1));
}

function pose(geometry: THREE.BufferGeometry, { height, turn, depth }: Shape): void {
  geometry.scale(1, 1, depth).rotateY(turn);
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const scale = height / (max.y - min.y);
  geometry.translate(-(min.x + max.x) / 2, -min.y, -(min.z + max.z) / 2).scale(scale, scale, scale);
  smooth(geometry);
}

/** Three signed bytes per normal, padded to four as the format requires. */
function packNormals(normal: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Int8Array {
  const packed = new Int8Array(normal.count * 4);
  for (let i = 0; i < normal.count; i++) packed.set([normal.getX(i), normal.getY(i), normal.getZ(i)].map((v) => Math.round(v * 127)), i * 4);
  return packed;
}

function writeGlb(geometry: THREE.BufferGeometry, path: string): void {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex()!;
  const small = position.count <= 0xffff;
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const parts = [
    new Float32Array(position.array),
    packNormals(geometry.getAttribute('normal')),
    Uint16Array.from(geometry.getAttribute('uv').array, (v) => Math.round(Math.min(1, Math.max(0, v)) * 0xffff)),
    small ? new Uint16Array(index.array) : new Uint32Array(index.array),
  ];
  const chunks: Buffer[] = [];
  let offset = 0;
  const bufferViews = parts.map((part) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: part.byteLength, ...(part instanceof Int8Array ? { byteStride: 4 } : {}) };
    chunks.push(Buffer.from(part.buffer), Buffer.alloc((4 - (part.byteLength % 4)) % 4));
    offset = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    return view;
  });
  const gltf = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_mesh_quantization'],
    extensionsRequired: ['KHR_mesh_quantization'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 }] }],
    accessors: [
      { bufferView: 0, componentType: FLOAT, count: position.count, type: 'VEC3', min: min.toArray(), max: max.toArray() },
      { bufferView: 1, componentType: BYTE, normalized: true, count: position.count, type: 'VEC3' },
      { bufferView: 2, componentType: UNSIGNED_SHORT, normalized: true, count: position.count, type: 'VEC2' },
      { bufferView: 3, componentType: small ? UNSIGNED_SHORT : UNSIGNED_INT, count: index.count, type: 'SCALAR' },
    ],
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const text = JSON.stringify(gltf);
  const json = Buffer.from(text.padEnd(text.length + ((4 - (text.length % 4)) % 4)));
  const header = Buffer.alloc(20);
  header.write('glTF', 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + offset, 8);
  header.writeUInt32LE(json.length, 12);
  header.write('JSON', 16);
  const binary = Buffer.alloc(8);
  binary.writeUInt32LE(offset, 0);
  binary.write('BIN\0', 4);
  writeFileSync(path, Buffer.concat([header, json, binary, ...chunks]));
  console.log(`${path}: ${index.count / 3} triangles, ${position.count} vertices`);
}

// Red marks the starry parts and green the glowing ones, judged by colour.
async function writeTextures(url: string, out: string, name: string): Promise<void> {
  const channel = process.env['BROWSER_CHANNEL'];
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage();
    const [color, mask] = await page.evaluate(async ({ url, colorSize, maskSize, name }) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const draw = (size: number, filter = 'none') => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const context = canvas.getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        context.filter = filter;
        context.drawImage(image, 0, 0, size, size);
        return { canvas, context };
      };
      const paint = draw(colorSize);
      const marks = draw(maskSize, 'blur(1px)');
      const pixels = marks.context.getImageData(0, 0, maskSize, maskSize);
      const { data } = pixels;
      const ramp = (from: number, to: number, value: number) => Math.min(1, Math.max(0, (value - from) / (to - from)));
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255];
        const nebula = ramp(0.24, 0.4, b / (r + 0.01)) * ramp(-0.02, 0.04, b - g * 0.92) * ramp(0.15, 0.25, r);
        const orange = ramp(0.75, 0.9, r) * ramp(0.35, 0.5, g) * ramp(0.4, 0.55, 1 - b / (r + 0.01));
        const sun = ramp(0.86, 0.97, r) * ramp(0.68, 0.85, g);
        const deepBlue = ramp(0.1, 0.3, b - r) * ramp(0.75, 0.45, r + g * 0.5);
        const crystal = ramp(0.7, 0.9, b) * ramp(0.6, 0.8, g) * ramp(0.15, 0.4, b - r);
        const fiery = name === 'okibi';
        data[i] = 255 * (fiery ? Math.max(nebula, orange * 0.35) : deepBlue);
        data[i + 1] = 255 * (fiery ? Math.max(orange * 0.5, sun) : crystal);
        data[i + 2] = 0;
      }
      marks.context.putImageData(pixels, 0, 0);
      return [paint.canvas.toDataURL('image/webp', 0.76), marks.canvas.toDataURL('image/webp', 0.6)];
    }, { url, colorSize: COLOR_SIZE, maskSize: MASK_SIZE, name });
    writeFileSync(`${out}.webp`, Buffer.from(color!.split(',')[1]!, 'base64'));
    writeFileSync(`${out}-mask.webp`, Buffer.from(mask!.split(',')[1]!, 'base64'));
  } finally {
    await browser.close();
  }
}

const folder = 'packages/client/public/models';
mkdirSync(folder, { recursive: true });
const { geometry, picture } = readSource(source);
const small = await reduce(geometry, TRIANGLES);
pose(small, shape);
writeGlb(small, `${folder}/${name}.glb`);
await writeTextures(picture, `${folder}/${name}`, name);
