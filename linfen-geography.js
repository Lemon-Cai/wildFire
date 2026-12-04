// 临汾地理资料的读取与坐标转换入口。渲染和数值模型共享平面坐标，模型读取原始高程。
const linfenGeography = (() => {
  'use strict';

  // 经纬度参考点位于演练地图中央。平面 X 向东，Y 向南，经度比例以参考点纬度为准。
  const origin = { lon: 110.91, lat: 35.925 };
  const provinceBounds = [109.75, 34.30, 115, 41];
  const municipalBounds = [110.31, 35.32, 112.65, 37];
  const verticalScale = 2;
  const rasterSize = 513;
  const metresPerDegree = 111320;
  const metresPerLongitude = metresPerDegree * Math.cos(origin.lat * Math.PI / 180);
  const halfAssetSize = 12000;
  const localBounds = [origin.lon - halfAssetSize / metresPerLongitude, origin.lat - halfAssetSize / metresPerDegree,
    origin.lon + halfAssetSize / metresPerLongitude, origin.lat + halfAssetSize / metresPerDegree];
  const city = [111.517973, 36.08415];
  const cityBounds = [111.30, 35.94, 111.72, 36.23];
  const { world } = terrainSource;
  // Align the geographic footprint with the exercise's 1,284 ha / 1,244-cell baseline.
  const metrePerUnit = Math.sqrt(1284 * 10000 / 1244) / 8;
  const mapFiles = new URL('assets/maps/', document.baseURI);
  const needsLandCover = document.currentScript?.hasAttribute('data-land-cover');

  // 把经纬度映射到高程栅格，双线性插值相邻四个样本。
  function rasterHeight(heights, bounds, lon, lat) {
    const [west, south, east, north] = bounds;
    const edge = rasterSize - 1;
    const u = Math.max(0, Math.min(edge, (lon - west) / (east - west) * edge));
    const v = Math.max(0, Math.min(edge, (north - lat) / (north - south) * edge));
    const col = Math.min(edge - 1, Math.floor(u));
    const row = Math.min(edge - 1, Math.floor(v));
    const a = u - col;
    const b = v - row;
    const i = row * rasterSize + col;
    return (heights[i] * (1 - a) + heights[i + 1] * a) * (1 - b) +
      (heights[i + rasterSize] * (1 - a) + heights[i + rasterSize + 1] * a) * b;
  }

  // 由演练平面坐标还原经纬度，返回经度在前、纬度在后。
  function toDegrees(x, y) {
    return [origin.lon + (x - world.width / 2) * metrePerUnit / metresPerLongitude,
      origin.lat - (y - world.height / 2) * metrePerUnit / metresPerDegree];
  }

  // 将经纬度映射到同一个演练平面坐标系。
  function toPlane(lon, lat) {
    return [world.width / 2 + (lon - origin.lon) * metresPerLongitude / metrePerUnit,
      world.height / 2 - (lat - origin.lat) * metresPerDegree / metrePerUnit];
  }

  // 地图文件由本地页面所在目录提供，读取失败时携带文件名便于定位。
  async function fetchAsset(file, method) {
    const response = await fetch(new URL(file, mapFiles));
    if (!response.ok) throw new Error('临汾地图资源加载失败：' + file);
    return response[method]();
  }

  // 高程文件的每个像元以小端有符号 16 位整数存储，单位为米。
  function decodeRaster(buffer) {
    const data = new DataView(buffer);
    if (data.byteLength !== rasterSize * rasterSize * 2) throw new RangeError('高程栅格尺寸不符');
    return Int16Array.from({ length: rasterSize ** 2 }, (_, i) => data.getInt16(i * 2, true));
  }

  // 等图像完成解码后再把它交给调用页面绘制。
  async function loadImage(src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  }

  // WorldCover 分类是离散值。取最近的像元，防止插值产生不存在的类别。
  async function loadLandCover() {
    const [{ bounds: [west, south, east, north] }, image] = await Promise.all([
      fetchAsset('linfen-landcover.json', 'json'),
      loadImage(new URL('linfen-landcover.png', mapFiles)),
    ]);
    const raster = document.createElement('canvas');
    const width = raster.width = image.naturalWidth;
    const height = raster.height = image.naturalHeight;
    const context = raster.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    const classes = new Uint8Array(width * height);
    for (let cell = 0; cell < classes.length; cell += 1) classes[cell] = pixels[4 * cell];
    return (x, y) => {
      const [lon, lat] = toDegrees(x, y);
      if (lon < west || lon >= east || lat <= south || lat > north) return undefined;
      const col = Math.floor((lon - west) / (east - west) * width);
      const row = Math.floor((north - lat) / (north - south) * height);
      return classes[row * width + col];
    };
  }

  // 优先读取临汾全域的概览瓦片，失败时回落到省域影像，并返回平面覆盖矩形。
  async function loadRegionalMap() {
    const overview = await loadImage(new URL('linfen-tiles/0/0/0.jpg', mapFiles)).catch(() => null);
    const [west, south, east, north] = overview ? municipalBounds : provinceBounds;
    const [x, y] = toPlane(west, north);
    const [right, bottom] = toPlane(east, south);
    try {
      const image = overview ?? await loadImage(new URL('province.jpg', mapFiles));
      return { image, x, y, width: right - x, height: bottom - y };
    } catch {
      return null;
    }
  }

  // 读取机场总览使用的区域道路。缺失时仍能绘制局部路网和机场。
  function loadCorridorRoads() {
    return fetchAsset('linfen-corridor-roads.json', 'json').catch(() => []);
  }

  // 把已有拓扑节点绘成主路与次路两套 Canvas 路径。
  function buildRoads(roads, points) {
    const paths = { main: new Path2D(), local: new Path2D() };
    if (!roads) return paths;
    for (const way of roads.ways) {
      const path = ['motorway', 'trunk', 'primary'].includes(way.kind) ? paths.main : paths.local;
      way.nodes.forEach((index, i) => {
        const [x, y] = points[index];
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      });
    }
    return paths;
  }

  // HTTP 模式读取完整地图文件。直接打开 HTML 时用打包的局部 DEM、影像和道路。
  async function prepare() {
    const fileMode = location.protocol === 'file:';
    let local, province, image, roads, boundary, landCoverAt;
    if (fileMode) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL('linfen-file.js', mapFiles);
        script.onload = resolve;
        script.onerror = reject;
        document.head.append(script);
      });
      const packed = globalThis.linfenFileAsset;
      local = decodeRaster(Uint8Array.from(atob(packed.dem), char => char.charCodeAt(0)).buffer);
      image = await loadImage('data:image/jpeg;base64,' + packed.image);
      roads = packed.roads;
    } else {
      [local, province, image, roads, boundary, landCoverAt] = await Promise.all([
        fetchAsset('linfen.i16', 'arrayBuffer').then(decodeRaster),
        fetchAsset('province.i16', 'arrayBuffer').then(decodeRaster),
        loadImage(new URL('linfen.jpg', mapFiles)),
        fetchAsset('linfen-roads.json', 'json'),
        fetchAsset('linfen-boundary.json', 'json'),
        needsLandCover ? loadLandCover().catch(error => {
          console.warn('临汾土地覆盖加载失败，使用演练燃料', error);
        }) : undefined,
      ]);
    }
    const map = document.createElement('canvas');
    map.width = world.width;
    map.height = world.height;
    const context = map.getContext('2d');
    const [west, south, east, north] = localBounds;
    const [left, top] = toDegrees(0, 0);
    const [right, bottom] = toDegrees(world.width, world.height);
    context.drawImage(image, (left - west) / (east - west) * image.naturalWidth,
      (north - top) / (north - south) * image.naturalHeight, (right - left) / (east - west) * image.naturalWidth,
      (top - bottom) / (north - south) * image.naturalHeight, 0, 0, world.width, world.height);

    // 在局部 DEM 边缘逐渐混合省级 DEM，降低地形接缝。夸张倍率留给渲染端。
    function height(lon, lat) {
      const margin = Math.min(lon - west, east - lon, lat - south, north - lat);
      const regionalMargin = Math.min(lon - provinceBounds[0], provinceBounds[2] - lon,
        lat - provinceBounds[1], provinceBounds[3] - lat);
      const regional = province ? rasterHeight(province, provinceBounds, lon, lat) *
        Math.min(1, Math.max(0, regionalMargin / .18)) : 0;
      if (margin < 0) return regional;
      const detail = rasterHeight(local, localBounds, lon, lat);
      if (!province) return detail;
      return regional + (detail - regional) * Math.min(1, margin / .009);
    }

    const roadNetwork = roads && { ...roads, points: roads.points.map(coordinates => toPlane(...coordinates)) };
    const data = { origin, city, cityBounds, provinceBounds, municipalBounds, localBounds, mapFiles, verticalScale, metrePerUnit,
      toPlane, toDegrees, height, landCoverAt, boundary, map, loadRegionalMap, loadCorridorRoads,
      roads: buildRoads(roads, roadNetwork?.points), roadNetwork,
      heightAt: (x, y) => height(...toDegrees(x, y)),
    };
    terrainSource.useGeography(data);
    return data;
  }

  const ready = prepare().catch(error => {
    console.error('临汾地图初始化失败', error);
    return null;
  });

  return { ready };
})();
