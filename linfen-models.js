// 加载演练设备的 GLB 模型并为在场设备创建可独立控制的实例。
import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import { DRACOLoader } from './vendor/loaders/DRACOLoader.js';

const sources = {
  quad: { file: 'uav.glb', span: 158 },
  heavy: { file: 'animated_agricultural_drone.glb', span: 233 },
  engine: { file: 'firetruck.glb', span: 142, ground: true, turn: Math.PI },
};

// 并行读取不同机型，提取动画并按模型尺寸归一化。单个资产缺失时由渲染端选备用模型。
export async function loadUnitModels() {
  const draco = new DRACOLoader().setDecoderPath(new URL('./vendor/draco/', import.meta.url).href).setWorkerLimit(2);
  const loader = new GLTFLoader().setDRACOLoader(draco);
  const models = new Map();
  try {
    await Promise.all(Object.entries(sources).map(async ([key, source]) => {
      try {
        const url = new URL('./assets/models/' + source.file, import.meta.url);
        const gltf = await loader.loadAsync(url.href);
        const bounds = new THREE.Box3().setFromObject(gltf.scene);
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        const scale = source.span / Math.max(size.x, size.z);
        const art = new THREE.Group();
        gltf.scene.scale.multiplyScalar(scale);
        gltf.scene.position.set(-center.x * scale, -(source.ground ? bounds.min.y : center.y) * scale, -center.z * scale);
        art.rotation.y = source.turn ?? 0;
        art.add(gltf.scene);
        models.set(key, { art, clip: gltf.animations[0] });
      } catch (error) {
        console.warn('无法加载演练模型 ' + source.file, error);
      }
    }));
    return models;
  } finally {
    draco.dispose();
  }
}

// 每台设备克隆模型和材质，便于各自调整不透明度及推进动画。
export function instantiateUnit(source) {
  const model = new THREE.Group();
  const art = source.art.clone(true);
  const copies = new Map();
  // 实例内部共享材质副本，同时避免改动缓存的模型原件。
  function materialCopy(original) {
    if (!copies.has(original)) copies.set(original, original.clone());
    return copies.get(original);
  }
  art.traverse(node => {
    if (!node.isMesh) return;
    node.material = Array.isArray(node.material) ? node.material.map(materialCopy) : materialCopy(node.material);
  });
  model.add(art);
  const mixer = source.clip ? new THREE.AnimationMixer(art) : null;
  mixer?.clipAction(source.clip).play();
  return { model, mixer, duration: source.clip?.duration };
}
