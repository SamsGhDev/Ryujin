import * as THREE from 'three';

interface Look {
  vertexShader: string;
  fragmentShader: string;
  /** Lets colours cover what is behind them, add light to it, or both. */
  blended?: boolean;
}

const lifetime = /* glsl */ `
  attribute vec2 aLife;
  uniform float uTime;
  /** 0 when the instance appears, 1 when it ends. */
  float age() { return (uTime - aLife.x) / aLife.y; }
  bool isOver() { float t = age(); return t < 0.0 || t >= 1.0; }
`;

/** One draw call for many short-lived instances. The GPU moves them, so each costs the processor nothing after \`add\`. */
export class Pool {
  readonly object: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly capacity: number;
  private readonly time = { value: 0 };
  /** Drawn empty for one frame, so that the shader is ready before the first attack. */
  private warmingUp = true;
  private next = 0;
  private end = 0;

  constructor(shape: THREE.BufferGeometry, capacity: number, fields: Record<string, number>, { vertexShader, fragmentShader, blended = true }: Look) {
    this.capacity = capacity;
    const geometry = new THREE.InstancedBufferGeometry().setIndex(shape.getIndex());
    for (const [name, attribute] of Object.entries(shape.attributes)) geometry.setAttribute(name, attribute);
    for (const [name, size] of Object.entries({ ...fields, aLife: 2 })) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage));
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      uniforms: { uTime: this.time },
      vertexShader: lifetime + vertexShader,
      fragmentShader,
      side: THREE.DoubleSide,
      ...(blended ? { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor } : {}),
    });
    this.object = new THREE.Mesh(geometry, material);
    this.object.frustumCulled = false;
  }

  /** Replaces the oldest instance when the pool is full. */
  add(span: number, values: Record<string, readonly number[]>): void {
    const { geometry } = this.object;
    const index = this.next;
    this.next = (index + 1) % this.capacity;
    for (const [name, value] of Object.entries({ ...values, aLife: [this.time.value, span] })) {
      const attribute = geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
      attribute.set(value, index * attribute.itemSize);
      attribute.addUpdateRange(index * attribute.itemSize, attribute.itemSize);
      attribute.needsUpdate = true;
    }
    geometry.instanceCount = Math.max(geometry.instanceCount, index + 1);
    this.end = Math.max(this.end, this.time.value + span);
    this.object.visible = true;
  }

  update(elapsed: number): void {
    this.time.value += elapsed;
    if (this.warmingUp) {
      this.warmingUp = false;
      return;
    }
    if (this.time.value < this.end || !this.object.visible) return;
    this.object.visible = false;
    this.object.geometry.instanceCount = 0;
    this.next = 0;
  }
}

/** Colours as written in the shaders, without conversion: these materials draw straight to the screen. */
export function tone(color: string): [number, number, number] {
  const { r, g, b } = new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace);
  return [r, g, b];
}

export const noise = /* glsl */ `
  float scatter(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(scatter(cell), scatter(cell + vec2(1.0, 0.0)), f.x), mix(scatter(cell + vec2(0.0, 1.0)), scatter(cell + 1.0), f.x), f.y);
  }
`;
