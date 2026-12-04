// Cesium 绘制地球、真实地形与影像，Three.js 在同一相机下叠加火场纹理和演练模型。
import * as THREE from './vendor/three.module.js';
import { createWindLayer } from './linfen-wind.js?v=cesium-wind';
import { instantiateUnit, loadUnitModels } from './linfen-models.js';
import { createCorridorRoadLayer, createCoverageLayer } from './linfen-coverage.js';

// 给程序化备用模型添加一个部件，平移量使用 Three.js 的场景轴。
function addPart(group, geometry, color, x = 0, y = 0, z = 0) {
  const part = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color }));
  part.position.set(x, y, z);
  group.add(part);
  return part;
}

// GLB 无法读取时使用基础机体和独立旋翼，以便演练航迹仍能显示。
function droneModel(accent) {
  const model = new THREE.Group();
  addPart(model, new THREE.BoxGeometry(42, 14, 32), accent);
  addPart(model, new THREE.BoxGeometry(34, 5, 27), 0xcbeade, 0, 9, 0);
  addPart(model, new THREE.SphereGeometry(8, 10, 8), 0x101c21, 0, -9, -6);
  const blade = new THREE.BoxGeometry(27, 2, 4);
  const motor = new THREE.CylinderGeometry(5, 6, 8, 10);
  const arms = new THREE.BoxGeometry(87, 4, 5);
  const rotors = [];
  for (const angle of [Math.PI / 4, -Math.PI / 4]) {
    addPart(model, arms, 0x254a4c).rotation.y = angle;
  }
  for (const x of [-29, 29]) {
    for (const z of [-29, 29]) {
      addPart(model, motor, accent, x, 4, z);
      rotors.push(addPart(model, blade, 0xe0f4eb, x, 9, z));
    }
  }
  model.scale.setScalar(2.6);
  return { model, rotors };
}

// 用基础几何体搭建备用消防车，保持车辆图层可用。
function engineModel() {
  const model = new THREE.Group();
  addPart(model, new THREE.BoxGeometry(56, 14, 30), 0xd94930, -5, 15);
  addPart(model, new THREE.BoxGeometry(24, 22, 30), 0xd94930, 23, 19);
  addPart(model, new THREE.BoxGeometry(12, 8, 27), 0x234453, 29, 25);
  addPart(model, new THREE.BoxGeometry(54, 7, 27), 0xdadbd2, -5, 24);
  addPart(model, new THREE.BoxGeometry(6, 4, 18), 0xfab556, 20, 32);
  const wheel = new THREE.CylinderGeometry(7, 7, 5, 12);
  for (const x of [-25, 23]) {
    for (const z of [-15, 15]) {
      addPart(model, wheel, 0x152125, x, 7, z).rotation.x = Math.PI / 2;
    }
  }
  model.scale.setScalar(2.6);
  return model;
}

// 初始化两个渲染器和地图图层，向工作台提供绘制、地表选点和坐标投影接口。
export async function createLinfenRenderer(container, canvas, geo, world) {
  const C = globalThis.Cesium;
  if (!C) throw new Error('Cesium 未加载');

  const widget = new C.CesiumWidget(container, {
    baseLayer: false,
    skyBox: false,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
  });
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setClearColor(0x000000, 0);
    const scene = widget.scene;
    scene.screenSpaceCameraController.enableInputs = false;
    scene.globe.depthTestAgainstTerrain = true;
    scene.globe.maximumScreenSpaceError = 1.5;
    scene.globe.baseColor = C.Color.fromCssColorString('#849784');
    scene.backgroundColor = C.Color.fromCssColorString('#a4bac4');
    scene.verticalExaggeration = geo.verticalScale;
    scene.verticalExaggerationRelativeHeight = 0;
    const setWind = createWindLayer(C, scene, geo, world);
    const setCoverage = createCoverageLayer(C, scene, geo);
    const setCorridorRoads = createCorridorRoadLayer(C, scene);

    // 将原始高程按 Cesium 地理瓦片范围采样。高程夸张由场景配置统一应用。
    const tilingScheme = new C.GeographicTilingScheme();
    const size = 65;
    scene.globe.terrainProvider = new C.CustomHeightmapTerrainProvider({
      tilingScheme, width: size, height: size,
      callback(x, y, level) {
        const rect = tilingScheme.tileXYToRectangle(x, y, level);
        const west = C.Math.toDegrees(rect.west);
        const north = C.Math.toDegrees(rect.north);
        const dx = C.Math.toDegrees(rect.east - rect.west) / (size - 1);
        const dy = C.Math.toDegrees(rect.north - rect.south) / (size - 1);
        const heights = new Float32Array(size * size);
        for (let row = 0; row < size; row += 1) {
          for (let col = 0; col < size; col += 1) {
            heights[row * size + col] = geo.height(west + col * dx, north - row * dy);
          }
        }
        return heights;
      },
    });
    // 模型与影像配置可以并行加载。离线影像按省域、临汾全域、局部细节的顺序叠加。
    const modelsReady = loadUnitModels();
    const detailImagery = fetch(new URL('linfen-imagery.json', geo.mapFiles))
      .then(response => response.ok ? response.json() : null).catch(() => null);
    const credit = 'EOxCloudless by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)';
    const imagery = await Promise.all([
      ['province.jpg', geo.provinceBounds],
      ['linfen.jpg', geo.localBounds],
      ['linfen-city.jpg', geo.cityBounds],
    ].map(([file, bounds]) => C.SingleTileImageryProvider.fromUrl(new URL(file, geo.mapFiles).href, {
      rectangle: C.Rectangle.fromDegrees(...bounds),
      credit,
    })));
    imagery.forEach(layer => scene.imageryLayers.addImageryProvider(layer));
    const municipalRectangle = C.Rectangle.fromDegrees(...geo.municipalBounds);
    scene.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({
      url: new URL('linfen-tiles/{z}/{x}/{y}.jpg', geo.mapFiles).href,
      tilingScheme: new C.GeographicTilingScheme({
        rectangle: municipalRectangle, numberOfLevelZeroTilesX: 1, numberOfLevelZeroTilesY: 1,
      }),
      tileWidth: 1024, tileHeight: 1024, maximumLevel: 2, credit,
    }), 1);

    // 在线影像通过 Web Mercator 瓦片加载，并裁到临汾范围。底层离线影像可填补在线缺块。
    function addWebMercatorImagery(url, maximumLevel, attribution) {
      const provider = new C.UrlTemplateImageryProvider({
        url, maximumLevel, credit: attribution, rectangle: municipalRectangle,
        tilingScheme: new C.WebMercatorTilingScheme(),
      });
      // An unavailable tile leaves the lower imagery layers visible.
      provider.errorEvent.addEventListener(() => {});
      scene.imageryLayers.addImageryProvider(provider);
    }

    addWebMercatorImagery(
      'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
      14, '<a href="https://maps.eox.at/" target="_blank" rel="noopener">' + credit + '</a>',
    );
    // 启用可选的高清图层前校验 URL 的瓦片占位符和服务提供的最高层级。
    const detail = await detailImagery;
    const hasDetail = detail && typeof detail.url === 'string' && typeof detail.credit === 'string' &&
      ['{z}', '{x}', '{y}'].every(tag => detail.url.includes(tag)) &&
      URL.canParse(detail.url, geo.mapFiles) &&
      Number.isInteger(detail.maximumLevel) && detail.maximumLevel >= 15 && detail.maximumLevel <= 21;
    if (hasDetail) addWebMercatorImagery(new URL(detail.url, geo.mapFiles).href, detail.maximumLevel, detail.credit);

    // 在演练原点建立东、北、天坐标系，并转换为 Three.js 使用的坐标轴。
    const origin = C.Cartesian3.fromDegrees(geo.origin.lon, geo.origin.lat);
    const frame = C.Transforms.eastNorthUpToFixedFrame(origin);
    const inverse = C.Matrix4.inverseTransformation(frame, new C.Matrix4());
    const worldToLocal = (lon, lat, height) => {
      const ecef = C.Cartesian3.fromDegrees(lon, lat, height);
      C.Matrix4.multiplyByPoint(inverse, ecef, ecef);
      return new THREE.Vector3(ecef.x, ecef.z, -ecef.y);
    };
    // 平面坐标先转经纬度，再叠加地形夸张和独立的离地高度。
    const localPoint = (x, y, lift = 0) => {
      const [lon, lat] = geo.toDegrees(x, y);
      return worldToLocal(lon, lat, geo.height(lon, lat) * geo.verticalScale + lift);
    };

    const overlays = new THREE.Scene();
    overlays.add(new THREE.HemisphereLight(0xfff9ed, 0x667c68, 2.3));
    const sunlight = new THREE.DirectionalLight(0xfff0df, 2);
    sunlight.position.set(-290, 800, -330);
    overlays.add(sunlight);
    const models = await modelsReady;
    canvas.dataset.unitModels = [...models.keys()].sort().join(' ');
    const perspective = new THREE.PerspectiveCamera(42, 1, 10, 3000000);
    const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 10, 3000000);
    let camera = perspective;
    const view = { x: 585, y: 312, zoom: 1, angle: .26, pitch: .56, overhead: false };
    // The overlay grid is georeferenced point by point and uses the same exaggerated height as the globe.
    // 按地图范围逐点采样高程，构造贴合地表的纹理网格。自定义火场可使用不同平面原点。
    function terrainSheet(lift, [left, top] = [0, 0]) {
      const across = 160;
      const down = 90;
      const vertices = [];
      const uv = [];
      const faces = [];
      for (let y = 0; y <= down; y += 1) {
        for (let x = 0; x <= across; x += 1) {
          const u = x / across;
          const v = y / down;
          vertices.push(...localPoint(left + u * world.width, top + v * world.height, lift).toArray());
          uv.push(u, v);
          if (x < across && y < down) {
            const a = y * (across + 1) + x;
            const b = a + across + 1;
            faces.push(a, b, a + 1, a + 1, b, b + 1);
          }
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geometry.setIndex(faces);
      return geometry;
    }

    // 先写入 Three.js 的地形深度，再绘制叠加纹理和设备模型。
    const occlusion = new THREE.Mesh(terrainSheet(3), new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
    const material = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, alphaTest: .002 });
    const incident = new THREE.Mesh(terrainSheet(30), material);
    incident.renderOrder = 2;
    incident.visible = false;
    overlays.add(occlusion, incident);
    const simulation = new THREE.Mesh(new THREE.BufferGeometry(), material.clone());
    simulation.renderOrder = 2;
    simulation.visible = false;
    overlays.add(simulation);
    let simulationOffset;
    const units = new Map();

    // 以原材质透明度为基准乘图层不透明度，反复调节时不会叠乘前一次结果。
    function applyOpacity(model, alpha) {
      if (model.userData.opacity === alpha) return;
      model.userData.opacity = alpha;
      model.traverse(node => {
        if (!node.isMesh) return;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        materials.forEach(material => {
          material.userData.originalOpacity ??= material.opacity;
          material.userData.originalTransparency ??= material.transparent;
          material.opacity = material.userData.originalOpacity * alpha;
          material.transparent = material.userData.originalTransparency || alpha < 1;
        });
      });
    }

    // 按设备 ID 复用渲染对象。机型模型缺失时创建备用程序模型。
    function getUnit(id, type, color) {
      if (!units.has(id)) {
        const source = models.get(type);
        const entry = source ? instantiateUnit(source) : type === 'engine' ? { model: engineModel() } : droneModel(color);
        const spray = new THREE.BufferGeometry();
        spray.setAttribute('position', new THREE.BufferAttribute(new Float32Array(36), 3));
        entry.suppression = new THREE.LineSegments(spray, new THREE.LineBasicMaterial({
          color: type === 'engine' ? 0xa2ddff : 0xc1f6ee, transparent: true, depthWrite: false,
        }));
        entry.suppression.frustumCulled = false;
        overlays.add(entry.model, entry.suppression);
        units.set(id, entry);
      }
      return units.get(id);
    }

    // 用当前时间的位置、航向、离地高度更新设备。动画时间随回放定位，洒水线为演练表现。
    function showUnit(entry, state, lift, alpha, effect) {
      const { model, rotors, mixer, duration, suppression } = entry;
      model.visible = true;
      model.position.copy(localPoint(...state.point, lift));
      model.rotation.y = -state.heading * Math.PI / 180;
      rotors?.forEach((rotor, i) => { rotor.rotation.y = state.time * 6 + i; });
      if (mixer && duration > 0) mixer.setTime(state.time * .55 % duration);
      applyOpacity(model, alpha);
      suppression.visible = effect;
      if (!effect) return;
      suppression.position.copy(model.position);
      suppression.rotation.y = model.rotation.y;
      suppression.material.opacity = alpha * .82;
      const positions = suppression.geometry.attributes.position;
      for (let i = 0; i < 6; i += 1) {
        const phase = (state.time * .83 + i / 6) % 1;
        const offset = (i - 2.5) * 18;
        if (state.flight) {
          positions.setXYZ(i * 2, offset * .65, -phase * lift, 0);
          positions.setXYZ(i * 2 + 1, offset, -Math.min(1, phase + .28) * lift, i % 2 ? -18 : 18);
        } else {
          positions.setXYZ(i * 2, 6, 24 + Math.sin(phase * Math.PI) * 48, -20 - phase * 240);
          positions.setXYZ(i * 2 + 1, offset, 20 + Math.sin((phase + .10) * Math.PI) * 42, -46 - phase * 240);
        }
      }
      positions.needsUpdate = true;
    }

    // 每帧先隐藏旧设备，再按本时刻的在空和地面设备状态显示。
    function setUnits(flights, trucks, alpha) {
      units.forEach(({ model, suppression }) => { model.visible = suppression.visible = false; });
      for (const flight of flights) {
        showUnit(getUnit(flight.flight.id, flight.flight.type, flight.flight.color), flight, flight.lift, alpha, flight.releasing);
      }
      for (const truck of trucks) {
        showUnit(getUnit(truck.unit.id, 'engine'), truck, truck.altitude, alpha, truck.fighting);
      }
    }

    const boundary = geo.boundary?.geometry;
    if (boundary) {
      const polygons = boundary.type === 'MultiPolygon' ? boundary.coordinates : [boundary.coordinates];
      const line = new THREE.LineBasicMaterial({ color: 0xd9efe0, transparent: true, opacity: .75 });
      for (const polygon of polygons) {
        const points = polygon[0].map(([lon, lat]) => worldToLocal(lon, lat, geo.height(lon, lat) * geo.verticalScale + 80));
        overlays.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), line));
      }
    }

    const position = new C.Cartesian3();
    const up = new C.Cartesian3();
    const direction = new C.Cartesian3();
    // 相机先定位在固定参考距离，再沿视线使用 Cesium 的缩放方法。最近视距与瓦片层级分别处理。
    const referenceDistance = geo.metrePerUnit * 820;
    const maximumZoom = referenceDistance / 25;
    let lastCamera;
    // 从同一地图视图计算 Cesium 相机，再同步 Three.js 的位置与投影。相机状态不变时可只刷新叠加层。
    function render() {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const aspect = width / height;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.6);
      if (canvas.width !== Math.floor(width * pixelRatio) || canvas.height !== Math.floor(height * pixelRatio)) {
        renderer.setPixelRatio(pixelRatio);
        renderer.setSize(width, height, false);
      }
      const poseKey = [width, height, pixelRatio, view.x, view.y, view.zoom, view.angle, view.pitch, view.overhead];
      if (lastCamera && poseKey.every((value, i) => value === lastCamera[i])) {
        renderer.render(overlays, camera);
        return;
      }
      lastCamera = poseKey;
      widget.resize();

      const target = localPoint(view.x, view.y, Math.min(300, 1800 / view.zoom));
      const distance = referenceDistance / view.zoom;
      const pitch = view.overhead ? Math.PI / 2 - .00001 : view.pitch;
      const angle = view.overhead ? 0 : view.angle;
      camera = view.overhead ? orthographic : perspective;
      const offset = new THREE.Vector3(Math.sin(angle) * Math.cos(pitch), Math.sin(pitch), Math.cos(angle) * Math.cos(pitch));
      camera.position.copy(target).addScaledVector(offset, referenceDistance);
      camera.lookAt(target);
      camera.updateMatrixWorld();

      const globeCamera = scene.camera;
      const frustum = globeCamera.frustum;
      const near = Math.min(10, distance / 10);
      const vertical = 620 * geo.metrePerUnit / view.zoom;
      if (view.overhead) {
        if (!(frustum instanceof C.OrthographicFrustum)) globeCamera.frustum = new C.OrthographicFrustum();
        Object.assign(globeCamera.frustum, { width: vertical * aspect, aspectRatio: aspect, near, far: 3000000 });
      } else {
        if (!(frustum instanceof C.PerspectiveFrustum)) globeCamera.frustum = new C.PerspectiveFrustum();
        const angleOfView = C.Math.toRadians(42);
        const fov = aspect > 1 ? 2 * Math.atan(Math.tan(angleOfView / 2) * aspect) : angleOfView;
        Object.assign(globeCamera.frustum, { fov, aspectRatio: aspect, near, far: 3000000 });
      }

      const pose = camera.matrixWorld.elements;
      C.Cartesian3.fromElements(pose[12], -pose[14], pose[13], position);
      C.Cartesian3.fromElements(pose[4], -pose[6], pose[5], up);
      C.Cartesian3.fromElements(-pose[8], pose[10], -pose[9], direction);
      C.Matrix4.multiplyByPoint(frame, position, position);
      C.Matrix4.multiplyByPointAsVector(frame, up, up);
      C.Matrix4.multiplyByPointAsVector(frame, direction, direction);
      globeCamera.setView({ destination: position, orientation: { direction, up } });
      if (distance < referenceDistance) globeCamera.zoomIn(referenceDistance - distance);
      else if (distance > referenceDistance) globeCamera.zoomOut(distance - referenceDistance);
      if (view.overhead) globeCamera.frustum.width = vertical * aspect;
      C.Matrix4.multiplyByPoint(inverse, globeCamera.positionWC, position);
      camera.position.set(position.x, position.z, -position.y);
      camera.updateMatrixWorld();
      camera.projectionMatrix.fromArray(globeCamera.frustum.projectionMatrix);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      scene.requestRender();
      renderer.render(overlays, camera);
    }

    // 将世界平面与离地高度投影到 Canvas 的 CSS 像素，供地图标记和航迹使用。
    function projectPoint(x, y, offset = 0) {
      const point = localPoint(x, y, offset * geo.metrePerUnit);
      if (point.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) return null;
      point.project(camera);
      return [canvas.clientWidth * (point.x + 1) / 2, canvas.clientHeight * (1 - point.y) / 2];
    }

    // 由屏幕点击生成相机视线，与 Cesium 已绘制的地形求交并返回平面坐标。
    function pickGround(x, y) {
      const ray = scene.camera.getPickRay(new C.Cartesian2(x, y));
      const surface = ray && scene.globe.pick(ray, scene);
      if (!surface) return null;
      const { longitude, latitude } = C.Cartographic.fromCartesian(surface);
      return geo.toPlane(C.Math.toDegrees(longitude), C.Math.toDegrees(latitude));
    }

    // 首次绘制创建 CanvasTexture，随后直接更新原画布纹理。
    function setTexture(mesh, source) {
      if (!mesh.material.map) {
        const texture = new THREE.CanvasTexture(source);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        mesh.material.map = texture;
        mesh.material.needsUpdate = true;
      }
      mesh.material.map.needsUpdate = true;
      mesh.visible = true;
    }

    // 示例场景和自定义火场分别贴图。只有自定义网格原点变化才重建其地表网格。
    function setOverlay(source, custom, offset) {
      setTexture(incident, source);
      simulation.visible = Boolean(offset);
      if (!offset) return;
      if (simulationOffset !== offset) {
        simulation.geometry.dispose();
        simulation.geometry = terrainSheet(30, offset);
        simulationOffset = offset;
      }
      setTexture(simulation, custom);
    }

    return { view, render, projectPoint, pickGround, setOverlay, setUnits, setWind, setCoverage, setCorridorRoads, maximumZoom,
      get verticalExaggeration() { return scene.verticalExaggeration; } };
  } catch (error) {
    renderer?.dispose();
    widget.destroy();
    throw error;
  }
}
