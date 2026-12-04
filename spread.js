// 地表火蔓延的数值模型。网格负责求最早到达时间，画布只在读取基线和绘制火线时参与。
const spreadModel = (() => {
  'use strict';

  const { world, heightAt, coverAt, riverX } = terrainSource;
  // 一个模型格边长为 8 个平面单位。真实底图采用地理坐标比例尺。
  const spacing = 8;
  const columns = world.width / spacing;
  const rows = world.height / spacing;
  const forecastMinutes = 360;
  const referenceRate = 1.4; // m/min on level ground with no wind and unit fuel coefficient
  const maxGrade = Math.tan(Math.PI / 3);
  const windCoefficient = .1783; // inverse m/s
  const slopeCoefficient = 3.533;
  // WorldCover 地类对应的初始相对传播速率。系数需要用实际火场率定。
  const landCoverFactors = {
    10: .85, 20: 1.05, 30: 1.2, 40: .9, 50: 0, 60: 0,
    70: 0, 80: 0, 90: .6, 95: .75, 100: .5,
  };
  const stride = 8;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const baselineWeather = { direction: 45, speed: 24, humidity: 35, temp: 24 };
  const eastWindShift = { minute: 90, direction: 90, speed: 26 };
  const scenarios = {
    baseline: baselineWeather,
    dry: { direction: 45, speed: 39, humidity: 22, temp: 30 },
    shift: { ...baselineWeather, changes: [eastWindShift] },
  };
  // 按从向东顺时针的顺序固定八邻域索引，天气方向系数和传播边表都使用该索引。
  const neighbors = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
    .map(([dx, dy]) => ({ dx, dy, distance: Math.hypot(dx, dy) }));

  // 最小堆按火到达网格的时间排序。更新同一网格时可以入堆多次，求解器出堆后再检查是否过期。
  class TravelQueue {
    entries = [];

    // 把新候选到达时间向上调整到堆中合适的位置。
    push(cell, time) {
      const entry = { cell, time };
      let index = this.entries.length;
      this.entries.push(entry);
      while (index > 0) {
        const parent = (index - 1) >> 1;
        if (this.entries[parent].time <= time) break;
        this.entries[index] = this.entries[parent];
        index = parent;
      }
      this.entries[index] = entry;
    }

    // 取出最早候选，用最后一个元素补根并向下恢复堆顺序。
    pop() {
      const head = this.entries[0];
      const tail = this.entries.pop();
      if (!this.entries.length) return head;
      let index = 0;
      while (index * 2 + 1 < this.entries.length) {
        let child = index * 2 + 1;
        if (child + 1 < this.entries.length && this.entries[child + 1].time < this.entries[child].time) child += 1;
        if (tail.time <= this.entries[child].time) break;
        this.entries[index] = this.entries[child];
        index = child;
      }
      this.entries[index] = tail;
      return head;
    }
  }

  function empiricalRate(fuel, grade) {
    return referenceRate * fuel * Math.exp(slopeCoefficient * Math.sign(grade) * Math.abs(grade) ** 1.2);
  }

  // 预先构建有向传播图。rateOfSpread 提供各格的无风蔓延速度，单位 m/min。
  function createLandscape({ width, height, metersPerCell, elevations, fuels, riverBanks, rateOfSpread = empiricalRate }) {
    const size = width * height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        !Number.isFinite(metersPerCell) || metersPerCell <= 0 ||
        elevations.length !== size || fuels.length !== size || (riverBanks && riverBanks.length !== size)) {
      throw new RangeError('Invalid spread grid dimensions or scale');
    }
    const targets = new Int32Array(size * stride).fill(-1);
    const edgeTimes = new Float64Array(size * stride);
    const passable = Uint8Array.from(fuels, (value, i) =>
      Number.isFinite(value) && value > 0 && Number.isFinite(elevations[i]));
    const reachableNeighbor = (cell, next) => passable[next] && !(riverBanks && riverBanks[cell] * riverBanks[next] < 0);

    for (let cell = 0; cell < size; cell += 1) {
      if (!passable[cell]) continue;
      const col = cell % width;
      const row = Math.floor(cell / width);
      for (let direction = 0; direction < stride; direction += 1) {
        const { dx, dy, distance } = neighbors[direction];
        const x = col + dx;
        const y = row + dy;
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const next = y * width + x;
        if (!reachableNeighbor(cell, next)) continue;
        // A diagonal edge may not slip through the corner of an impassable cell.
        if (dx && dy && (!reachableNeighbor(cell, row * width + x) || !reachableNeighbor(cell, y * width + col))) continue;

        const meters = distance * metersPerCell;
        const grade = clamp((elevations[next] - elevations[cell]) / meters, -maxGrade, maxGrade);
        // 按两端的速度各走半格，使较慢一侧主导跨格耗时。
        const departureRate = rateOfSpread(fuels[cell], grade);
        const arrivalRate = rateOfSpread(fuels[next], grade);
        if (!Number.isFinite(departureRate) || !Number.isFinite(arrivalRate) ||
            departureRate <= 0 || arrivalRate <= 0) continue;
        const offset = cell * stride + direction;
        targets[offset] = next;
        edgeTimes[offset] = meters / 2 * (1 / departureRate + 1 / arrivalRate);
      }
    }
    return { size, targets, edgeTimes };
  }

  // 统一天气单位和值域。方向用地图方位角表示，0° 向北，90° 向东。
  function normalizeWeather({ direction, speed, humidity, temp }) {
    if (![direction, speed, humidity, temp].every(Number.isFinite) ||
        speed < 0 || speed > 100 || humidity < 0 || humidity > 100) {
      throw new RangeError('Invalid forecast weather');
    }
    return { direction: ((direction % 360) + 360) % 360, speed, humidity, temp };
  }

  // 把起始天气和变更点整理成连续时间段。每段覆盖起点至下一次变更之前。
  function compileWeather(weather) {
    let current = normalizeWeather(weather);
    let previous = { ...current, minute: 0, until: Infinity };
    const phases = [previous];
    for (const change of weather.changes ?? []) {
      if (!Number.isFinite(change.minute) || change.minute <= previous.minute) {
        throw new RangeError('Weather changes must be ordered after the start time');
      }
      current = normalizeWeather({ ...current, ...change });
      previous.until = change.minute;
      previous = { ...current, minute: change.minute, until: Infinity };
      phases.push(previous);
    }
    return phases;
  }

  // 从起始天气向后查找，跳过在该分钟之前或当时已经结束的天气段。
  function phaseIndex(phases, minute) {
    let index = 0;
    while (index + 1 < phases.length && minute >= phases[index].until) index += 1;
    return index;
  }

  // 读取指定推演分钟的天气，用于地图显示和图表。
  function weatherAt(phases, minute) {
    return phases[phaseIndex(phases, minute)];
  }

  // 从给定分钟改写后续风速与方向。保留该分钟之前的天气变更。
  function changeWind(weather, minute, { speed, direction }) {
    const wind = { speed, direction };
    if (minute === 0) return { ...weather, ...wind, changes: [] };
    return { ...weather, changes: [
      ...(weather.changes ?? []).filter(change => change.minute < minute),
      { minute, ...wind },
    ] };
  }

  // 将风速换算成米/秒，再投影到传播边方向。湿度和温度为演练中的干燥系数。
  function windMultipliers(phase) {
    const azimuth = phase.direction * Math.PI / 180;
    const east = Math.sin(azimuth);
    const north = Math.cos(azimuth);
    const wind = phase.speed / 3.6;
    // RH and air temperature are demo proxies for drying, not measured fuel moisture.
    const drying = (35 - phase.humidity) * .018 + clamp(phase.temp - 24, -40, 40) * .018;
    return neighbors.map(({ dx, dy, distance }) => {
      const along = wind * (dx * east - dy * north) / distance;
      return Math.exp(windCoefficient * along + drying);
    });
  }

  // 跨越天气变更点时先扣除前一段已完成的传播量，再使用新天气推进余量。
  function finishEdge(start, work, direction, phases, factors, index) {
    for (let i = index; i < phases.length; i += 1) {
      const factor = factors[i][direction];
      const finish = start + work / factor;
      const until = phases[i].until;
      if (finish <= until) return finish;
      work -= (until - start) * factor;
      start = until;
    }
    return Infinity;
  }

  // 以火点或观测火场为种子，按最早到达顺序松弛相邻传播边。到达时间单位为推演分钟。
  function solveArrival(landscape, seeds, phases, rateScale = 1, cutoff = Infinity, edgeClosures) {
    if (!Number.isFinite(rateScale) || rateScale <= 0) throw new RangeError('Invalid spread rate multiplier');
    const { size, targets, edgeTimes } = landscape;
    const arrival = new Float64Array(size).fill(Infinity);
    const queue = new TravelQueue();
    for (const cell of seeds) {
      if (!Number.isInteger(cell) || cell < 0 || cell >= size) throw new RangeError('Invalid observed grid cell');
      arrival[cell] = 0;
    }
    // Interior observation cells are included in the arrival map, but only the perimeter can advance.
    for (const cell of new Set(seeds)) {
      for (let d = 0; d < stride; d += 1) {
        const next = targets[cell * stride + d];
        if (next >= 0 && arrival[next] !== 0) {
          queue.push(cell, 0);
          break;
        }
      }
    }
    const factors = phases.map(windMultipliers);
    while (queue.entries.length) {
      const { cell, time } = queue.pop();
      if (time !== arrival[cell]) continue;
      const phase = phaseIndex(phases, time);
      const offset = cell * stride;
      for (let direction = 0; direction < stride; direction += 1) {
        const next = targets[offset + direction];
        if (next < 0 || arrival[next] <= time) continue;
        // 禁行时间按每条边记录。阻隔生效前已经完成的传播保留在结果中。
        const work = edgeTimes[offset + direction] / rateScale;
        const candidate = finishEdge(time, work, direction, phases, factors, phase);
        if (candidate < arrival[next] && candidate <= cutoff &&
            (!edgeClosures || candidate < edgeClosures[offset + direction])) {
          arrival[next] = candidate;
          queue.push(next, candidate);
        }
      }
    }
    return arrival;
  }

  const sortedArrivals = new WeakMap();

  // 同一到达场的有限正到达时间只排序一次，供多次查询面积。时间为零的初始火场单独计算。
  function positiveTimes(field) {
    if (!sortedArrivals.has(field)) {
      sortedArrivals.set(field, field.filter(time => time > 0 && Number.isFinite(time)).sort());
    }
    return sortedArrivals.get(field);
  }

  // 以格心是否落在给定的全局平面区域内来栅格化观测边界或关注区。
  function cellsInside(path, context, [left, top] = [0, 0]) {
    const cells = [];
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) {
        if (context.isPointInPath(path, left + (x + .5) * spacing, top + (y + .5) * spacing, 'evenodd')) {
          cells.push(y * columns + x);
        }
      }
    }
    return cells;
  }

  // 按选定网格原点采样 DEM 和演练燃料。程序地形的河流规则仅在合成底图模式下启用。
  function sampleLandscape(metersPerCell, [left, top] = [0, 0], fuelSource = 'worldcover', rateOfSpread = empiricalRate) {
    const size = columns * rows;
    const elevations = new Float32Array(size);
    const fuels = new Float32Array(size);
    const geography = terrainSource.geography;
    const riverBanks = geography ? undefined : new Float32Array(size);
    const landCoverAt = fuelSource === 'worldcover' ? geography?.landCoverAt : undefined;
    let mappedCells = 0;
    for (let cell = 0; cell < size; cell += 1) {
      const x = left + (cell % columns + .5) * spacing;
      const y = top + (Math.floor(cell / columns) + .5) * spacing;
      const bank = x - riverX(y);
      const elevation = heightAt(x, y);
      elevations[cell] = elevation;
      if (riverBanks) riverBanks[cell] = bank;
      const mapped = landCoverFactors[landCoverAt?.(x, y)];
      if (mapped !== undefined) {
        fuels[cell] = mapped;
        mappedCells += 1;
      } else {
        const cover = coverAt(x, y);
        fuels[cell] = (riverBanks && Math.abs(bank) < 5) || (cover < .24 && elevation > 165) ? 0 : .32 + cover;
      }
    }
    return { ...createLandscape({ width: columns, height: rows, metersPerCell, fuels, elevations, riverBanks, rateOfSpread }),
      mappedCells };
  }

  // 将计算得到的到达时间与示例观测每小时新增面积对照，取有效样本比值的中位数。
  function calibrate(landscape, context, cellHectares) {
    const samples = [];
    // Fit the last three one-hour area increments rather than one potentially noisy interval.
    for (let i = 5; i < 8; i += 1) {
      const before = fireData.snapshots[i];
      const after = fireData.snapshots[i + 1];
      const target = Math.round((after.area - before.area) / cellHectares);
      if (target < 1) continue;
      const seeds = cellsInside(fireData.perimeter(i), context);
      const weather = compileWeather({ ...baselineWeather, speed: (before.wind + after.wind) / 2 });
      const times = positiveTimes(solveArrival(landscape, seeds, weather));
      if (target <= times.length) samples.push(times[target - 1] / 60);
    }
    samples.sort((a, b) => a - b);
    const middle = (samples.length - 1) / 2;
    const rateScale = samples.length ? (samples[Math.floor(middle)] + samples[Math.ceil(middle)]) / 2 : 1;
    return { rateScale, samples: samples.length };
  }

  // 用 16:00 火场确定初始种子、格面积和关注区。临时重置画布变换以免显示缩放改变栅格化范围。
  function initialize(context, fuelSource = 'worldcover', rateOfSpread = empiricalRate) {
    context.save();
    context.resetTransform();
    try {
      const seeds = cellsInside(fireData.perimeter(8), context);
      if (!seeds.length) throw new RangeError('The observed perimeter contains no spread grid cells');
      // The synthetic map scale is anchored to its reported 16:00 area.
      const metrePerUnit = terrainSource.geography?.metrePerUnit;
      const metersPerCell = metrePerUnit ? spacing * metrePerUnit : Math.sqrt(fireData.snapshots[8].area * 10000 / seeds.length);
      const cellHectares = metersPerCell ** 2 / 10000;
      const landscape = sampleLandscape(metersPerCell, undefined, fuelSource, rateOfSpread);
      // 比较两种燃料输入时使用同一演练速率标定。
      const calibrationLandscape = landscape.mappedCells || rateOfSpread !== empiricalRate ?
        sampleLandscape(metersPerCell, undefined, 'exercise') : landscape;
      const calibration = calibrate(calibrationLandscape, context, cellHectares);
      const regionCells = fireData.regions.map(region => cellsInside(fireData.polygon(region.points), context));
      return { landscape, seeds, cellHectares, calibration, regionCells, fuelSource, rateOfSpread };
    } finally {
      context.restore();
    }
  }

  // 复用当前传播图和标定，对新的观测边界重新选取起始种子。
  function withPerimeter(model, context, perimeter) {
    context.save();
    context.resetTransform();
    try {
      const seeds = cellsInside(perimeter, context);
      if (!seeds.length) throw new RangeError('The observed perimeter contains no spread grid cells');
      return { ...model, seeds };
    } finally {
      context.restore();
    }
  }

  // 把传播网格平移至自定义火点，使火点落在中心格心。然后按新的地理位置采样地形和燃料。
  function withIgnition(model, context, point) {
    const col = Math.floor(columns / 2);
    const row = Math.floor(rows / 2);
    const offset = [point[0] - (col + .5) * spacing, point[1] - (row + .5) * spacing];
    const landscape = sampleLandscape(Math.sqrt(model.cellHectares * 10000), offset, model.fuelSource, model.rateOfSpread);
    const seed = row * columns + col;
    if (landscape.targets.subarray(seed * stride, (seed + 1) * stride).every(next => next < 0)) return null;
    const regionCells = fireData.regions.map(region => cellsInside(fireData.polygon(region.points), context, offset));
    return { ...model, landscape, seeds: [seed], offset, regionCells };
  }

  // 确认过火范围随连续观测累积。首次实测起算时舍弃演练种子和速率标定。
  function withObservation(model, context, perimeters) {
    context.save();
    context.resetTransform();
    try {
      const observed = new Set(perimeters.flatMap(path => cellsInside(path, context, model.offset)));
      if (!observed.size) throw new RangeError('观测边界未覆盖传播格心，请检查坐标和火场大小。');
      const seeds = model.observed ? [...new Set([...model.seeds, ...observed])] : [...observed];
      return { ...model, seeds, observed: true, calibration: { rateScale: 1, samples: 0 } };
    } finally {
      context.restore();
    }
  }

  // 观测输入为可定位的过火多边形。每个多边形独立绘制，以保留内部未过火岛。
  function observationPaths(geojson, toPlane) {
    const features = geojson?.type === 'FeatureCollection' ? geojson.features : [geojson];
    if (!Array.isArray(features)) throw new TypeError('GeoJSON 的 features 必须是数组。');
    const polygons = features.flatMap(feature => {
      const geometry = feature?.type === 'Feature' ? feature.geometry : feature;
      if (geometry?.type === 'Polygon') return [geometry.coordinates];
      if (geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) return geometry.coordinates;
      return [];
    });
    if (!polygons.length) throw new TypeError('GeoJSON 中需要 Polygon 或 MultiPolygon 过火范围。');
    return polygons.map(polygon => {
      if (!Array.isArray(polygon) || !polygon.length) throw new TypeError('过火多边形缺少边界环。');
      const path = new Path2D();
      for (const ring of polygon) {
        if (!Array.isArray(ring) || ring.length < 4 ||
            ring[0]?.[0] !== ring.at(-1)?.[0] || ring[0]?.[1] !== ring.at(-1)?.[1]) {
          throw new TypeError('过火多边形必须包含闭合的边界环。');
        }
        ring.forEach((coordinate, index) => {
          if (!Array.isArray(coordinate)) throw new TypeError('观测坐标须为 WGS84 经度、纬度。');
          const [lon, lat] = coordinate;
          if (!Number.isFinite(lon) || Math.abs(lon) > 180 || !Number.isFinite(lat) || Math.abs(lat) > 90) {
            throw new TypeError('观测坐标须为 WGS84 经度、纬度。');
          }
          const [x, y] = toPlane(lon, lat);
          if (x < 0 || x > world.width || y < 0 || y > world.height) {
            throw new RangeError('过火范围超出当前临汾西部推演网格。');
          }
          if (index === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
        });
        path.closePath();
      }
      return path;
    });
  }

  // 对照同一时刻的预报和观测，只比较上次起算以来新增的过火格。
  function scoreObservation(field, seeds, minutes) {
    const observed = new Set(seeds);
    let predictedCount = 0;
    let observedCount = 0;
    let overlap = 0;
    for (let cell = 0; cell < field.length; cell += 1) {
      if (field[cell] === 0) continue;
      const predicted = field[cell] <= minutes;
      const confirmed = observed.has(cell);
      predictedCount += Number(predicted);
      observedCount += Number(confirmed);
      overlap += Number(predicted && confirmed);
    }
    const union = predictedCount + observedCount - overlap;
    return { iou: union ? overlap / union : null, predictedCount, observedCount };
  }

  // 把格心投影到给定线段并取距离，端点之外的投影收敛到最近端点。
  function distanceToSegment(x, y, [ax, ay], [bx, by]) {
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const t = length ? clamp(((x - ax) * dx + (y - ay) * dy) / length, 0, 1) : 0;
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  }

  // 将水域圆与隔离带折线转换为封闭时间。格子的最早标注时刻用于限制连接到该格的传播边。
  function withBarriers(model, barriers, start, width = columns, height = rows, cellSize = spacing) {
    if (!barriers.length) return model;
    const { landscape, offset: [left, top] = [0, 0] } = model;
    const blocked = new Float64Array(landscape.size).fill(Infinity);
    const half = cellSize / 2;
    for (const barrier of barriers) {
      const time = Math.max(0, barrier.minute - start);
      for (let cell = 0; cell < blocked.length; cell += 1) {
        if (blocked[cell] <= time) continue;
        const x = left + (cell % width + .5) * cellSize;
        const y = top + (Math.floor(cell / width) + .5) * cellSize;
        if (barrier.type === 'water') {
          const [cx, cy] = barrier.points[0];
          if (Math.hypot(Math.max(0, Math.abs(x - cx) - half),
            Math.max(0, Math.abs(y - cy) - half)) <= barrier.radius) blocked[cell] = time;
        } else if (barrier.points.some((point, index) => index &&
          distanceToSegment(x, y, barrier.points[index - 1], point) <= half * Math.SQRT2)) {
          blocked[cell] = time;
        }
      }
    }
    // 将格子封闭时间转到边上。斜向传播还需两个旁侧格子可通行。
    const edgeClosures = new Float64Array(landscape.targets.length).fill(Infinity);
    for (let cell = 0; cell < width * height; cell += 1) {
      neighbors.forEach(({ dx, dy }, direction) => {
        const edge = cell * stride + direction;
        const next = landscape.targets[edge];
        if (next < 0) return;
        let time = Math.min(blocked[cell], blocked[next]);
        if (dx && dy) time = Math.min(time, blocked[cell + dx], blocked[cell + dy * width]);
        edgeClosures[edge] = time;
      });
    }
    return { ...model, edgeClosures };
  }

  // 对主情景和四组扰动天气分别求解。按格取最早值可绘制情景外缘，并估计关注区首次触及时刻。
  function project(model, weather, cutoff = forecastMinutes) {
    const phases = compileWeather(weather);
    const variants = [[0, 0, 0], [-20, -6, 8], [20, -6, 8], [-20, 6, -8], [20, 6, -8]];
    const arrivals = variants.map(([turn, wind, humidity]) => {
      const profile = phases.map(phase => ({
        ...phase,
        direction: phase.direction + turn,
        speed: clamp(phase.speed + wind, 0, 100),
        humidity: clamp(phase.humidity + humidity, 0, 100),
      }));
      return solveArrival(model.landscape, model.seeds, profile, model.calibration.rateScale, cutoff, model.edgeClosures);
    });
    const earliest = arrivals[0].slice();
    for (const field of arrivals.slice(1)) {
      for (let cell = 0; cell < field.length; cell += 1) {
        if (field[cell] < earliest[cell]) earliest[cell] = field[cell];
      }
    }
    const zones = model.regionCells.map(cells => ({
      nominal: cells.reduce((time, cell) => Math.min(time, arrivals[0][cell]), Infinity),
      earliest: cells.reduce((time, cell) => Math.min(time, earliest[cell]), Infinity),
    }));
    return { arrivals, earliest, zones, phases };
  }

  // 在已排序到达时间中二分查找，再乘格面积得到新增过火公顷数。
  function areaAt(field, minutes, cellHectares) {
    const times = positiveTimes(field);
    let left = 0;
    let right = times.length;
    while (left < right) {
      const middle = (left + right) >> 1;
      if (times[middle] <= minutes) left = middle + 1;
      else right = middle;
    }
    return Math.round(left * cellHectares);
  }

  // 将推演分钟加到基准钟点，预计到达时刻向上取整到分钟。
  function localTime(minutes, origin = 16 * 60) {
    const minute = Math.ceil(origin + minutes);
    return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  }

  // 将到达场在指定分钟切出填充和边界路径，插值位置随连续分钟推进。
  function traceArrival(field, minutes, width, height, cell, priorFronts = []) {
    const interior = new Path2D();
    const border = new Path2D();
    const at = (x, y) => x >= 0 && x < width && y >= 0 && y < height ? field[y * width + x] : Infinity;
    const fractionAt = (start, end, time) => Number.isFinite(end) ?
      clamp((time - start) / (end - start), 0, 1) : .5 * clamp(time - start, 0, 1);

    // 插值过火格心与未过火格心之间的交点。通过旧到达场的快照衔接手动风况调整前后的推进量。
    function between(a, b) {
      const [from, to] = a[2] <= minutes ? [a, b] : [b, a];
      let progress = 0;
      let start = from[2];
      const col = to[0] / cell - .5;
      const row = to[1] / cell - .5;
      if (priorFronts.length && col >= 0 && col < width && row >= 0 && row < height) {
        const index = row * width + col;
        for (const front of priorFronts) {
          if (front.minute <= start || front.minute > minutes) continue;
          const end = front.field[index];
          progress = Number.isFinite(end) ? progress + (1 - progress) * fractionAt(start, end, front.minute) :
            Math.max(progress, fractionAt(from[2], end, front.minute));
          start = front.minute;
        }
      }
      const fraction = Number.isFinite(to[2]) ? progress + (1 - progress) * fractionAt(start, to[2], minutes) :
        Math.max(progress, fractionAt(from[2], to[2], minutes));
      return [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
    }

    // 三角单元内分别记录填充多边形与横过单元的火线片段。
    function triangle(a, b, c) {
      const vertices = [a, b, c];
      const contour = [];
      let started = false;
      const point = ([x, y]) => {
        if (started) interior.lineTo(x, y);
        else {
          interior.moveTo(x, y);
          started = true;
        }
      };
      for (let i = 0; i < 3; i += 1) {
        const from = vertices[i];
        const to = vertices[(i + 1) % 3];
        if (from[2] <= minutes) point(from);
        if ((from[2] <= minutes) !== (to[2] <= minutes)) {
          const crossing = between(from, to);
          point(crossing);
          contour.push(crossing);
        }
      }
      if (started) interior.closePath();
      if (contour.length === 2) {
        border.moveTo(...contour[0]);
        border.lineTo(...contour[1]);
      }
    }

    for (let y = -1; y < height; y += 1) {
      const top = (y + .5) * cell;
      let run;
      for (let x = -1; x <= width; x += 1) {
        const a = at(x, y);
        const b = at(x + 1, y);
        const c = at(x + 1, y + 1);
        const d = at(x, y + 1);
        const mask = (a <= minutes ? 1 : 0) | (b <= minutes ? 2 : 0) | (c <= minutes ? 4 : 0) | (d <= minutes ? 8 : 0);
        const left = (x + .5) * cell;
        if (mask === 15) {
          run ??= left;
          continue;
        }
        if (run !== undefined) {
          interior.rect(run, top, left - run, cell);
          run = undefined;
        }
        if (mask === 0) continue;

        const aa = [left, top, a];
        const bb = [left + cell, top, b];
        const cc = [left + cell, top + cell, c];
        const dd = [left, top + cell, d];
        // In a diagonal-only contact, use the unburned diagonal to keep the islands separate.
        if (mask === 5) {
          triangle(aa, bb, dd);
          triangle(bb, cc, dd);
        } else {
          triangle(aa, bb, cc);
          triangle(aa, cc, dd);
        }
      }
    }
    return { interior, border };
  }

  const traceExtent = (field, minutes, priorFronts) => traceArrival(field, minutes, columns, rows, spacing, priorFronts);

  return { initialize, withPerimeter, withIgnition, withBarriers, project, baselineWeather, scenarios, eastWindShift, areaAt, localTime, traceExtent, changeWind,
    createLandscape, solveArrival, compileWeather, weatherAt, traceArrival, withObservation, observationPaths, scoreObservation };
})();
