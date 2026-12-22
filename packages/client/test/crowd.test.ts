import { createBattle, forestEdge } from '@ryujin/sim';
import type { Battle, EnemyKind } from '@ryujin/sim';
import * as THREE from 'three';
import { beforeEach, expect, it, vi } from 'vitest';

const models = vi.hoisted(() => ({ modelOf: vi.fn(), readyModel: vi.fn() }));
vi.mock('../src/scene/models.ts', () => models);

const camera = new THREE.PerspectiveCamera();
const model = { geometry: new THREE.BoxGeometry(), map: new THREE.Texture() };

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  models.modelOf.mockReset().mockReturnValue(null);
  models.readyModel.mockReset().mockReturnValue(null);
});

function battleWith(...kinds: EnemyKind[]): Battle {
  const battle = createBattle(forestEdge, 1);
  battle.enemies = kinds.map((kind, id) => ({ id, kind, progress: 2000 + id * 900, health: 50, maxHealth: 100, burnTicks: 0, burnDamage: 0, slowTicks: 0, slowPercent: 0, route: kind === 'glider' ? 'air' : 'path' }));
  return battle;
}

async function createCrowd() {
  const { EnemyCrowd } = await import('../src/scene/enemies.ts');
  const crowd = new EnemyCrowd();
  const meshes = crowd.object.children as THREE.InstancedMesh[];
  return { show: (battle: Battle) => crowd.update(battle, 1, 0.016, 1, camera), meshes, crowd };
}

it('replaces the built-in hunter by its model during a battle, in the same batch', async () => {
  const { show, meshes } = await createCrowd();
  const battle = battleWith('soldier', 'soldier', 'glider');
  show(battle);
  const [batches, soldier] = [meshes.length, meshes[0]!];
  expect(soldier.count).toBe(2);
  const builtIn = soldier.geometry;
  models.readyModel.mockImplementation((name) => (name === 'soldier' ? model : null));
  show(battle);
  expect(meshes).toHaveLength(batches);
  expect(soldier.geometry).not.toBe(builtIn);
  expect(soldier.geometry.getAttribute('position')).toBe(model.geometry.getAttribute('position'));
  expect((soldier.material as THREE.MeshLambertMaterial).map).toBe(model.map);
  expect(soldier.count).toBe(2);
  const upgraded = soldier.geometry;
  show(battle);
  expect(soldier.geometry).toBe(upgraded);
});

it('asks for a missing model when its hunters appear, not on every frame', async () => {
  const { show } = await createCrowd();
  const battle = battleWith('runner', 'glider');
  for (let i = 0; i < 5; i++) show(battle);
  expect(models.modelOf.mock.calls).toEqual([['runner']]);
  show(battleWith());
  show(battle);
  expect(models.modelOf).toHaveBeenCalledTimes(2);
});

it('draws a health bar only for wounded hunters', async () => {
  const { show, meshes } = await createCrowd();
  const battle = battleWith('soldier', 'swarm');
  battle.enemies[0]!.health = 100;
  show(battle);
  expect(meshes.at(-1)!.count).toBe(1);
});
