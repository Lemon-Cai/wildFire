// 提供演练地形和地表采样。有临汾地理资料时读取真实高程，也保留合成地图供回退。
const terrainSource = (() => {
  'use strict';

  const world = { width: 1200, height: 680 };
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  let geography;

  // 用格点哈希和三次平滑曲线产生连续噪声，邻近位置的地形与覆盖变化保持连贯。
  function noise(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy);
    const b = hash(ix + 1, iy);
    const c = hash(ix, iy + 1);
    const d = hash(ix + 1, iy + 1);
    return a + (b - a) * u + (c - a + (d - c - b + a) * u) * v;
  }

  // 把整数网格坐标映射成可复现的伪随机数。
  function hash(x, y) {
    let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  }

  // 真实地图直接采样 DEM，备用场景由丘陵、山脊、细小起伏和河谷叠加生成。
  function heightAt(x, y) {
    if (geography) return geography.heightAt(x, y);
    const offsetX = (noise(x * .002 + 19, y * .002 - 33) - .5) * 165;
    const offsetY = (noise(x * .002 - 25, y * .002 + 42) - .5) * 155;
    const broad = noise(x * .00255 + 13, y * .0031 + 17);
    const fold = 1 - Math.abs(2 * noise((x + offsetX) * .0047 - 7, (y + offsetY) * .007 + 16) - 1);
    const branch = 1 - Math.abs(2 * noise((x + offsetX) * .0085 + 20, (y + offsetY) * .013 + 32) - 1);
    const gravel = noise(x * .032 - 51, y * .037 + 3) * 9 + noise(x * .105, y * .111) * 2.2;
    const water = Math.exp(-(((x - riverX(y)) / 64) ** 2)) * 45;
    const drainageY = 459 + Math.sin(x * .008 + 3) * 39 + (x - 420) * .105;
    const tributary = Math.exp(-Math.abs(y - drainageY) / 30) * 35 * clamp((x - riverX(y)) / 135, 0, 1);
    return 27 + broad * 150 + fold ** 1.85 * 104 + branch ** 2 * 33 + gravel - water - tributary;
  }

  // 用两种尺度的程序噪声估计演练燃料覆盖，供背景绘制和蔓延求解共用。
  function coverAt(x, y) {
    return noise(x * .007 + 24, y * .009 + 42) * .70 + noise(x * .029, y * .032 + 17) * .30;
  }

  // 将原始高程缩放为旧地形预览采用的渲染单位。
  function elevation(x, y) {
    return heightAt(x, y) / 250;
  }

  // 合成场景以横向位移描述随 Y 变化的河道中心线。
  function riverX(y) {
    return 235 + 65 * Math.sin(y * .0105 + .4) + 26 * Math.sin(y * .026 + .7) + y * .10;
  }

  // 有局部影像时直接复用，否则生成备用地形纹理。
  function makeTerrain() {
    if (geography) return geography.map;
    const surface = document.createElement('canvas');
    surface.width = world.width;
    surface.height = world.height;
    const ctx = surface.getContext('2d');
    const { width, height } = surface;
    const elevations = new Float32Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) elevations[y * width + x] = elevation(x, y);
    }
    const raster = ctx.createImageData(width, height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        const h = elevations[i];
        const dx = elevations[y * width + Math.min(x + 2, width - 1)] - h;
        const dy = elevations[Math.min(y + 2, height - 1) * width + x] - h;
        const detail = noise(x * .16, y * .16) * 12 + hash(x, y) * 10;
        const light = Math.max(-39, Math.min(48, dx * 1280 + dy * 920));
        const vegetation = noise(12 + x * .022, y * .022) - .5;
        const clearing = (1 - Math.min(1, Math.abs(x - riverX(y)) / 100)) * 9;
        const gray = 34 + h * 27 + light + detail + clearing;
        raster.data[i * 4] = gray - 8 - vegetation * 11;
        raster.data[i * 4 + 1] = gray + vegetation * 6;
        raster.data[i * 4 + 2] = gray - 4 - clearing / 2;
        raster.data[i * 4 + 3] = 255;
      }
    }
    ctx.putImageData(raster, 0, 0);
    drawContours(ctx, elevations);
    drawWater(ctx);
    return surface;
  }

  // 沿采样网格绘制等高线，为合成地形补充高程变化的视觉参考。
  function drawContours(ctx, heights) {
    const step = 5;
    for (let level = .42; level < .85; level += .036) {
      ctx.beginPath();
      for (let y = 0; y < world.height - step; y += step) {
        for (let x = 0; x < world.width - step; x += step) {
          const topLeft = heights[y * world.width + x];
          const topRight = heights[y * world.width + x + step];
          const bottomLeft = heights[(y + step) * world.width + x];
          const bottomRight = heights[(y + step) * world.width + x + step];
          if (Math.min(topLeft, topRight, bottomLeft, bottomRight) > level ||
              Math.max(topLeft, topRight, bottomLeft, bottomRight) < level) continue;
          const points = [];
          if ((topLeft > level) !== (topRight > level)) points.push([x + step * (level - topLeft) / (topRight - topLeft), y]);
          if ((topRight > level) !== (bottomRight > level)) points.push([x + step, y + step * (level - topRight) / (bottomRight - topRight)]);
          if ((bottomLeft > level) !== (bottomRight > level)) points.push([x + step * (level - bottomLeft) / (bottomRight - bottomLeft), y + step]);
          if ((topLeft > level) !== (bottomLeft > level)) points.push([x, y + step * (level - topLeft) / (bottomLeft - topLeft)]);
          for (let i = 1; i < points.length; i += 2) {
            ctx.moveTo(...points[i - 1]);
            ctx.lineTo(...points[i]);
          }
        }
      }
      ctx.lineWidth = .72;
      ctx.strokeStyle = '#d6dbbd25';
      ctx.stroke();
    }
  }

  // 沿参数河道绘制水面与岸线，提供合成底图的空间参照。
  function drawWater(ctx) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let y = 0; y <= world.height; y += 3) {
      const x = riverX(y) + Math.sin(y * .075) * 6 + Math.sin(y * .17) * 3;
      if (y === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#111e22';
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = '#64868c90';
    ctx.lineWidth = 1.7;
    ctx.stroke();
    ctx.strokeStyle = '#71949771';
    ctx.lineWidth = 1.15;
    const tributaries = [
      [[0, 121], [52, 137], [79, 162], [109, 169], [139, 199], [167, 197], [197, 224], [241, 240], [riverX(269), 269]],
      [[637, 0], [615, 31], [609, 64], [568, 90], [543, 113], [503, 119], [471, 143], [454, 171], [418, 189], [374, 193], [327, 218], [riverX(221), 221]],
      [[0, 496], [55, 483], [86, 483], [131, 457], [175, 464], [198, 443], [riverX(446), 446]],
      [[1200, 366], [1164, 387], [1114, 390], [1076, 423], [1033, 423], [995, 446], [939, 460], [907, 483], [859, 488], [820, 503], [778, 508], [746, 528], [682, 536], [618, 571], [563, 574], [518, 612], [455, 620], [391, 648], [riverX(648), 648]],
    ];
    for (const points of tributaries) {
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      points.slice(1).forEach(point => ctx.lineTo(...point));
      ctx.stroke();
    }
    ctx.restore();
  }

  return { makeTerrain, world, elevation, heightAt, coverAt, noise, riverX,
    useGeography: value => { geography = value; }, get geography() { return geography; } };
})();
