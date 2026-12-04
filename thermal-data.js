// 生成示例架次的模拟温度栅格，并用连通区域和局地温差识别热点。
const thermalSource = (() => {
  'use strict';

  const width = 640;
  const height = 364;
  // 演练架次仅改变同一底图上各暖区的输入强度，便于比较重复出现的热点。
  const surveys = [
    { time: '14:20', intensity: [59, 0, 27] },
    { time: '15:05', intensity: [70, 37, 28] },
    { time: '15:48', intensity: [81, 47, 29] },
    { time: '16:12', intensity: [89, 49, 26] },
  ];
  const sectors = [
    { id: 'H-01', name: '北部林区背风坡', x: .57, y: .37, rx: 25, ry: 15, angle: -.62, access: '林冠遮挡，地面视线受限。' },
    { id: 'H-02', name: '石桥村林缘沟谷', x: .76, y: .39, rx: 18, ry: 11, angle: .48, access: '沟谷坡陡，地面难以到达。' },
    { id: 'H-03', name: '清水河裸岩坡', x: .27, y: .60, rx: 17, ry: 12, angle: -.46, access: '裸岩表面可能受日照升温。' },
  ];
  const thermalStops = [
    [15, [19, 15, 43]],
    [23, [49, 25, 77]],
    [31, [96, 44, 111]],
    [43, [149, 47, 122]],
    [57, [200, 55, 103]],
    [74, [239, 99, 67]],
    [93, [255, 166, 68]],
    [109, [255, 219, 117]],
    [120, [255, 248, 221]],
  ];
  const priorities = {
    high: { label: '高', order: 0 },
    medium: { label: '中', order: 1 },
    low: { label: '低', order: 2 },
  };
  // 用世界平面上的裁切范围统一热图和地图标记的比例。
  const crop = { x: 120, y: 48, width: 960, height: 546 };

  // 将地形裁切到传感器画面大小，以底图亮度和弱扰动建立热背景。
  function analyze(terrain) {
    const surface = document.createElement('canvas');
    surface.width = width;
    surface.height = height;
    const context = surface.getContext('2d');
    const raster = context.createImageData(width, height);
    context.drawImage(terrain, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    const terrainPixels = context.getImageData(0, 0, width, height);
    const baseline = new Float32Array(width * height);
    for (let i = 0; i < baseline.length; i += 1) {
      const x = i % width;
      const y = Math.floor(i / width);
      const light = terrainPixels.data[i * 4 + 1];
      const variation = 1.8 * Math.sin(y * .039 + x * .018) + 1.6 * Math.sin(x * .047 - y * .042);
      baseline[i] = Math.max(15, Math.min(35, 21 + (light - 53) * .17 + variation));
    }

    // Each simulated survey uses the same background with independently varying warm areas.
    function makeSurvey(index) {
      const temperatures = baseline.slice();
      sectors.forEach((sector, sourceIndex) => {
        const strength = surveys[index].intensity[sourceIndex];
        if (strength === 0) return;
        const cx = Math.round(sector.x * width);
        const cy = Math.round(sector.y * height);
        const sin = Math.sin(sector.angle);
        const cos = Math.cos(sector.angle);
        for (let y = cy - 65; y <= cy + 65; y += 1) {
          for (let x = cx - 65; x <= cx + 65; x += 1) {
            const dx = x - cx;
            const dy = y - cy;
            const u = (dx * cos + dy * sin) / sector.rx;
            const v = (dy * cos - dx * sin) / sector.ry;
            const shape = .83 * Math.exp(-1.7 * (u * u + v * v)) +
              .20 * Math.exp(-5 * ((u - .72) ** 2 + (v + .16) ** 2));
            const texture = 1 + .10 * Math.sin(dx * .37 + dy * .21) + .08 * Math.sin(dy * .56);
            temperatures[y * width + x] += strength * shape * texture;
          }
        }
      });
      return temperatures;
    }

    // 在热点周围的采样环估计局部背景温度，作为峰值温差的参考。
    function localTemperature(field, x, y, radius) {
      const samples = 24;
      let sum = 0;
      for (let i = 0; i < samples; i += 1) {
        const angle = i * Math.PI * 2 / samples;
        const ringX = Math.max(0, Math.min(width - 1, Math.round(x + Math.cos(angle) * radius)));
        const ringY = Math.max(0, Math.min(height - 1, Math.round(y + Math.sin(angle) * radius)));
        sum += field[ringY * width + ringX];
      }
      return sum / samples;
    }

    // 用四邻域洪泛查找达到阈值的连通区域。记录峰值、外接框、最近分区和局地温差。
    function locateAnomalies(field) {
      const visited = new Uint8Array(field.length);
      const queue = new Int32Array(field.length);
      const anomalies = [];
      for (let seed = 0; seed < field.length; seed += 1) {
        if (visited[seed] || field[seed] < 39) continue;
        visited[seed] = 1;
        queue[0] = seed;
        let length = 1;
        let peak = seed;
        let left = width;
        let top = height;
        let right = 0;
        let bottom = 0;
        for (let head = 0; head < length; head += 1) {
          const pixel = queue[head];
          const x = pixel % width;
          const y = Math.floor(pixel / width);
          if (field[pixel] > field[peak]) peak = pixel;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
          const neighbors = [x > 0 ? pixel - 1 : -1, x < width - 1 ? pixel + 1 : -1, pixel - width, pixel + width];
          for (const neighbor of neighbors) {
            if (neighbor < 0 || neighbor >= field.length || visited[neighbor] || field[neighbor] < 39) continue;
            visited[neighbor] = 1;
            queue[length] = neighbor;
            length += 1;
          }
        }
        if (length < 40) continue;
        const x = peak % width;
        const y = Math.floor(peak / width);
        const sector = sectors.reduce((near, candidate) => {
          const distance = region => (region.x * width - x) ** 2 + (region.y * height - y) ** 2;
          return distance(candidate) < distance(near) ? candidate : near;
        });
        const peakValue = field[peak];
        const contrast = peakValue - localTemperature(field, x, y, 38);
        anomalies.push({ sector, peak: peakValue, contrast, x, y, left, top, right, bottom });
      }
      return anomalies;
    }

    // 根据连续架次的复现次数与温差标记优先级，供巡检和情报共用。
    const surveyData = [];
    surveys.forEach((survey, index) => {
      const field = makeSurvey(index);
      const anomalies = locateAnomalies(field).map(anomaly => {
        const earlier = surveyData[index - 1]?.anomalies.find(item => item.sector === anomaly.sector);
        const repeats = 1 + (earlier?.repeats ?? 0);
        let priority = 'low';
        if (anomaly.contrast >= 50 && repeats >= 2) priority = 'high';
        else if (anomaly.contrast >= 28) priority = 'medium';
        return { ...anomaly, priority, repeats, previousPeak: earlier?.peak };
      });
      anomalies.sort((a, b) => priorities[a.priority].order - priorities[b.priority].order || b.contrast - a.contrast);
      surveyData.push({ ...survey, field, anomalies });
    });

    // 分段插值热色带并预先建立索引表，画面刷新时可按温度直接查色。
    const palette = Array.from({ length: 256 }, (_, index) => {
      const temp = 15 + index * 105 / 255;
      const upper = thermalStops.findIndex(([value]) => value >= temp);
      if (upper === 0) return thermalStops[0][1];
      const [start, cold] = thermalStops[upper - 1];
      const [end, warm] = thermalStops[upper];
      const factor = (temp - start) / (end - start);
      return cold.map((color, channel) => Math.round(color + (warm[channel] - color) * factor));
    });

    // 将当前温度场映射成伪彩或灰阶。接口复用同一 ImageData，调用方及时绘制。
    function thermalPixels(index, grayscale = false) {
      const scan = surveyData[index];
      for (let i = 0; i < scan.field.length; i += 1) {
        const tone = Math.round(Math.max(0, Math.min(255, (scan.field[i] - 15) * 255 / 105)));
        const color = palette[tone];
        const position = i * 4;
        raster.data[position] = grayscale ? tone : color[0];
        raster.data[position + 1] = grayscale ? tone : color[1];
        raster.data[position + 2] = grayscale ? tone : color[2];
        raster.data[position + 3] = 255;
      }
      return raster;
    }

    return { surveyData, terrainPixels, thermalPixels };
  }

  return { width, height, crop, priorities, analyze };
})();
