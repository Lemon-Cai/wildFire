// 用 Cesium 地理线段和材质动画展示当前风速、吹向。该图层读取风况，蔓延系数由求解器计算。
export function createWindLayer(C, scene, geography, world) {
  const streams = scene.primitives.add(new C.PolylineCollection({ show: false }));
  const color = C.Color.fromCssColorString('#aef3ef');
  const trackLength = 110;
  const rows = 12;
  const columns = 20;
  const speedup = 60;
  let speed = 0;
  let bearing;
  let opacity = 0;
  let animate = true;
  let previousTick;
  let travel = 0;

  // 共享多套不同相位的线段材质，让风流纹理在整张地图上错开。
  const materials = Array.from({ length: 6 }, (_, i) => new C.Material({
    fabric: {
      type: 'LinfenWindTrail',
      uniforms: { windColor: color.clone(), phase: i / 6 },
      source: `
        czm_material czm_getMaterial(czm_materialInput materialInput)
        {
          czm_material material = czm_getDefaultMaterial(materialInput);
          float along = materialInput.st.s;
          float streak = fract(along - phase);
          float tail = smoothstep(0.0, 0.29, streak) * (1.0 - smoothstep(0.29, 0.37, streak));
          float ends = smoothstep(0.0, 0.12, along) * (1.0 - smoothstep(0.88, 1.0, along));
          float edge = 1.0 - smoothstep(0.17, 0.5, abs(materialInput.st.t - 0.5));
          material.diffuse = windColor.rgb;
          material.alpha = windColor.a * tail * ends * edge;
          return material;
        }`,
    },
    translucent: true,
  }));

  // 用稳定的伪随机量打散各流线起点，重绘时位置可复现。
  function jitter(i) {
    const value = Math.sin(i * 73.15 + 5.6) * 47733.17;
    return value - Math.floor(value);
  }

  const tracks = Array.from({ length: rows * columns }, (_, i) => ({
    line: streams.add({ width: 2.6, material: materials[i % materials.length] }),
    x: (i % columns + .16 + jitter(i * 3) * .68) * world.width / columns,
    y: (Math.floor(i / columns) + .16 + jitter(i * 3 + 1) * .68) * world.height / rows,
    lift: 115 + jitter(i * 3 + 2) * 95,
  }));

  // 用正北起算方位角更新流线端点，在每个端点重新采样地表高度。
  function setBearing(direction) {
    const angle = C.Math.toRadians(direction);
    const dx = Math.sin(angle) * trackLength;
    const dy = -Math.cos(angle) * trackLength;
    for (const { line, x, y, lift } of tracks) {
      line.positions = Array.from({ length: 11 }, (_, i) => {
        const along = i / 10 - .5;
        const [lon, lat] = geography.toDegrees(x + along * dx, y + along * dy);
        const height = geography.height(lon, lat) * geography.verticalScale + lift;
        return C.Cartesian3.fromDegrees(lon, lat, height);
      });
    }
  }

  // 每次渲染前按实际时间差推进材质。风速换为米/秒后再应用演示动画倍率。
  scene.preUpdate.addEventListener(() => {
    if (!streams.show || !animate) {
      previousTick = undefined;
      return;
    }
    const now = performance.now();
    previousTick ??= now;
    const elapsed = now - previousTick;
    if (elapsed < 30) return;
    previousTick = now;
    const distance = Math.min(elapsed, 100) / 1000 * speed / 3.6 * speedup;
    travel = (travel + distance / (trackLength * geography.metrePerUnit)) % 1;
    materials.forEach((material, i) => { material.uniforms.phase = (travel + i / materials.length) % 1; });
    scene.requestRender();
  });

  // 根据当前风况、图层透明度和减弱动效偏好配置风场显示。
  return function setWind(wind, alpha, motion) {
    const direction = Math.round(wind.direction * 2) / 2;
    if (bearing === direction && speed === wind.speed && alpha === opacity && animate === motion) return;
    speed = wind.speed;
    animate = motion;
    opacity = alpha;
    streams.show = speed > 0 && opacity > 0;
    if (streams.show && direction !== bearing) {
      setBearing(direction);
      bearing = direction;
    }
    materials.forEach(material => { material.uniforms.windColor.alpha = alpha * .86; });
    scene.requestRender();
  };
}
