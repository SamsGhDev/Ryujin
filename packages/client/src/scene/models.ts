import type { DragonId } from '@ryujin/sim';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export type ModelName = DragonId;

export interface Model {
  geometry: THREE.BufferGeometry;
  map: THREE.Texture;
  mask: THREE.Texture;
}

const modelNames: ModelName[] = ['okibi', 'shizuku', 'hibana'];

const ready = new Map<ModelName, Model>();
const loading = new Set<ModelName>();

async function picture(url: string): Promise<THREE.Texture> {
  const texture = await new THREE.TextureLoader().loadAsync(url);
  texture.flipY = false;
  texture.anisotropy = 4;
  return texture;
}

async function load(name: ModelName): Promise<void> {
  const url = `./models/${name}`;
  const [gltf, map, mask] = await Promise.all([new GLTFLoader().loadAsync(`${url}.glb`), picture(`${url}.webp`), picture(`${url}-mask.webp`)]);
  map.colorSpace = THREE.SRGBColorSpace;
  let geometry: THREE.BufferGeometry | undefined;
  gltf.scene.traverse((node) => {
    if (node instanceof THREE.Mesh) geometry ??= node.geometry as THREE.BufferGeometry;
  });
  if (!geometry) throw new Error(`No mesh in ${url}.glb`);
  ready.set(name, { geometry, map, mask });
}

function download(name: ModelName): void {
  if (loading.has(name)) return;
  loading.add(name);
  load(name)
    .catch((error: unknown) => console.warn(`Model ${name} is unavailable, using the built-in dragon`, error))
    .finally(() => loading.delete(name));
}

/** Null until the model is downloaded. Asking again after a failure retries it. */
export function modelOf(name: ModelName): Model | null {
  const model = ready.get(name);
  if (!model) download(name);
  return model ?? null;
}

// The home screen comes first: models only download once it is shown.
if (document.readyState === 'complete') modelNames.forEach(download);
else window.addEventListener('load', () => modelNames.forEach(download), { once: true });
