// 临汾演练工作台的页面控制器。五种视图共用同一地理底图、演练时钟和现场状态。
(async () => {
  'use strict';

  const [geography, spreadReady] = await Promise.all([linfenGeography.ready, spreadWasm.load()]);
  if (!spreadReady) return;
  const [regionalMap, corridorRoads] = geography ?
    await Promise.all([geography.loadRegionalMap(), geography.loadCorridorRoads()]) : [null, []];

  const el = id => document.getElementById(id);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const format = value => Math.round(value).toLocaleString('zh-CN');
  const { formatClock: clock, bindSlider } = minutePlayback;
  const toMinutes = time => time.split(':').reduce((hours, minutes) => Number(hours) * 60 + Number(minutes));
  const startTime = 480;
  const baseTime = 960;
  const endTime = 1320;
  const { world, makeTerrain, riverX, heightAt } = terrainSource;
  const { regions, perimeterAt, perimeterPointsAt, sampleAt, polygon, mainRoad, eastRoad, ridgeRoad, trail } = fireData;
  const { scenarios, initialize, withPerimeter, withIgnition, withBarriers, project, weatherAt, changeWind, areaAt, localTime, traceExtent } = spreadModel;
  const windScenarios = {
    ...scenarios,
    baseline: { ...scenarios.baseline, changes: [
      { minute: 90, direction: 65, speed: 27 },
      { minute: 180, direction: 80, speed: 21 },
      { minute: 270, direction: 55, speed: 17 },
    ] },
  };
  const observedBearings = [90, 90, 82, 78, 70, 58, 51, 45, 45];
  const { sectors, initialBoard, readBoard, storageKey, sectorName, gap, needs, operationStatus, unitOf } = responseData;
  const { width: sensorWidth, height: sensorHeight, crop } = thermalSource;

  // 视图名称与状态标签用于切换面板。切换视图不改变播放时刻。
  const modes = {
    fire: { label: '火势演变', title: '事件概况', status: '观测回放' },
    drone: { label: '无人机巡检', title: '无人机观测', status: '演练机队' },
    forecast: { label: '蔓延预测', title: '蔓延情景', status: '模拟推演' },
    response: { label: '响应资源', title: '响应资源', status: '当前记录' },
    intel: { label: '情报研判', title: '多源情报', status: '模拟信号' },
  };
  const keyPoints = [
    { minute: 480, name: 'FL–07 巡检发现并上报', point: operationsReplay.report.point },
    { minute: 600, name: '西坡火线扩张', point: [521, 383] },
    { minute: 660, name: '北部林区受影响', point: [566, 345] },
    { minute: 780, name: '蔓延转向东北', point: [640, 314] },
    { minute: 960, name: '火线接近青溪镇外围', point: [744, 264] },
  ];
  // 地图要素的显隐与透明度由同一组图层状态控制。
  const layerSettings = [
    ['fire', '观测火场', '#f07d51'], ['track', '火线演变路径', '#f5cb77'],
    ['regions', '演练关注区域', '#f4e5c5'], ['roads', '道路', '#cad1b3'],
    ['wind', '风场', '#a4e5eb'], ['units', '演练执勤力量', '#b6e9df'], ['coverage', '机场覆盖', '#83e0cb'],
  ];
  const layers = Object.fromEntries(layerSettings.map(([key]) => [key, true]));
  const opacity = Object.fromEntries(layerSettings.map(([key]) => [key, 1]));
  const keys = {
    fire: ['观测火场', '#f07d51'], forecast: ['模型范围', '#e9bd6d'],
    uncertain: ['天气情景外缘', '#a9e5e1'], drone: ['模拟航迹', '#b6e9df'],
    response: ['响应分区', '#b9e2dc'], hotspot: ['待核热点', '#f5b173'], track: ['演变路径', '#ffc76a'],
    road: ['消防出警公路', '#ffab7c'], coverage: ['8 / 12 km 机场覆盖', '#83e0cb'],
  };
  // Cesium 底图、Three.js 场景和 Canvas 轨迹分层绘制。地图标记是可操作的 DOM 元素。
  const scene = el('scene');
  const terrainCanvas = el('terrain-view');
  const flatCanvas = el('flat-view');
  const flat = flatCanvas.getContext('2d');
  const traces = el('scene-traces');
  const trace = traces.getContext('2d');
  const windButton = el('map-wind');
  const windControls = el('wind-controls');
  const windSpeed = el('scene-wind-speed');
  const windDirection = el('scene-wind-direction');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const overlay = document.createElement('canvas');
  overlay.width = world.width;
  overlay.height = world.height;
  const paint = overlay.getContext('2d');
  const camera = el('camera-window');
  const cameraCanvas = el('camera-raster');
  const cameraContext = cameraCanvas.getContext('2d');
  const cameraSource = document.createElement('canvas');
  const sourceContext = cameraSource.getContext('2d');
  const inspector = el('inspector-content');
  const markerHost = el('map-labels');
  const slider = el('station-time');
  const terrain = makeTerrain();
  const flightCamera = operationsCamera.create(terrain, regionalMap);
  const { times, latestTime, thermal, fuse } = intelSource.build(terrain);
  const { thermalPixels, surveyData, terrainPixels } = thermal;
  const unitScale = geography?.metrePerUnit ?? 12.7;
  // 响应模块根据火点计算覆盖机场及消防车路线。变更火点后用新的覆盖机场初始化机队。
  const { airports, report: exerciseReport, engineAt, covers } = operationsReplay;
  let report = exerciseReport;
  let operations = operationsReplay.prepare(geography?.roadNetwork, unitScale, report);
  let aircraft = flightReplay.prepare(unitScale, operations.origin, report);
  // 人工派遣和地表标注在同一演练时间轴上记录，拖回较早时刻时可恢复当时状态。
  const missions = [];
  const barriers = [];
  let customGrid;
  let editTool;
  let draft = [];
  let dispatchTarget;
  const customOverlay = document.createElement('canvas');
  customOverlay.width = overlay.width;
  customOverlay.height = overlay.height;
  const customPaint = customOverlay.getContext('2d');
  const { sample: flightAt, trail: flightTrail, planned: plannedFlight } = flightReplay;
  cameraSource.width = sensorWidth;
  cameraSource.height = sensorHeight;
  const windDirections = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const linework = document.createElement('canvas');
  linework.width = overlay.width;
  linework.height = overlay.height;
  const lineContext = linework.getContext('2d');
  let lastLinework;
  const scar = document.createElement('canvas');
  scar.width = overlay.width;
  scar.height = overlay.height;
  const scarContext = scar.getContext('2d');
  for (let i = 0; i < 85; i += 1) {
    const x = 390 + ((i * 73) % 429);
    const y = 208 + ((i * 133) % 289);
    const spread = 8 + i % 7 * 3;
    const shade = scarContext.createRadialGradient(x, y, 0, x, y, spread);
    shade.addColorStop(0, i % 4 ? '#311e1680' : '#df692fb1');
    shade.addColorStop(1, '#40281b00');
    scarContext.fillStyle = shade;
    scarContext.fillRect(x - spread, y - spread, spread * 2, spread * 2);
  }
  const regionPaths = regions.map(region => polygon(region.points));
  const responsePaths = sectors.map(sector => polygon(sector.points));
  const profile = keyPoints.flatMap(({ point: [x, y] }, index) => {
    if (index === keyPoints.length - 1) return [heightAt(x, y)];
    const [nextX, nextY] = keyPoints[index + 1].point;
    return Array.from({ length: 8 }, (_, step) => heightAt(x + (nextX - x) * step / 8, y + (nextY - y) * step / 8));
  });
  const params = new URLSearchParams(location.search);
  const routeMode = params.get('mode');
  let mode = Object.hasOwn(modes, routeMode) ? routeMode : 'fire';
  let minute = mode === 'forecast' ? baseTime + 120 : startTime;
  let scenario = 'baseline';
  // 观测与推演的分界点。自定义火点从开场开始推演，原案例可在手动调整时提前进入推演。
  let modelStart = baseTime;
  let editedGrid;
  let editedWeather;
  let editedForecast;
  let windHistory = [];
  let editingWind;
  let aircraftImage = 'thermal';
  let showCamera = false;
  let cameraExpanded = false;
  let showArchive = false;
  let sensorFrame;
  let monitorSlots = [];
  let monitorLayout = 9;
  let selectedAircraft = aircraft[0].id;
  let followingAircraft = false;
  let flightStates = new Map();
  let groundStates = new Map();
  let selectedAirport = operations.origin.id;
  let selectedEngine;
  let currentCameraSource;
  let siteSelection = null;
  let renderedMinute;
  let animation = 0;
  let paintFrame = 0;
  let marks = [];
  let responseBoard = initialBoard();
  let current;
  let drag;
  // 优先使用 Cesium 与 Three.js。无法初始化时保留二维画布预览及编辑交互。
  let renderer;
  let grid;
  try {
    if (geography && location.protocol !== 'file:') {
      const { createLinfenRenderer } = await import('./linfen-renderer.js?v=manual-scenario');
      renderer = await createLinfenRenderer(el('cesium-base'), terrainCanvas, geography, world);
    }
  } catch (error) {
    renderer = null;
    console.warn('3D terrain unavailable:', error.message);
  }
  const view = renderer?.view ?? { x: 599, y: 297, zoom: 1, angle: 0, pitch: .49, overhead: true };
  const corridorPaths = renderer ? [] : [0, 1].map(rank => {
    const path = new Path2D();
    for (const [kind, coordinates] of corridorRoads) {
      if (kind !== rank) continue;
      coordinates.forEach(([lon, lat], index) => {
        const point = geography.toPlane(lon, lat);
        if (index) path.lineTo(...point);
        else path.moveTo(...point);
      });
    }
    return path;
  });
  const defaultView = { ...view };
  const minimumZoom = renderer ? .015 : .05;
  const maximumZoom = renderer?.maximumZoom ?? 6;
  const panMargin = renderer ? 2000 : 250;
  const [mapWest, mapNorth] = renderer ? geography.toPlane(geography.municipalBounds[0], geography.municipalBounds[3]) : [0, 0];
  const [mapEast, mapSouth] = renderer ? geography.toPlane(geography.municipalBounds[2], geography.municipalBounds[1]) :
    [world.width, world.height];
  const cityPoint = geography?.toPlane(...geography.city);
  const forecastCache = new Map();
  let flatFrame;

  // 用 textContent 填入标签文字，后续随面板重建绑定各自的事件。
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  // 创建侧栏中指向配套演练页面的入口。
  function link(text, href) {
    const element = node('a', text, 'inspect-link');
    element.href = href;
    return element;
  }

  // 普通预设按情景缓存。手动风场、火点或阻隔改变后按当前推演边界重新计算。
  function getForecast() {
    grid ??= initialize(paint);
    if (editedWeather || barriers.length || customGrid || editedGrid) {
      return editedForecast ??= project(withBarriers(editedGrid ?? customGrid ?? grid, barriers, modelStart),
        editedWeather ?? windScenarios[scenario], endTime - modelStart);
    }
    if (!forecastCache.has(scenario)) forecastCache.set(scenario, project(grid, windScenarios[scenario]));
    return forecastCache.get(scenario);
  }

  // 查找覆盖当前播放分钟的旧推演结果，确保回看的火线沿用当时风况。
  function contourForecast(lead) {
    return windHistory.find(item => lead <= item.minute)?.result ?? getForecast();
  }

  // 从指定时刻的观测火场提取新种子，保留相同的地形图和面积标定。
  function anchorModel(time) {
    grid ??= initialize(paint);
    modelStart = time;
    editedGrid = time < baseTime ? withPerimeter(grid, paint, perimeterAt(time - startTime)) : undefined;
  }

  // 添加或撤销阻隔会使当前结果失效。旧风场快照也使用更新后的带时标阻隔重新计算。
  function rebuildBarriers() {
    if (!customGrid && !editedWeather) {
      anchorModel(Math.min(baseTime, ...barriers.map(barrier => barrier.minute)));
    }
    editedForecast = undefined;
    if (windHistory.length) {
      const model = withBarriers(editedGrid ?? customGrid ?? grid, barriers, modelStart);
      windHistory.forEach(entry => {
        if (entry.result) entry.result = project(model, entry.weather, endTime - modelStart);
      });
    }
  }

  // 提示说明各地图选点工具需要的顺序和提交方式。
  const toolHints = {
    fire: '单击地表设定火点，从 08:00 开始新的演练。',
    break: '单击添加隔离带拐点，至少两点后选择「完成隔离带」。',
    water: '先单击水域中心，再单击边缘确定半径。',
    target: '单击覆盖机场服务范围内的地表，选定任务点。',
  };

  // 将操作结果交给状态区，也让正在地图上选点的人看到无效点位提示。
  function feedback(message) {
    const output = el('scenario-feedback');
    output.textContent = message;
    output.hidden = !message;
    if (editTool && message) el('scenario-map-hint').textContent = message;
  }

  // 启用选点时暂停播放，关闭跟随和机载窗口，并清空上一次选点草稿。
  function setEditTool(tool) {
    editTool = tool;
    draft = [];
    if (tool) {
      player.pause();
      followingAircraft = false;
      showCamera = cameraExpanded = false;
      updateCamera();
      if (matchMedia('(max-width: 760px)').matches) scene.scrollIntoView({ block: 'center' });
      interactionCanvas.focus({ preventScroll: true });
    }
    feedback('');
    if (tool) scene.dataset.editing = tool;
    else delete scene.dataset.editing;
    updateScenarioControls();
    drawScene(false);
  }

  // 由当前火情、目标、时间和机队状态控制按钮可用性及任务提示。
  function updateScenarioControls() {
    const hint = el('scenario-map-hint');
    hint.textContent = editTool === 'water' && draft.length ? '单击水域边缘，确定圆形水域。' : toolHints[editTool] ?? '';
    el('scenario-map-tools').hidden = !editTool;
    const base = operations.origin;
    document.querySelectorAll('[data-scenario-tool]').forEach(button => {
      button.setAttribute('aria-pressed', button.dataset.scenarioTool === editTool);
      button.disabled = button.dataset.scenarioTool === 'target' ? !base :
        button.dataset.scenarioTool !== 'fire' && minute >= endTime;
    });
    el('scenario-finish').hidden = editTool !== 'break';
    el('scenario-finish').disabled = draft.length < 2;
    el('scenario-undo').hidden = !barriers.length;
    el('scenario-undo').textContent = barriers.length ? '撤销最近标注 · ' + barriers.length : '撤销最近标注';
    el('scenario-reset').hidden = !customGrid && !barriers.length && !missions.length;
    const id = el('dispatch-aircraft').value;
    const state = flightStates.get(id);
    const next = missions.find(flight => flight.id === id && flight.start > minute);
    const distance = dispatchTarget && base ?
      Math.hypot(dispatchTarget[0] - base.point[0], dispatchTarget[1] - base.point[1]) * unitScale / 1000 : 0;
    el('dispatch-status').textContent = !base ? '当前火点未落入演练机场覆盖范围。' :
      base.name + ' · ' + (state?.status ?? (next ? clock(next.start) + ' 已安排' :
        dispatchTarget ? '任务点距机巢 ' + distance.toFixed(1) + ' km' : '待手动派遣'));
    el('dispatch-send').disabled = !dispatchTarget || !base || Boolean(state) || minute >= endTime;
  }

  // 从 08:00 建立选定的案例。重算覆盖机场和路线，并清理上一轮的临时任务与地表标注。
  function loadIncident(point, model) {
    player.pause();
    barriers.length = 0;
    missions.length = 0;
    dispatchTarget = undefined;
    siteSelection = selectedEngine = undefined;
    showCamera = cameraExpanded = showArchive = followingAircraft = false;
    customGrid = model;
    report = point ? { ...exerciseReport, point } : exerciseReport;
    operations = operationsReplay.prepare(geography?.roadNetwork, unitScale, report);
    aircraft = flightReplay.prepare(unitScale, operations.origin, report);
    selectedAirport = operations.origin?.id;
    selectedAircraft = aircraft[0].id;
    resetWind();
    mode = 'fire';
    minute = startTime;
    setEditTool(undefined);
    render();
    const position = point ?? [defaultView.x, defaultView.y];
    focus(position, point ? Math.max(1, Math.min(view.zoom, 3)) : defaultView.zoom);
  }

  // 阻隔记录以确认标注的演练时刻生效。必要时把观测基线提前，并把已有风况变更换算到新基准。
  function addBarrier(barrier) {
    if (minute >= endTime) return;
    barriers.push({ ...barrier, minute });
    if (!customGrid && editedWeather && minute < modelStart) {
      const delay = modelStart - minute;
      const previous = editedWeather;
      anchorModel(minute);
      editedWeather = { ...windScenarios[scenario], changes: [
        ...(windScenarios[scenario].changes ?? []).filter(change => change.minute < delay),
        { ...previous, minute: delay },
        ...(previous.changes ?? []).map(change => ({ ...change, minute: change.minute + delay })),
      ] };
      windHistory = [];
    }
    rebuildBarriers();
    setEditTool(undefined);
    render();
    feedback((barrier.type === 'water' ? '水域' : '隔离带') + '已加入，自 ' + clock(minute) + ' 起阻断模型中的地表蔓延。');
  }

  // 用当前地图坐标反解点击位置。起火点、飞行目标和地表阻隔分别校验各自的有效范围。
  function pickScenarioPoint(clientX, clientY) {
    const { left, top } = interactionCanvas.getBoundingClientRect();
    const x = clientX - left;
    const y = clientY - top;
    const point = renderer ? renderer.pickGround(x, y) : flatFrame &&
      [(x - flatFrame.dx) / flatFrame.k, (y - flatFrame.dy) / flatFrame.k];
    if (!point) return feedback('请在地表上选点。');
    if (editTool === 'fire') {
      if (point[0] < mapWest || point[0] > mapEast || point[1] < mapNorth || point[1] > mapSouth) {
        return feedback('请在临汾底图覆盖范围内选点。');
      }
      grid ??= initialize(paint);
      const model = withIgnition(grid, paint, point);
      if (!model) return feedback('模型将该处视为不可燃，请换一个火点。');
      loadIncident(point, model);
      return feedback('已设定火点，演练从 08:00 开始。');
    }
    if (editTool === 'target') {
      if (!covers(operations.origin, point, unitScale)) return feedback('任务点超出覆盖机场的服务范围。');
      dispatchTarget = point;
      setEditTool(undefined);
      return feedback('已选任务点。确认机号后，选择「派出所选无人机」。');
    }
    const [west, north] = customGrid?.offset ?? [0, 0];
    if (point[0] < west || point[0] > west + world.width || point[1] < north || point[1] > north + world.height) {
      return feedback('请在当前火点的蔓延模型范围内标注。');
    }
    if (editTool === 'water' && draft.length) {
      const radius = Math.hypot(point[0] - draft[0][0], point[1] - draft[0][1]);
      if (radius < 2) return feedback('请再远一点选择水域边缘。');
      return addBarrier({ type: 'water', points: draft, radius });
    }
    if (draft.length && Math.hypot(point[0] - draft.at(-1)[0], point[1] - draft.at(-1)[1]) < 1) return;
    draft.push(point);
    feedback('');
    updateScenarioControls();
    drawScene(false);
  }

  // 把当前所选大型机与地图目标组成任务。若时间与同一架飞机的既有任务重叠则保留原计划。
  function dispatchAircraft() {
    const flight = aircraft.find(item => item.id === el('dispatch-aircraft').value);
    const mission = dispatchTarget && flightReplay.dispatch(flight, operations.origin, dispatchTarget, minute, unitScale);
    if (!mission || minute >= endTime) return;
    if (missions.some(item => item.id === mission.id && item.start < mission.end && mission.start < item.end)) {
      return feedback('这架无人机在该时段已有任务，请选择另一架或调整时刻。');
    }
    player.pause();
    missions.push(mission);
    missions.sort((a, b) => a.start - b.start);
    selectedAircraft = flight.id;
    followingAircraft = showArchive = false;
    mode = 'drone';
    render();
    feedback(flight.id + ' 已从' + mission.base.name + '派出，预计 ' + clock(Math.ceil(mission.arrived)) + ' 到达任务点。');
  }

  // 从首次拖动滑杆的时刻开始应用新风况。同一次拖动继续复用该时刻及调整前的推演快照。
  function editWind() {
    if (minute >= endTime && !editingWind) return;
    if (!editingWind) {
      if (minute < modelStart) {
        resetWind();
        anchorModel(minute);
      }
      const lead = minute - modelStart;
      editingWind = { lead, weather: editedWeather ?? windScenarios[scenario] };
      const result = lead > 0 ? contourForecast(lead) : null;
      windHistory = windHistory.filter(item => item.minute < lead);
      windHistory.push({ minute: lead, result, weather: editingWind.weather });
    }
    const { lead, weather } = editingWind;
    editedWeather = changeWind(weather, lead, { speed: Number(windSpeed.value), direction: Number(windDirection.value) });
    editedForecast = undefined;
    render();
  }

  // 清除手动风况并以现有火点和地表标注重新确定推演基准。
  function resetWind() {
    editedGrid = editedWeather = editedForecast = editingWind = undefined;
    windHistory = [];
    if (customGrid) modelStart = startTime;
    else anchorModel(Math.min(baseTime, ...barriers.map(barrier => barrier.minute)));
  }

  // 根据当前模式和时间边界决定是否显示推演场。情报页使用示例归档的独立口径。
  function inPrediction() {
    return mode !== 'intel' && (Boolean(customGrid) || minute > modelStart ||
      minute === modelStart && (mode === 'forecast' || Boolean(editedWeather)));
  }

  // 以模型起始时刻的火场面积为基础，累加当前分钟新增过火面积。
  function areaThrough(time) {
    if (time < startTime) return 0;
    const initialArea = customGrid ? grid.cellHectares : sampleAt(Math.min(time, modelStart) - startTime).area;
    if (time <= modelStart) return initialArea;
    const result = contourForecast(time - modelStart);
    return initialArea + areaAt(result.arrivals[0], time - modelStart, grid.cellHectares);
  }

  // 进入推演以后，观测火场固定在推演基准时刻。
  function observedTime() {
    return Math.min(minute, modelStart);
  }

  // 按 45° 分段将方位角转换成八方位描述。
  function windName(direction) {
    return windDirections[Math.round(direction / 45) % windDirections.length];
  }

  // 观测段对相邻小时风向插值。推演段直接读取模型所用的风况。
  function sceneWind(elapsed, lead, fire) {
    if (minute >= modelStart) return weatherAt(getForecast().phases, lead);
    const hour = Math.floor(elapsed / 60);
    const direction = observedBearings[hour] + (observedBearings[hour + 1] - observedBearings[hour]) * (elapsed / 60 % 1);
    return { direction, speed: fire.wind };
  }

  // 从单一演练时刻取火场、分段风况、红外归档和当前情报，供各视图同步使用。
  function snapshot() {
    const elapsed = observedTime() - startTime;
    const lead = Math.max(0, minute - modelStart);
    const scan = customGrid ? -1 : surveyData.findLastIndex(item => toMinutes(item.time) <= minute);
    const intel = mode === 'intel' ? fuse(clock(minute)) : null;
    const fire = sampleAt(elapsed);
    const wind = sceneWind(elapsed, lead, fire);
    return { elapsed, lead, scan, fire, intel, wind };
  }

  // 在离屏画布绘制道路与关注区。地理底图和程序底图各自使用可用的道路资料。
  function lines(paint) {
    paint.lineJoin = 'round';
    paint.lineCap = 'round';
    if (layers.roads) {
      paint.save();
      paint.globalAlpha = opacity.roads;
      if (geography) {
        paint.strokeStyle = '#ebddbac0';
        paint.lineWidth = .95;
        paint.stroke(geography.roads.local);
        paint.strokeStyle = '#ffe3a3e5';
        paint.lineWidth = 1.8;
        paint.stroke(geography.roads.main);
      } else {
        paint.beginPath();
        for (let y = 0; y < world.height; y += 3) {
          const x = riverX(y);
          if (y === 0) paint.moveTo(x, y);
          else paint.lineTo(x, y);
        }
        paint.strokeStyle = '#a6c3c28c';
        paint.lineWidth = 4;
        paint.stroke();
        paint.strokeStyle = '#546f72c0';
        paint.lineWidth = 2.3;
        paint.stroke();
        for (const road of [mainRoad, eastRoad]) {
          paint.strokeStyle = '#614e397a';
          paint.lineWidth = 4;
          paint.stroke(road);
          paint.strokeStyle = '#efdcacb6';
          paint.lineWidth = 2.4;
          paint.stroke(road);
        }
        paint.setLineDash([4, 5]);
        paint.strokeStyle = '#e6d9a283';
        paint.lineWidth = 1.7;
        paint.stroke(ridgeRoad);
        paint.stroke(trail);
        paint.setLineDash([]);
      }
      paint.restore();
    }

    if (layers.regions) {
      paint.save();
      paint.globalAlpha = opacity.regions;
      paint.setLineDash([5, 6]);
      paint.lineWidth = 2;
      paint.strokeStyle = '#fff1cfce';
      regionPaths.forEach(path => paint.stroke(path));
      paint.setLineDash([]);
      paint.restore();
    }
  }

  // 根据观测面积与边界绘制火场，色带与局部光晕只影响视觉效果。
  function paintFire(elapsed) {
    const points = perimeterPointsAt(elapsed);
    const boundary = polygon(points);
    const fills = ['#8a4634af', '#9c442b99', '#a7473190'];
    const color = paint.createLinearGradient(400, 427, 799, 225);
    fills.forEach((fill, index) => color.addColorStop(index / 2, fill));
    paint.fillStyle = color;
    paint.fill(boundary);
    paint.strokeStyle = '#e2542164';
    paint.lineWidth = 8;
    paint.stroke(boundary);
    paint.strokeStyle = '#f88d4ce6';
    paint.lineWidth = 2.3;
    paint.stroke(boundary);

    // Vary the burn-scar tone across the surface while keeping the perimeter sharp.
    paint.save();
    paint.clip(boundary);
    paint.drawImage(scar, 0, 0);
    paint.restore();
    points.forEach(([x, y], i) => {
      if (i % 11 > 3 || i > 40 && i < 72) return;
      const radius = 3.2 + i % 3;
      const glow = paint.createRadialGradient(x, y, 0, x, y, radius * 2);
      glow.addColorStop(0, '#ffca66');
      glow.addColorStop(.34, '#ff8548c9');
      glow.addColorStop(1, '#ff692e00');
      paint.fillStyle = glow;
      paint.fillRect(x - radius * 2, y - radius * 2, radius * 4, radius * 4);
    });
  }

  // 绘制所选情景和天气扰动的外缘。旧风场的边界进度用于衔接手动调整前后的形状。
  function paintForecast(context, custom) {
    if (current.lead <= 0) return;
    const result = contourForecast(current.lead);
    const past = windHistory.filter(item => item.result && item.minute < current.lead);
    const uncertainty = traceExtent(result.earliest, current.lead, past.map(item => ({ minute: item.minute, field: item.result.earliest })));
    const nominal = traceExtent(result.arrivals[0], current.lead, past.map(item => ({ minute: item.minute, field: item.result.arrivals[0] })));
    context.fillStyle = '#89d8d673';
    context.fill(uncertainty.interior);
    context.strokeStyle = '#a8ece6';
    context.lineWidth = 2;
    context.setLineDash([4, 3]);
    context.stroke(uncertainty.border);
    context.setLineDash([]);
    context.fillStyle = custom ? '#d5683cb5' : '#ffbd526e';
    context.strokeStyle = custom ? '#ff9864' : '#ffcf78';
    context.lineWidth = 2.1;
    context.fill(nominal.interior);
    context.stroke(nominal.border);
  }

  // 从本地响应看板汇总分区行动完成情况与尚未补齐的资源。
  function resourceState(sector) {
    const pending = responseBoard.requests.filter(request => request.area === sector.id && needs(request));
    const tasks = responseBoard.operations.filter(task => task.area === sector.id);
    const complete = tasks.filter(task => operationStatus(task) === 'complete').length;
    return { pending, tasks, complete };
  }

  // 按分区资源缺口为示例响应区域着色。
  function paintResources() {
    responsePaths.forEach((path, index) => {
      const state = resourceState(sectors[index]);
      paint.fillStyle = state.pending.length ? '#efab5e63' : '#82cdbb67';
      paint.strokeStyle = state.pending.length ? '#ffcb7c' : '#b7e3da';
      paint.lineWidth = 2.5;
      paint.fill(path);
      paint.stroke(path);
    });
  }

  // 缓存静态线稿，按播放时刻叠加观测火场、预测和响应区域。自定义火点使用独立的平移纹理。
  function updateOverlay() {
    paint.clearRect(0, 0, overlay.width, overlay.height);
    const lineStyle = [layers.roads, layers.regions, opacity.roads, opacity.regions].join('/');
    if (lineStyle !== lastLinework) {
      lineContext.clearRect(0, 0, overlay.width, overlay.height);
      lines(lineContext);
      lastLinework = lineStyle;
    }
    paint.drawImage(linework, 0, 0);
    const custom = mode !== 'intel' ? customGrid : undefined;
    if (custom) customPaint.clearRect(0, 0, customOverlay.width, customOverlay.height);
    if (mode === 'forecast' || layers.fire && inPrediction()) {
      const context = custom ? customPaint : paint;
      context.save();
      context.globalAlpha = mode === 'forecast' ? 1 : opacity.fire;
      paintForecast(context, custom);
      context.restore();
    }
    if (!custom && layers.fire && (mode !== 'intel' || current.intel.satellite)) {
      paint.save();
      paint.globalAlpha = opacity.fire;
      paintFire(mode === 'intel' ? current.intel.satellite.frame * 60 : current.elapsed);
      paint.restore();
    }
    if (mode === 'response' && !custom) paintResources();
    renderer?.setOverlay(overlay, customOverlay, custom?.offset);
  }

  // 在二维预览中用同一个平面变换绘制区域影像、演练底图和火场。
  function flatScene() {
    const canvas = renderer ? terrainCanvas : flatCanvas;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const device = Math.min(devicePixelRatio || 1, 2);
    flatCanvas.width = Math.floor(width * device);
    flatCanvas.height = Math.floor(height * device);
    const k = Math.max(width / world.width, height / world.height) * view.zoom;
    flatFrame = { k, dx: width / 2 - view.x * k, dy: height / 2 - view.y * k };
    flat.setTransform(k * device, 0, 0, k * device, flatFrame.dx * device, flatFrame.dy * device);
    if (regionalMap) {
      flat.drawImage(regionalMap.image, regionalMap.x, regionalMap.y, regionalMap.width, regionalMap.height);
    }
    flat.drawImage(terrain, 0, 0);
    if (corridorOpacity()) {
      flat.save();
      flat.globalAlpha = .75 * opacity.roads;
      corridorPaths.forEach((path, rank) => {
        flat.lineWidth = (rank ? 2 : 1.3) / k;
        flat.strokeStyle = rank ? '#ffe1a4' : '#dac4a0';
        flat.stroke(path);
      });
      flat.restore();
    }
    flat.drawImage(overlay, 0, 0);
    if (customGrid && mode !== 'intel') flat.drawImage(customOverlay, ...customGrid.offset);
  }

  // 大范围视图或局部底图外显示区域道路，避免与近景的局部路网重叠。
  function corridorOpacity() {
    const regionalView = view.zoom <= .34 || view.x < 0 || view.x > world.width || view.y < 0 || view.y > world.height;
    return layers.roads && regionalView ? opacity.roads : 0;
  }

  // 将地表坐标和离地高度投影到屏幕。二维预览使用统一的平移及缩放关系。
  function toView(point, height) {
    if (renderer) return renderer.projectPoint(...point, height);
    if (!flatFrame) return null;
    return [point[0] * flatFrame.k + flatFrame.dx, point[1] * flatFrame.k + flatFrame.dy];
  }

  // 将道路轨迹、机队航线和地表标注绘制到设备像素适配的屏幕画布。
  function drawRoutes() {
    const width = scene.clientWidth;
    const height = scene.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (traces.width !== Math.round(width * ratio) || traces.height !== Math.round(height * ratio)) {
      traces.width = Math.round(width * ratio);
      traces.height = Math.round(height * ratio);
    }
    trace.setTransform(ratio, 0, 0, ratio, 0, 0);
    trace.clearRect(0, 0, width, height);
    if (!renderer && layers.coverage) drawCoveragePreview();
    if (mode === 'fire' && layers.track && !customGrid) drawFireTrack();
    if (layers.units && mode !== 'intel') {
      drawEngineRoutes();
      drawFlights();
    }
    if (mode !== 'intel' || editTool) drawScenarioMarks();
  }

  // 只绘制当前时刻已生效的标注。隔离带沿地面采样，水域圆和目标点使用同一地图投影。
  function drawScenarioMarks() {
    const shapes = barriers.filter(barrier => minute >= barrier.minute);
    if (editTool === 'break' || editTool === 'water') shapes.push({ type: editTool, points: draft });
    const dot = (point, color, radius = 4) => {
      const screen = toView(point, 2);
      if (!screen) return;
      trace.beginPath();
      trace.arc(...screen, radius, 0, 2 * Math.PI);
      trace.fillStyle = color;
      trace.fill();
    };
    trace.save();
    trace.lineJoin = trace.lineCap = 'round';
    for (const { type, points, radius } of shapes) {
      const water = type === 'water';
      const color = water ? '#9aeaf8' : '#e8e3ae';
      if (points.length < 2 && !radius) {
        if (points.length) dot(points[0], color);
        continue;
      }
      const path = radius ? Array.from({ length: 65 }, (_, index) => {
        const angle = 2 * Math.PI * index / 64;
        return [points[0][0] + radius * Math.cos(angle), points[0][1] + radius * Math.sin(angle)];
      }) : points.flatMap(([x, y], index) => {
        if (!index) return [[x, y]];
        const [previousX, previousY] = points[index - 1];
        const steps = Math.ceil(Math.hypot(x - previousX, y - previousY) / 16);
        return Array.from({ length: steps }, (_, i) => [
          previousX + (x - previousX) * (i + 1) / steps, previousY + (y - previousY) * (i + 1) / steps,
        ]);
      });
      const projected = path.map(point => toView(point, 2));
      trace.beginPath();
      projected.forEach((point, index) => {
        if (point) (index && projected[index - 1] ? trace.lineTo : trace.moveTo).call(trace, ...point);
      });
      if (water && projected.every(Boolean)) {
        trace.closePath();
        trace.fillStyle = '#359bcf60';
        trace.fill();
      }
      trace.strokeStyle = '#172c31ce';
      trace.lineWidth = 5;
      trace.stroke();
      trace.strokeStyle = color;
      trace.lineWidth = 2.5;
      trace.stroke();
    }
    if (dispatchTarget) dot(dispatchTarget, '#91e9ff', 6);
    for (const mission of missions) {
      if (minute >= mission.start && minute < mission.end) dot(mission.target, mission.color, 5);
    }
    trace.restore();
  }

  // 二维预览用平面比例尺绘制机场服务圈，三维版本由 Cesium 图层负责。
  function drawCoveragePreview() {
    trace.save();
    for (const airport of airports) {
      const centre = toView(airport.point);
      const radius = airport.radius * 1000 / unitScale * flatFrame.k;
      trace.beginPath();
      trace.arc(...centre, radius, 0, Math.PI * 2);
      trace.fillStyle = '#79cdbc';
      trace.globalAlpha = .15 * opacity.coverage;
      trace.fill();
      trace.lineWidth = airport.id === selectedAirport ? 2.4 : 1.5;
      trace.globalAlpha = opacity.coverage * (airport.id === selectedAirport ? .98 : .75);
      trace.strokeStyle = airport.radius === 8 ? '#8ce0c7' : '#b3cce8';
      trace.stroke();
    }
    trace.restore();
  }

  // 沿道路航段细分后投影到地表，让路线随高程弯折。
  function drawEngineRoutes() {
    trace.save();
    trace.lineJoin = 'round';
    trace.lineCap = 'round';
    for (const unit of operations.engines) {
      if (mode !== 'response' && minute < unit.start) continue;
      const route = new Path2D();
      let joined = false;
      for (const leg of unit.route.legs) {
        const segments = Math.max(1, Math.ceil(Math.hypot(leg.to[0] - leg.from[0], leg.to[1] - leg.from[1]) / 8));
        for (let i = 0; i <= segments; i += 1) {
          const position = toView(leg.from.map((value, axis) => value + (leg.to[axis] - value) * i / segments), 3);
          if (position) {
            if (joined) route.lineTo(...position);
            else route.moveTo(...position);
          }
          joined = Boolean(position);
        }
      }
      const selected = selectedEngine === unit.id;
      trace.globalAlpha = opacity.units * (selected ? 1 : .72);
      trace.lineWidth = selected ? 5 : 3.5;
      trace.strokeStyle = '#432822';
      trace.stroke(route);
      trace.lineWidth = selected ? 2.8 : 1.9;
      trace.strokeStyle = '#ffab7c';
      trace.setLineDash(minute < unit.start ? [5, 4] : []);
      trace.stroke(route);
      trace.setLineDash([]);
    }
    trace.restore();
  }

  // 逐段绘制示例火场的演变轨迹，到当前时刻为止，并在关键路段画方向箭头。
  function drawFireTrack() {
    trace.save();
    trace.globalAlpha = opacity.track;
    const observed = observedTime();
    const route = keyPoints.filter(entry => entry.minute <= observed);
    const previous = route.at(-1);
    const next = keyPoints[route.length];
    if (previous && next && observed > previous.minute) {
      const part = (observed - previous.minute) / (next.minute - previous.minute);
      route.push({ point: previous.point.map((value, i) => value + (next.point[i] - value) * part) });
    }
    const cursor = new Path2D();
    const arrows = [];
    for (let i = 1; i < route.length; i += 1) {
      const [x, y] = route[i - 1].point;
      const [nx, ny] = route[i].point;
      const segment = Array.from({ length: 12 }, (_, step) =>
        toView([x + (nx - x) * step / 11, y + (ny - y) * step / 11], 7)).filter(Boolean);
      segment.forEach(([px, py], step) => step === 0 ? cursor.moveTo(px, py) : cursor.lineTo(px, py));
      if (segment.length > 8 && Math.hypot(segment[8][0] - segment[4][0], segment[8][1] - segment[4][1]) > 4) {
        arrows.push([segment[4], segment[8]]);
      }
    }
    trace.strokeStyle = '#35291fc9';
    trace.lineWidth = 4.4;
    trace.lineJoin = 'round';
    trace.stroke(cursor);
    trace.strokeStyle = '#ffcd73';
    trace.lineWidth = 2.2;
    trace.stroke(cursor);
    arrows.forEach(([[x, y], [nx, ny]]) => {
      trace.save();
      trace.translate(nx, ny);
      trace.rotate(Math.atan2(ny - y, nx - x));
      trace.beginPath();
      trace.moveTo(6, 0);
      trace.lineTo(-6, 4.5);
      trace.lineTo(-6, -4.5);
      trace.closePath();
      trace.fillStyle = '#ffd58b';
      trace.fill();
      trace.restore();
    });
    trace.restore();
  }

  // 从同一时钟采样机库、人工任务和消防车路线。没有在空样本的飞机不会生成地图模型。
  function sampleOperations() {
    flightStates = new Map([...aircraft, ...missions].flatMap(flight => {
      const state = flightAt(flight, minute);
      return state ? [[flight.id, state]] : [];
    }));
    groundStates = new Map(operations.engines.map(engine => [engine.id, engineAt(engine, minute)]));
  }

  // 绘制已飞航迹。选中的无人机还显示当前航段规划线和观测连线。
  function drawFlights() {
    trace.save();
    trace.lineJoin = 'round';
    for (const state of flightStates.values()) {
      const selected = mode === 'drone' && selectedAircraft === state.flight.id;
      const samples = flightTrail(state).map(point => toView(point, state.lift / unitScale)).filter(Boolean);
      if (samples.length > 1) {
        trace.beginPath();
        trace.moveTo(...samples[0]);
        samples.slice(1).forEach(point => trace.lineTo(...point));
        trace.setLineDash(selected ? [] : [4, 5]);
        trace.strokeStyle = state.flight.color;
        trace.lineWidth = selected ? 2 : 1.2;
        trace.globalAlpha = opacity.units * (selected ? .88 : mode === 'drone' ? .5 : .29);
        trace.stroke();
      }
      if (selected) {
        const planned = plannedFlight(state).map(point => toView(point, state.lift / unitScale)).filter(Boolean);
        if (planned.length > 1) {
          trace.beginPath();
          trace.moveTo(...planned[0]);
          planned.slice(1).forEach(point => trace.lineTo(...point));
          trace.setLineDash([5, 5]);
          trace.lineWidth = 1.3;
          trace.globalAlpha = .48 * opacity.units;
          trace.strokeStyle = state.flight.color;
          trace.stroke();
        }
      }
      if (selected || mode === 'fire' && state.flight.id === aircraft[0].id) drawObservationLink(state);
    }
    trace.restore();
  }

  // 把无人机与地图任务目标或已选热点连起来，显示观测指向。
  function drawObservationLink({ point, lift, flight }) {
    const source = toView(point, lift / unitScale);
    const detection = flight.id === selectedAircraft && mode === 'drone' && aircraftDetections().find(item => item.sector.id === siteSelection);
    const target = toView(detection ? detectionPoint(detection) : flight.target, 3);
    if (!source || !target) return;
    trace.save();
    trace.globalAlpha = .88 * opacity.units;
    trace.strokeStyle = flight.color;
    trace.lineWidth = 1.35;
    trace.beginPath();
    trace.moveTo(...source);
    trace.lineTo(...target);
    trace.setLineDash([4, 4]);
    trace.stroke();
    trace.setLineDash([]);
    trace.beginPath();
    trace.ellipse(target[0], target[1], 9, view.overhead ? 9 : 5, 0, 0, Math.PI * 2);
    trace.stroke();
    trace.restore();
  }

  // 按机场、设备和地名等标记的显示优先级分配屏幕位置，尽量避开相邻标签。
  function updatePositions() {
    const rectangles = [];
    const regularOffsets = [0, -24, 24, -47, 47];
    const unitOffsets = [-24, 24, 0, -47, 47, -69, 69];
    const overview = view.overhead && view.zoom <= .5;
    const priority = mark => {
      if (overview && mark.layer === 'coverage') return 0;
      if (mark.unitId) return mark.unitId === selectedEngine || mode === 'drone' && mark.unitId === selectedAircraft ? 1 : 2;
      return mark.landmark ? 4 : 3;
    };
    [...marks].sort((a, b) => priority(a) - priority(b)).forEach(({ element, point, altitude, layer, unitId }) => {
      const moving = flightStates.get(unitId) ?? groundStates.get(unitId);
      const screen = toView(moving?.point ?? point, moving ? (moving.lift ?? moving.altitude) / unitScale : altitude);
      const alpha = opacity[layer] ?? 1;
      element.hidden = alpha === 0 || !screen || screen[0] < 0 || screen[1] < 15 ||
        screen[0] > scene.clientWidth - 10 || screen[1] > scene.clientHeight - 29;
      if (element.hidden) return;
      const w = element.offsetWidth;
      const left = clamp(screen[0] + 5, 4, scene.clientWidth - w - 4);
      const offsets = layer === 'units' ? unitOffsets : regularOffsets;
      const preferred = layer === 'units' ? [-22, 22, -47, 47, 0] : offsets;
      const top = preferred.map(offset => screen[1] + offset).find(y =>
        y > 19 && y < scene.clientHeight - 36 && rectangles.every(rect =>
          left + w + 3 < rect.left || left > rect.right + 3 || Math.abs(rect.y - y) > 22));
      if (top === undefined) {
        element.hidden = true;
        return;
      }
      rectangles.push({ left, right: left + w, y: top });
      element.style.left = left + 'px';
      element.style.top = top + 'px';
      element.style.opacity = alpha;
      if (Math.abs(top - screen[1]) > 3) {
        trace.save();
        trace.globalAlpha = alpha;
        trace.beginPath();
        trace.moveTo(...screen);
        trace.lineTo(left, top);
        trace.strokeStyle = '#fff0cbad';
        trace.lineWidth = 1;
        trace.stroke();
        trace.restore();
      }
    });
  }

  // 创建一个与地图坐标和离地高度绑定的标签。可选回调供地图选中事件、飞机或机场。
  function mark(text, point, options = {}) {
    const type = options.select ? 'button' : 'span';
    const item = node(type, undefined, 'scene-label ' + (options.className ?? ''));
    if (options.color) item.style.setProperty('--label-color', options.color);
    if (options.icon) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const use = document.createElementNS(svg.namespaceURI, 'use');
      svg.setAttribute('class', 'icon');
      svg.setAttribute('aria-hidden', 'true');
      use.setAttribute('href', '#' + options.icon);
      svg.append(use);
      item.append(svg);
    } else {
      item.append(node('i'));
    }
    item.append(node('span', text));
    if (options.select) {
      item.type = 'button';
      item.onclick = options.select;
      if (options.label) item.setAttribute('aria-label', options.label);
    }
    markerHost.append(item);
    marks.push({ element: item, point, altitude: options.altitude ?? 7, landmark: options.className === 'landmark',
      layer: options.layer, unitId: options.unitId });
  }

  // 用缓动插值移动地图中心与视距。启用减弱动效时直接定位。
  function focus(point, zoom) {
    cancelAnimationFrame(animation);
    const before = { x: view.x, y: view.y, zoom: view.zoom };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      Object.assign(view, { x: point[0], y: point[1], zoom });
      drawScene();
      return;
    }
    const start = performance.now();
    const walk = time => {
      const p = clamp((time - start) / 440, 0, 1);
      const k = 1 - (1 - p) ** 3;
      view.x = before.x + (point[0] - before.x) * k;
      view.y = before.y + (point[1] - before.y) * k;
      view.zoom = before.zoom + (zoom - before.zoom) * k;
      drawScene();
      if (p < 1) animation = requestAnimationFrame(walk);
    };
    animation = requestAnimationFrame(walk);
  }

  // 记录单个业务地点的选中状态，同时聚焦该坐标。
  function selectPoint(id, point, zoom = 1.7) {
    followingAircraft = false;
    siteSelection = id;
    render();
    focus(point, zoom);
  }

  // 选中关键事件时同步定位到事件分钟和地图坐标。
  function locateEvent(entry) {
    seekTime(entry.minute);
    focus(entry.point, 1.55);
  }

  // 选中无人机并切换巡检视图，有在空数据时可以聚焦该机。
  function selectAircraft(id) {
    selectedAircraft = id;
    followingAircraft = false;
    siteSelection = null;
    showCamera = true;
    showArchive = false;
    cameraExpanded = false;
    if (mode === 'drone') render();
    else chooseMode('drone');
    const state = flightStates.get(id);
    if (state) focus(state.point, Math.max(view.zoom, 1.55));
  }

  // 选中机场时突出服务范围，并将地图移动到该机场附近。
  function selectAirport(airport) {
    selectedAirport = airport.id;
    followingAircraft = false;
    render();
    focus(airport.point, Math.max(.72, Math.min(view.zoom, 1.25)));
  }

  // 选中消防车并在响应视图定位到车辆或所属站点。
  function selectEngine(id) {
    if (!id) return;
    selectedEngine = id;
    if (mode !== 'response') chooseMode('response');
    else render();
    const unit = operations.engines.find(vehicle => vehicle.id === id);
    const state = groundStates.get(id);
    focus(state?.point ?? unit.station.point, Math.max(view.zoom, 1.35));
  }

  // 根据当前视图及演练状态重建地图标记清单。每帧只更新这些标记的屏幕位置。
  function updateMarks() {
    marks = [];
    markerHost.replaceChildren();
    if (renderer && cityPoint) mark('临汾市城区', cityPoint, { className: 'landmark', altitude: 12 });
    if (layers.regions && mode !== 'response') {
      regions.forEach(region => mark(region.name, [region.x, region.y], { className: 'landmark', altitude: 10, layer: 'regions' }));
    }
    if (mode === 'fire' && layers.track && !customGrid) {
      keyPoints.filter(entry => entry.minute <= observedTime()).forEach(entry =>
        mark(entry.minute === startTime ? '起火点 08:00' : clock(entry.minute), entry.point, {
          className: 'event-point', color: '#ffbc75', altitude: 12, layer: 'track', label: entry.name + ' ' + clock(entry.minute),
          select: () => locateEvent(entry),
        }));
    }
    if (customGrid && mode !== 'intel') {
      mark('自定义火点 ' + clock(report.minute), report.point, {
        className: 'event-point', color: '#ffbc75', select: () => focus(report.point, 1.5),
      });
    }
    if (layers.coverage) {
      airports.forEach(airport => mark(airport.name + ' · ' + airport.radius + ' km', airport.point, {
        className: 'map-base' + (airport.id === selectedAirport ? ' mark-on' : ''), icon: 'airport-icon',
        color: airport.radius === 8 ? '#83e0cb' : '#b6b3e4', layer: 'coverage', altitude: 2,
        label: airport.name + '机巢 · 覆盖半径 ' + airport.radius + ' km', select: () => selectAirport(airport),
      }));
    }
    if (layers.units && mode !== 'intel') {
      operations.stations.forEach(station => mark(station.name, station.point, {
        className: 'map-station', icon: 'truck-icon', color: '#ffab7c', layer: 'units', altitude: 2,
        select: () => selectEngine(operations.engines.find(unit => unit.station.id === station.id)?.id),
      }));
      for (const { flight, point, lift, status } of flightStates.values()) {
        const selected = mode === 'drone' && selectedAircraft === flight.id;
        const label = selected || flight.id === report.aircraft || flight.type === 'heavy' ? flight.id + ' · ' + status : flight.id;
        mark(label, point, {
          className: 'unit-marker' + (selected ? ' mark-on' : ''), icon: flight.type === 'heavy' ? 'payload-icon' : 'drone-icon',
          color: flight.color, altitude: lift / unitScale, layer: 'units', unitId: flight.id,
          label: '演练无人机 ' + flight.id + ' ' + status + '，' + flight.role,
          select: () => selectAircraft(flight.id),
        });
      }
      for (const { point, unit, status } of groundStates.values()) {
        mark(unit.id + ' · ' + status, point, {
          className: 'unit-marker', icon: 'truck-icon', color: '#ffbc93', layer: 'units', unitId: unit.id,
          label: '演练消防车 ' + unit.id + ' ' + status, select: () => selectEngine(unit.id),
        });
      }
    }
    if (mode === 'drone' && current.scan >= 0 && flightStates.has(selectedAircraft)) {
      const detections = aircraftDetections();
      detections.forEach(item => {
        const point = detectionPoint(item);
        mark(item.sector.id + ' · ' + Math.round(item.peak) + '°C', point, { color: '#f7a479', altitude: 9,
          className: siteSelection === item.sector.id ? 'mark-on' : '', select: () => { showCamera = true; selectPoint(item.sector.id, point, 1.9); },
        });
      });
    }
    if (mode === 'drone' && layers.fire && !customGrid) {
      mark('FL–07 上报火点', report.point, { className: 'event-point', color: '#ffbc75', layer: 'fire',
        select: () => selectPoint('report', report.point, 1.5) });
    }
    if (mode === 'response' && !customGrid) {
      sectors.forEach(sector => {
        const state = resourceState(sector);
        const status = state.pending.length ? '待补 ' + state.pending.length + ' 项' : '完成 ' + state.complete + '/' + state.tasks.length;
        mark(sector.name + ' · ' + status, [sector.x, sector.y], { color: state.pending.length ? '#fecd8d' : '#aef0d0',
          select: () => selectPoint(sector.id, [sector.x, sector.y]),
        });
      });
    }
    if (mode === 'intel') {
      current.intel.alerts.forEach(item => mark(item.id + ' · ' + (item.rating === 'priority' ? '优先复核' : '待确认'), item.position, {
        color: item.rating === 'priority' ? '#ff9870' : '#f9d795', select: () => selectPoint(item.id, item.position),
      }));
    }
  }

  // 只为当前视图启用并有内容显示的图层建立图例。
  function updateLegend() {
    const names = [];
    if (layers.fire && (mode !== 'intel' || current.intel.satellite)) {
      names.push(customGrid && mode !== 'intel' ? ['模拟火场', '#f07d51'] : keys.fire);
    }
    if (mode === 'fire' && layers.track && !customGrid) names.push(keys.track);
    if (layers.units && mode !== 'intel' && [...flightStates.values()].some(state => state.speed)) names.push(keys.drone);
    if (mode === 'drone' && current.scan >= 0 && aircraftDetections().length) names.push(keys.hotspot);
    if ((mode === 'forecast' || layers.fire && inPrediction()) && current.lead > 0) names.push(keys.forecast, keys.uncertain);
    if (mode === 'response') names.push(keys.response);
    if (layers.units && operations.engines.some(unit => mode === 'response' || minute >= unit.start) && mode !== 'intel') names.push(keys.road);
    if (layers.coverage) names.push(keys.coverage);
    if (mode === 'intel' && current.intel.alerts.length) names.push(keys.hotspot);
    el('scene-legend').hidden = !names.length;
    el('scene-legend').replaceChildren(...names.map(([name, color]) => {
      const group = node('span');
      const swatch = node('i');
      swatch.style.setProperty('--key-color', color);
      group.append(swatch, node('span', name));
      return group;
    }));
  }

  // 在示例事件中从指定归档架次读取热点。自定义火情使用当前模拟机载画面。
  function aircraftDetections(scan = current.scan) {
    if (customGrid) return [];
    const flight = aircraft.find(item => item.id === selectedAircraft);
    const detections = surveyData[scan]?.anomalies ?? [];
    return flight === aircraft[0] ? detections : detections.filter(item => item.sector.id === flight.sector);
  }

  // 将归档热图的像素坐标映射回演练底图的地面位置。
  function detectionPoint(item) {
    return [crop.x + item.x / sensorWidth * crop.width, crop.y + item.y / sensorHeight * crop.height];
  }

  // 以演练时间与传感器模式缓存机载底图，单窗和宫格共用同一内容。
  function updateSensor() {
    const frame = Math.floor(minute * 6) + '/' + aircraftImage;
    if (frame === sensorFrame) return;
    sensorFrame = frame;
    const past = windHistory.filter(item => item.result && item.minute < current.lead);
    const projection = current.lead > 0 ? traceExtent(contourForecast(current.lead).arrivals[0], current.lead,
      past.map(item => ({ minute: item.minute, field: item.result.arrivals[0] }))) : null;
    const suppression = [...flightStates.values()].filter(unit => unit.releasing)
      .concat([...groundStates.values()].filter(unit => unit.fighting));
    flightCamera.drawScene(aircraftImage, customGrid ? null : perimeterAt(current.elapsed), projection, suppression, customGrid?.offset);
  }

  // 每架无人机对应一个固定卡片。按当前是否在空更新画面、状态和查看权限。
  function paintMonitor() {
    if (!el('fleet-monitor').open) return;
    updateSensor();
    el('monitor-time').textContent = clock(minute) + ' UTC+8';
    el('monitor-count').textContent = flightStates.size + ' / ' + aircraft.length + ' 在空 · 演练画面';
    for (const { flight, status, tile, canvas, context } of monitorSlots) {
      if (!flight) continue;
      const state = flightStates.get(flight.id);
      tile.classList.toggle('on-air', Boolean(state));
      tile.disabled = !state;
      canvas.hidden = !state;
      status.textContent = state?.status ?? standbyStatus(flight);
      if (state) flightCamera.drawFeed(context, state);
    }
  }

  // 按九宫格或十六宫格创建画面位置，编号及颜色沿用机队清单。
  function layoutMonitor(count) {
    monitorLayout = count;
    const host = el('monitor-grid');
    host.style.setProperty('--columns', count === 9 ? 3 : 4);
    host.replaceChildren();
    monitorSlots = Array.from({ length: count }, (_, i) => {
      const flight = aircraft[i];
      if (!flight) {
        host.append(node('div', '未分配', 'monitor-tile empty'));
        return {};
      }
      const tile = node('button', undefined, 'monitor-tile');
      tile.type = 'button';
      tile.setAttribute('aria-label', '查看 ' + flight.id + ' 机载画面');
      tile.style.setProperty('--aircraft-color', flight.color);
      const header = node('div', undefined, 'monitor-tile-head');
      header.append(node('strong', flight.id), node('span', flight.type === 'heavy' ? '投放机' : '巡检机'));
      const canvas = node('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const picture = node('div', undefined, 'monitor-picture');
      picture.append(canvas, node('span', '等待机载画面', 'monitor-standby'));
      const status = node('span', '', 'monitor-status');
      tile.append(header, picture, status);
      tile.onclick = () => { el('fleet-monitor').close(); selectAircraft(flight.id); };
      host.append(tile);
      return { flight, status, tile, canvas, context: canvas.getContext('2d') };
    });
    document.querySelectorAll('[data-grid]').forEach(button => button.setAttribute('aria-pressed', Number(button.dataset.grid) === count));
    paintMonitor();
  }

  // 打开多画面窗口，沿用外部时间轴的播放状态与宫格选择。
  function openMonitor() {
    el('fleet-monitor').showModal();
    layoutMonitor(monitorLayout);
    updatePlayButton(player.playing);
  }

  // 切换显示模式时使缓存失效，并刷新机载窗口和多画面。
  function setSensor(mode) {
    aircraftImage = mode;
    el('monitor-sensor').textContent = mode === 'terrain' ? '可见光' : mode === 'grayscale' ? '灰阶热成像' : '热成像';
    el('monitor-sensor').setAttribute('aria-pressed', mode !== 'terrain');
    updateCamera();
    paintMonitor();
  }

  // 根据当前飞机状态和归档选择绘制机载画面及遥测。
  function paintCamera() {
    if (camera.hidden) return;
    const state = flightStates.get(selectedAircraft);
    el('camera-telemetry').textContent = '离地 ' + Math.round(state.lift) + ' m · ' +
      Math.round(state.speed) + ' km/h · 航向 ' + Math.round(state.heading) % 360 + '°';
    if (!showArchive) {
      updateSensor();
      flightCamera.drawFeed(cameraContext, state);
      el('camera-time').textContent = clock(minute) + ' · 演练';
      el('camera-reading').textContent = state.status;
      return;
    }
    const source = current.scan + '/' + aircraftImage;
    const infrared = aircraftImage !== 'terrain';
    if (currentCameraSource !== source) {
      sourceContext.putImageData(infrared ? thermalPixels(current.scan, aircraftImage === 'grayscale') : terrainPixels, 0, 0);
      currentCameraSource = source;
    }
    const detections = aircraftDetections();
    const detection = detections.find(item => item.sector.id === siteSelection) ?? detections[0];
    const [x, y] = siteSelection && detection ? detectionPoint(detection) : state.flight.target;
    const width = sensorWidth * (state.flight.type === 'wing' ? .70 : .52);
    const height = width * sensorHeight / sensorWidth;
    const left = clamp((x - crop.x) / crop.width * sensorWidth - width / 2 +
      Math.sin(state.progress) * 14, 0, sensorWidth - width);
    const top = clamp((y - crop.y) / crop.height * sensorHeight - height / 2 +
      Math.cos(state.progress) * 7, 0, sensorHeight - height);
    cameraContext.drawImage(cameraSource, left, top, width, height, 0, 0, sensorWidth, sensorHeight);
    if (detection && infrared) {
      const sx = sensorWidth / width;
      const sy = sensorHeight / height;
      cameraContext.strokeStyle = '#fff2b8';
      cameraContext.lineWidth = 2;
      cameraContext.strokeRect((detection.left - 6 - left) * sx, (detection.top - 6 - top) * sy,
        (detection.right - detection.left + 12) * sx, (detection.bottom - detection.top + 12) * sy);
    }
    el('camera-time').textContent = '归档 ' + surveyData[current.scan].time + ' UTC+8';
    el('camera-reading').textContent = detection && infrared
      ? detection.sector.id + '  峰值 ' + Math.round(detection.peak) + '°C' : '模拟归档影像';
  }

  // 只有在用户打开画面且无人机正在执行任务时显示观测窗口。
  function updateCamera() {
    const state = flightStates.get(selectedAircraft);
    const visible = mode === 'drone' && state && showCamera && (!showArchive || current.scan >= 0);
    camera.hidden = !visible;
    camera.classList.toggle('expanded', cameraExpanded);
    el('expand-camera').setAttribute('aria-pressed', cameraExpanded);
    el('expand-camera').lastElementChild.textContent = cameraExpanded ? '缩小画面' : '展开画面';
    document.querySelectorAll('[data-camera]').forEach(button => button.setAttribute('aria-pressed', button.dataset.camera === aircraftImage));
    if (!visible) return;
    const colorName = { terrain: '可见光示意', thermal: '热成像', grayscale: '灰阶热成像' }[aircraftImage];
    el('camera-name').textContent = state.flight.id + ' · ' + colorName;
    paintCamera();
  }

  // 统一构建侧栏数据块，接收已绑定数据的组件。
  function section(title, ...content) {
    const box = node('section', undefined, 'inspect-section');
    if (title) box.append(node('h3', title));
    box.append(...content);
    return box;
  }

  // 统一渲染指标名称、数值、单位及强调色。
  function metrics(...values) {
    const grid = node('div', undefined, 'inspect-metrics');
    values.forEach(([label, value, unit, warm]) => {
      const cell = node('div', undefined, 'inspect-metric' + (warm ? ' warm' : ''));
      cell.append(node('span', label), node('strong', value));
      if (unit) cell.append(node('small', unit));
      grid.append(cell);
    });
    return grid;
  }

  // 将属性名和属性值渲染为适合配对阅读的定义列表。
  function facts(values) {
    const list = node('dl', undefined, 'inspect-row');
    values.forEach(([label, value]) => {
      const row = node('div');
      row.append(node('dt', label), node('dd', value));
      list.append(row);
    });
    return list;
  }

  // 生成可键盘操作的选择列表，保持选中项和简要状态同步。
  function selectionList(values) {
    const list = node('ul', undefined, 'inspect-list');
    values.forEach(({ label, small, choose, color, selected }) => {
      const entry = node('li');
      const button = node('button');
      button.type = 'button';
      if (selected !== undefined) button.setAttribute('aria-pressed', selected);
      if (color) button.style.setProperty('--indicator', color);
      button.append(node('i'), node('strong', label), node('small', small));
      button.onclick = choose;
      entry.append(button);
      list.append(entry);
    });
    return list;
  }

  // 示例火情显示观测关键点，自定义火情显示选点信息和实际参与推演的数值。
  function fireInspector() {
    const { fire, wind } = current;
    const prediction = inPrediction();
    const weather = fuse(clock(observedTime())).weather;
    const area = areaThrough(minute);
    const increase = area - areaThrough(Math.max(startTime, minute - 60));
    if (customGrid) {
      return [
        reportPanel(),
        section('火场推演', metrics(['预计过火面积', format(area), '公顷', true],
          ['近一小时估计增量', '+' + format(increase), '公顷'],
          ['已生效的地表阻隔', barriers.filter(item => minute >= item.minute).length, '处'],
          ['风速', format(wind.speed), 'km/h'])),
        section('地形与地表', facts([['火点地形高程', format(heightAt(...report.point)) + ' m'],
          ['风吹向', windName(wind.direction)], ['模型网格', '约 ' + Math.round(unitScale * 8) + ' m']])),
      ];
    }
    const events = selectionList(keyPoints.filter(entry => entry.minute <= modelStart).map(entry => ({
      label: entry.name, small: clock(entry.minute), color: entry.minute <= minute ? '#bb684c' : '#b6aea0',
      selected: entry.minute === Math.floor(minute), choose: () => locateEvent(entry),
    })));
    return [
      reportPanel(),
      section(prediction ? '火场推演' : '火场回放', metrics(
        [prediction ? '预计过火面积' : '过火面积', format(area), '公顷', true],
        [prediction ? '近一小时估计增量' : '近一小时新增', '+' + format(increase), '公顷'],
        [prediction ? clock(modelStart) + ' 已受影响' : '受影响区域', fire.zones, '处'], ['风速', format(wind.speed), 'km/h'])),
      section('事件信息', facts([['最近模拟观测', clock(startTime + fire.frame * 60) + ' UTC+8'],
        ...(!prediction ? [['蔓延方向', fire.direction]] : []),
        ['风吹向', windName(wind.direction)], ['控制状态', '待核实']])),
      section('关键时刻', events),
      ...(weather ? [section('气象站 ' + weather.time, facts([
        ['气温 / 湿度', weather.temp + '°C / ' + weather.humidity + '%'],
      ]))] : []),
      section(null, link('打开独立时间轴', 'history.html')),
    ];
  }

  // 显示首报、火点坐标及覆盖机场。机场距离与派遣使用同一比例尺。
  function reportPanel() {
    const base = operations.origin;
    const range = base && Math.hypot(report.point[0] - base.point[0], report.point[1] - base.point[1]) * unitScale / 1000;
    const coords = geography?.toDegrees(...report.point).map(value => value.toFixed(5) + '°').join(', ');
    return section(clock(report.minute) + (customGrid ? ' 自定义火情' : ' 机载火情上报'),
      facts([['发现与上报', base ? report.aircraft + ' 巡检机' : '手动标记'],
        ...(customGrid && geography ? [['火点经纬度', coords]] : []),
        ['覆盖与出动机场', base ? base.id + ' ' + base.name : '超出机场覆盖'],
        ...(base ? [['距机场 / 覆盖半径', range.toFixed(1) + ' / ' + base.radius + ' km']] : [])]));
  }

  // 在缺少在空样本时，区分未来已安排任务、已返航和待命。
  function standbyStatus(flight) {
    const next = missions.find(item => item.id === flight.id && item.start > minute);
    if (next) return clock(next.start) + ' 已安排';
    if (missions.some(item => item.id === flight.id && item.end <= minute)) return '已返航';
    return flight.type === 'heavy' ? '待手动派遣' : '机巢待命';
  }

  // 整合机队状态、所选飞机遥测、红外热点及示例归档。
  function droneInspector() {
    const flight = aircraft.find(item => item.id === selectedAircraft);
    const state = flightStates.get(flight.id);
    const canView = Boolean(state);
    const roster = selectionList(aircraft.map(item => ({
      label: item.id + ' · ' + item.role, small: flightStates.get(item.id)?.status ?? standbyStatus(item),
      color: item.color, selected: item.id === selectedAircraft, choose: () => selectAircraft(item.id),
    })));
    const scanEntries = selectionList(surveyData.map((item, index) => ({
      label: 'FL–07 · ' + item.time, small: item.anomalies.length + ' 处热点', selected: current.scan === index,
      choose: () => {
        selectedAircraft = aircraft[0].id;
        followingAircraft = false;
        siteSelection = null;
        showCamera = true;
        showArchive = true;
        seekTime(toMinutes(item.time));
      },
    })));
    const detections = canView ? aircraftDetections() : [];
    let readings = node('p', !canView ? '当前时刻暂无该机观测画面。' :
      flight.id === report.aircraft ? '已上报起火点，演练画面可查看火线。' : '可通过演练画面观察当前火线。', 'inspect-note');
    if (detections.length) {
      readings = selectionList(detections.map(item => ({
        label: item.sector.name, small: Math.round(item.peak) + '°C', color: '#b96848', selected: item.sector.id === siteSelection,
        choose: () => {
          showCamera = true;
          showArchive = true;
          selectPoint(item.sector.id, detectionPoint(item), 1.9);
        },
      })));
    }
    const openCam = node('button', showCamera && showArchive ? '切到演练画面' :
      showCamera ? '隐藏机载画面' : '显示机载画面', 'inspect-action');
    openCam.type = 'button';
    openCam.disabled = !canView;
    openCam.onclick = () => {
      showCamera = !showCamera || showArchive;
      showArchive = false;
      cameraExpanded = false;
      openCam.textContent = showCamera ? '隐藏机载画面' : '显示机载画面';
      updateCamera();
    };
    const follow = node('button', followingAircraft ? '退出跟随' : '跟随该机', 'inspect-action');
    follow.type = 'button';
    follow.disabled = !state;
    follow.setAttribute('aria-pressed', followingAircraft);
    follow.onclick = () => {
      followingAircraft = !followingAircraft;
      if (followingAircraft) {
        cancelAnimationFrame(animation);
        view.zoom = Math.max(view.zoom, 3.6);
      }
      render();
    };
    return [
      reportPanel(),
      section('在空 ' + flightStates.size + ' / ' + aircraft.length, roster),
      section(flight.id + ' · ' + (state ? state.status : standbyStatus(flight)), ...(state ? [facts([
        ['机型', flight.type === 'heavy' ? '大型投放无人机' : '小型巡检无人机'], ['起降机场', flight.base.name],
        ['离地高度', Math.round(state.lift) + ' m'],
        ['地速', Math.round(state.speed) + ' km/h'], ['航向', Math.round(state.heading) % 360 + '°'],
      ])] : flight.base ? [node('p', flight.base.name + '机巢', 'inspect-note')] : []), follow, openCam),
      section('红外热点', readings),
      ...(!customGrid ? [section('归档架次', scanEntries)] : []),
      section(null, link('查看巡检与复核记录', 'drone.html')),
    ];
  }

  // 显示所选情景的风况和多情景最早触及时刻。
  function forecastInspector() {
    const result = getForecast();
    const params = weatherAt(result.phases, current.lead);
    const { mappedCells, size } = (editedGrid ?? customGrid ?? grid).landscape;
    const fuelSource = mappedCells ? 'WorldCover 2021（覆盖 ' + (100 * mappedCells / size).toFixed(0) + '%）' : '演练燃料';
    const scenarioSelect = node('select', undefined, 'inspect-select');
    scenarioSelect.setAttribute('aria-label', '天气情景');
    scenarioSelect.add(new Option('分时天气', 'baseline'));
    scenarioSelect.add(new Option('强风干燥', 'dry'));
    scenarioSelect.add(new Option('风向转变', 'shift'));
    scenarioSelect.value = scenario;
    scenarioSelect.onchange = () => {
      scenario = scenarioSelect.value;
      resetWind();
      render();
      inspector.querySelector('.inspect-select').focus();
    };
    const preview = node('button', '跳到 18:00 情景', 'inspect-action');
    preview.type = 'button';
    preview.onclick = () => seekTime(baseTime + 120);
    const nextPhase = result.phases.find(phase => phase.minute > current.lead);
    const zoneValues = regions.map((region, index) => {
      const time = result.zones[index].earliest;
      return [region.name, time === 0 ? clock(modelStart) + ' 已触及' :
        Number.isFinite(time) ? localTime(time, modelStart) : '22:00 前未触及'];
    });
    return [
      section('天气情景', scenarioSelect),
      section(clock(modelStart + current.lead) + ' 预测风况', facts([['风吹向', windName(params.direction)],
        ['风速', params.speed + ' km/h'], ['相对湿度', params.humidity + '%'], ['气温', params.temp + '°C'],
        ...(nextPhase ? [['下次风况变化', localTime(nextPhase.minute, modelStart)]] : [])])),
      section('当前情景', metrics(['预计新增过火面积', format(areaAt(result.arrivals[0], current.lead, grid.cellHectares)), '公顷', true],
        ['基准后', Math.floor(current.lead), '分钟'])),
      section('多情景最早触及', facts(zoneValues)),
      section(null, facts([['燃料来源', fuelSource]]), link('打开独立情景试算', 'forecast.html'), preview),
    ];
  }

  // 在响应侧栏展示消防车路网任务、空地状态及演练看板资源。
  function responseInspector() {
    const picked = sectors.find(sector => sector.id === siteSelection) ?? sectors[0];
    const state = resourceState(picked);
    const total = responseBoard.operations.length;
    const count = responseBoard.operations.filter(task => operationStatus(task) === 'complete').length;
    const shortages = responseBoard.requests.filter(needs).length;
    const sectorsList = selectionList(sectors.map(sector => ({
      label: sector.name, small: resourceState(sector).pending.length + ' 项缺口', selected: sector.id === picked.id,
      choose: () => selectPoint(sector.id, [sector.x, sector.y], 1.7),
    })));
    const requestRows = state.pending.map(req => {
      const row = node('div', undefined, 'inspect-resource');
      const info = node('div');
      info.append(node('strong', req.item), node('span', '缺 ' + gap(req) + ' ' + unitOf(req.item)));
      const bar = node('progress');
      bar.max = req.requested;
      bar.value = req.delivered;
      bar.setAttribute('aria-label', req.item + '到位数');
      row.append(info, bar);
      return row;
    });
    const engines = selectionList(operations.engines.map(unit => ({
      label: unit.id + ' · ' + unit.role,
      small: minute < unit.start ? clock(unit.start) + ' 出车' : groundStates.get(unit.id).status,
      color: '#cc7c50', selected: unit.id === selectedEngine, choose: () => selectEngine(unit.id),
    })));
    const vehicle = operations.engines.find(unit => unit.id === selectedEngine);
    const responseFocus = node('button', '查看 08:21 地面处置', 'inspect-action');
    responseFocus.type = 'button';
    responseFocus.onclick = () => {
      seekTime(501);
      setLocation('forest');
      focus([defaultView.x, defaultView.y], defaultView.zoom);
    };
    return [
      reportPanel(),
      section('消防车 · 主力地面灭火', operations.engines.length ? engines :
        node('p', '现有路网未匹配到火点附近的进场道路。', 'inspect-note'), ...(vehicle ? [facts([
        ['出发站', vehicle.station.name], ['公路里程', (vehicle.route.metres / 1000).toFixed(1) + ' km'],
        ['预计到位', clock(vehicle.start + Math.ceil(vehicle.route.duration))],
        ['道路接近点距任务点', Math.round(vehicle.route.accessGap) + ' m'],
      ])] : []), ...(!customGrid ? [responseFocus] : [])),
      section('空地协同', facts([
        ['灭火剂投放与观测', [...flightStates.values()].filter(state => state.releasing).length + ' 架进行中'],
        ['地面灭火', [...groundStates.values()].filter(state => state.fighting).length + ' 辆已到位'],
      ])),
      section('行动与资源', metrics(['已完成行动', count + '/' + total], ['待补资源', shortages, '项', true])),
      section('响应分区', sectorsList),
      section(picked.name + ' · 资源缺口', ...(requestRows.length ? requestRows : [node('p', '已登记资源无缺口。', 'inspect-note')])),
      section(null, link('更新分区行动与补给', 'response.html?sector=' + picked.id)),
    ];
  }

  // 汇总当前情报时间窗内的多源证据及热点核对入口。
  function intelInspector() {
    const result = current.intel;
    const findings = selectionList(result.alerts.map(item => ({
      label: item.name, small: item.rating === 'priority' ? '优先复核' : '待确认',
      color: item.rating === 'priority' ? '#b46642' : '#80999b', selected: item.id === siteSelection,
      choose: () => selectPoint(item.id, item.position),
    })));
    const picked = result.alerts.find(alert => alert.id === siteSelection) ?? result.alerts[0];
    const includes = new Set(result.records.map(record => record.source));
    const latest = node('button', '查看 ' + latestTime + ' 最新信号', 'inspect-action');
    latest.type = 'button';
    latest.onclick = () => seekTime(toMinutes(latestTime));
    return [
      section('截至 ' + clock(minute), metrics(['纳入信号', result.records.length, '条'], ['可用来源', includes.size, '类'])),
      section('热点研判', result.alerts.length ? findings : node('p', '这个时刻尚无可定位的热点。', 'inspect-note')),
      ...(picked ? [section(picked.name, facts([['独立平台支持', picked.platforms + ' 个'],
        ['较周边温差', picked.reading ? '+' + Math.round(picked.reading.contrast) + '°C' : '暂无现场热读数']]))] : []),
      section(null, link('核对原始信号与研判依据', 'intel.html' + (picked ? '?spot=' + picked.id : '')), latest),
    ];
  }

  const renderers = { fire: fireInspector, drone: droneInspector, forecast: forecastInspector, response: responseInspector, intel: intelInspector };

  // 三张图表复用固定画布，切换视图时仅替换数据和标题。
  const chartCanvas = [['#ad5c43', '#e8ba9c'], ['#4a796c', '#c4ddd1'], ['#647883', '#d0dde1']].map(colors => {
    const article = node('article', undefined, 'station-chart');
    const title = node('div', undefined, 'chart-title');
    const heading = node('h3');
    const value = node('strong');
    const canvas = node('canvas');
    title.append(heading, value);
    article.append(title, canvas);
    el('chart-grid').append(article);
    return { heading, value, canvas, ctx: canvas.getContext('2d'), colors };
  });

  // 按当前工作模式整理由同一时刻导出的图表数据、范围和时间位置。
  function plotData() {
    if (mode === 'fire') {
      const progress = (minute - startTime) / (endTime - startTime);
      const area = areaThrough(minute);
      const increase = area - areaThrough(Math.max(startTime, minute - 60));
      const totals = Array.from({ length: (endTime - startTime) / 60 + 1 }, (_, i) => areaThrough(startTime + i * 60));
      const ticks = ['08:00', '15:00', '22:00'];
      return [
        ['累计过火面积', format(area) + ' 公顷', totals, progress, ticks, 'timeline'],
        ['近一小时新增面积', '+' + format(increase) + ' 公顷',
          totals.map((value, i) => i ? value - totals[i - 1] : 0), progress, ticks, 'timeline'],
        customGrid ? ['火点东西向地形剖面', format(heightAt(...report.point)) + ' m',
          Array.from({ length: 21 }, (_, i) => heightAt(report.point[0] + (i - 10) * 8, report.point[1])),
          .5, ['西侧', '火点', '东侧']] :
          ['观测路径高程', '模拟剖面', profile, current.elapsed / (baseTime - startTime), ['起火点', '', '16:00 火线']],
      ];
    }
    if (mode === 'drone') {
      const active = flightStates.get(selectedAircraft);
      const telemetry = active ? Array.from({ length: 11 }, (_, i) =>
        flightAt(active.flight, Math.max(active.flight.start, minute - (10 - i) * 2), unitScale)) : [null];
      const maximum = index => Math.max(0, ...aircraftDetections(index).map(item => item.peak));
      const peak = maximum(current.scan);
      return [
        ['离地高度', active ? Math.round(active.lift) + ' m' : '—', telemetry.map(item => item?.lift ?? 0), active ? 1 : null, ['−20 分钟', '', '当前']],
        ['地速', active ? Math.round(active.speed) + ' km/h' : '—', telemetry.map(item => item?.speed ?? 0), active ? 1 : null, ['−20 分钟', '', '当前']],
        ['归档热点峰值', peak ? Math.round(peak) + '°C' : '—', surveyData.map((_, i) => maximum(i)),
          current.scan < 0 || !peak ? null : current.scan / (surveyData.length - 1), ['14:20', '', '16:12']],
      ];
    }
    if (mode === 'forecast') {
      const result = getForecast();
      const at = (field, time) => areaAt(field, time, grid.cellHectares);
      const span = endTime - modelStart;
      const steps = Math.ceil(span / 30);
      const ranges = Array.from({ length: steps + 1 }, (_, i) => result.arrivals.map(field => at(field, i * span / steps)));
      const totals = result.arrivals.map(field => at(field, current.lead));
      const progress = current.lead / span;
      const ticks = [clock(modelStart), clock(modelStart + span / 2), clock(endTime)];
      return [
        ['所选情景新增面积', format(totals[0]) + ' 公顷', ranges.map(row => row[0]), progress, ticks],
        ['多天气情景上限', format(Math.max(...totals)) + ' 公顷', ranges.map(row => Math.max(...row)), progress, ticks],
        ['多天气情景下限', format(Math.min(...totals)) + ' 公顷', ranges.map(row => Math.min(...row)), progress, ticks],
      ];
    }
    if (mode === 'response') {
      const states = sectors.map(resourceState);
      return [
        ['分区行动完成', '当前记录', states.map(state => state.complete), null, ['北部林区', '石桥村', '青溪镇'], 'bars'],
        ['分区待补资源', '当前记录', states.map(state => state.pending.length), null, ['北部林区', '石桥村', '青溪镇'], 'bars'],
        ['分区受阻行动', '当前记录', states.map(state => state.tasks.filter(task => operationStatus(task) === 'blocked').length),
          null, ['北部林区', '石桥村', '青溪镇'], 'bars'],
      ];
    }
    const reports = times.map(time => fuse(time));
    const fullRange = toMinutes(times.at(-1)) - toMinutes(times[0]);
    const index = clamp((minute - toMinutes(times[0])) / fullRange, 0, 1);
    return [
      ['纳入情报信号', current.intel.records.length + ' 条', reports.map(report => report.records.length), index, ['15:35', '16:00', '16:26']],
      ['可定位热点', current.intel.alerts.length + ' 处', reports.map(report => report.alerts.length), index, ['15:35', '16:00', '16:26']],
      ['优先复核热点', current.intel.alerts.filter(item => item.rating === 'priority').length + ' 处',
        reports.map(report => report.alerts.filter(item => item.rating === 'priority').length), index, ['15:35', '16:00', '16:26']],
    ];
  }

  // 适配画布尺寸，绘制趋势或分区柱形，并标出当前播放位置。
  function renderChart(chart, data) {
    const [title, value, values, progress, ticks, style] = data;
    const { canvas, ctx, colors: [ink, fill] } = chart;
    chart.heading.textContent = title;
    chart.value.textContent = value;
    canvas.setAttribute('aria-label', title + '，' + value);
    canvas.setAttribute('role', 'img');
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const device = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * device);
    canvas.height = Math.round(height * device);
    ctx.setTransform(device, 0, 0, device, 0, 0);
    const left = 8;
    const right = width - 8;
    const top = 6;
    const bottom = height - 16;
    const plotWidth = right - left;
    const plotHeight = bottom - top;
    const max = Math.max(1, ...values) * 1.12;
    const pos = index => left + index * plotWidth / Math.max(1, values.length - 1);
    const elevation = value => bottom - value / max * plotHeight;
    const valueAt = index => values[Math.floor(index)] + (values[Math.ceil(index)] - values[Math.floor(index)]) * (index % 1);
    ctx.strokeStyle = '#d6ded9';
    ctx.lineWidth = 1;
    for (let i = 0; i < 3; i += 1) {
      const y = top + i * plotHeight / 2;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }

    if (style === 'bars') {
      const evenly = plotWidth / values.length;
      values.forEach((entry, i) => {
        const y = elevation(entry);
        ctx.fillStyle = fill;
        ctx.fillRect(left + i * evenly + evenly * .20, y, evenly * .60, bottom - y);
        ctx.strokeStyle = ink;
        if (entry) {
          ctx.beginPath();
          ctx.moveTo(left + (i + .20) * evenly, y);
          ctx.lineTo(left + (i + .80) * evenly, y);
          ctx.stroke();
        }
      });
    } else {
      const area = new Path2D();
      const line = new Path2D();
      const predictedLine = new Path2D();
      const split = style === 'timeline' ? (modelStart - startTime) / 60 : values.length - 1;
      const splitY = elevation(valueAt(split));
      area.moveTo(left, bottom);
      predictedLine.moveTo(pos(split), splitY);
      values.forEach((value, i) => {
        area.lineTo(pos(i), elevation(value));
        if (i === 0) line.moveTo(pos(i), elevation(value));
        else if (i <= split) line.lineTo(pos(i), elevation(value));
        if (i > split) predictedLine.lineTo(pos(i), elevation(value));
      });
      line.lineTo(pos(split), splitY);
      area.lineTo(right, bottom);
      area.closePath();
      const gradient = ctx.createLinearGradient(0, top, 0, bottom);
      gradient.addColorStop(0, fill);
      gradient.addColorStop(1, fill + '31');
      ctx.fillStyle = gradient;
      ctx.fill(area);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.65;
      ctx.stroke(line);
      if (style === 'timeline') {
        ctx.setLineDash([4, 3]);
        ctx.stroke(predictedLine);
        ctx.setLineDash([]);
      }
      if (progress !== null) {
        const cursor = left + progress * plotWidth;
        const ix = progress * (values.length - 1);
        const y = elevation(valueAt(ix));
        ctx.beginPath();
        ctx.moveTo(cursor, top);
        ctx.lineTo(cursor, bottom);
        ctx.strokeStyle = '#70827c';
        ctx.setLineDash([2, 2]);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(cursor, y, 3, 0, Math.PI * 2);
        ctx.fillStyle = ink;
        ctx.fill();
      }
    }

    ctx.fillStyle = '#596c68';
    ctx.font = '10px system-ui,sans-serif';
    ctx.textBaseline = 'middle';
    ticks.forEach((label, i) => {
      ctx.textAlign = i === 0 ? 'left' : i === ticks.length - 1 ? 'right' : 'center';
      ctx.fillText(label, left + i * plotWidth / (ticks.length - 1), height - 6);
    });
  }

  let chartData;
  // 刷新当前工作模式的三张图表。
  function renderCharts() {
    if (!chartData) return;
    chartCanvas.forEach((chart, index) => renderChart(chart, chartData[index]));
  }

  // 同步地图画面、飞行器与标签。小数分钟更新可跳过低频变化的界面控件。
  function drawScene(updateControls = true) {
    const followed = mode === 'drone' && followingAircraft && flightStates.get(selectedAircraft);
    if (followed) [view.x, view.y] = followed.point;
    if (renderer) {
      const showUnits = layers.units && opacity.units > 0 && mode !== 'intel';
      renderer.setUnits(
        showUnits ? flightStates.values() : [],
        showUnits ? groundStates.values() : [],
        opacity.units,
      );
      renderer.render();
    } else flatScene();
    drawRoutes();
    updatePositions();
    if (!updateControls) return;
    const windOpacity = opacity.wind * (view.overhead && view.zoom <= .25 ? .25 : 1);
    renderer?.setWind(current.wind, layers.wind ? windOpacity : 0, !reduceMotion.matches);
    renderer?.setCoverage(airports, selectedAirport, layers.coverage ? opacity.coverage : 0);
    renderer?.setCorridorRoads(corridorRoads, corridorOpacity());
    el('north-needle').style.transform = 'rotate(' + (view.overhead ? 0 : view.angle * 180 / Math.PI) + 'deg)';
    windButton.querySelector('.wind-bearing').style.transform = 'rotate(' +
      (current.wind.direction + (view.overhead ? 0 : view.angle * 180 / Math.PI)) + 'deg)';
    el('mode-2d').setAttribute('aria-pressed', view.overhead);
    el('mode-3d').setAttribute('aria-pressed', !view.overhead);
    el('zoom-out').disabled = view.zoom <= minimumZoom;
    el('zoom-in').disabled = view.zoom >= maximumZoom;
    el('scene-help').textContent = view.overhead ? '拖动平移 · 滚轮缩放' : '左键旋转 · 右键平移 · 滚轮缩放';
  }

  // 显示回放时刻、推演基线和当前时间窗，并允许定位到基线。
  function updateTimeButtons() {
    const stamp = clock(minute);
    const prediction = inPrediction();
    slider.value = minute;
    slider.setAttribute('aria-valuetext', stamp + (prediction ? '，情景时段' : '，观测回放'));
    slider.style.setProperty('--forecast-start', (modelStart - startTime) / (endTime - startTime) * 100 + '%');
    document.querySelectorAll('.timeline-labels span').forEach((tick, i) =>
      tick.classList.toggle('baseline-label', modelStart === startTime + i * 120));
    el('scene-time').textContent = stamp;
    el('dock-time').textContent = '12月2日 ' + stamp;
    el('time-prev').disabled = minute === startTime;
    el('time-next').disabled = minute === endTime;
    const baseline = el('baseline-time');
    baseline.textContent = modelStart < baseTime ? '推演起点' : '观测基线';
    baseline.title = '跳到 ' + clock(modelStart);
    baseline.disabled = minute === modelStart;
    updatePlayButton(player.playing);
    const phase = el('time-status');
    phase.hidden = mode === 'intel';
    if (!phase.hidden) {
      phase.textContent = minute === endTime ? '22:00 预测窗口结束 · 控制状态待核实' :
        prediction ? '模拟预测 · 由 ' + clock(modelStart) + ' 火场推演至 22:00' :
          clock(modelStart) + (modelStart < baseTime ? ' 为调整后的推演起点' : ' 为最后一笔模拟观测 · 随后接续预测');
    }
  }

  // 同步风场读数与控制面板。输入滑动中保留正在调整的值。
  function updateWind() {
    const { wind } = current;
    windButton.hidden = !layers.wind;
    if (!layers.wind) setWindControls(false);
    const activeEdit = minute >= modelStart ? windHistory.findLast(item => item.minute <= current.lead) : null;
    el('map-wind-source').textContent = minute < modelStart ? '演练风况' : activeEdit ? '手动风况' : '预测风况';
    el('map-wind-value').textContent = wind.speed ? format(wind.speed) + ' km/h · 吹向' + windName(wind.direction) : '0 km/h · 静风';
    if (windControls.hidden) return;
    if (!editingWind) {
      windSpeed.value = Math.round(wind.speed);
      windDirection.value = Math.round(wind.direction) % 360;
    }
    el('scene-speed-value').textContent = windSpeed.value + ' km/h';
    el('scene-direction-value').textContent = windDirection.value + '° ' + windName(Number(windDirection.value));
    el('wind-effective').textContent = minute >= endTime ? '请回到 22:00 之前调整预测风况。' :
      activeEdit ? '当前手动风况自 ' + clock(modelStart + activeEdit.minute) + ' 生效' :
        '调整将从 ' + clock(minute) + ' 起影响后续火线';
    windSpeed.disabled = windDirection.disabled = minute >= endTime && !editingWind;
    el('wind-reset').disabled = !editedWeather;
  }

  // 切换风场面板，并保持按钮的可访问性状态一致。
  function setWindControls(open) {
    windControls.hidden = !open;
    windButton.setAttribute('aria-expanded', open);
    if (open) updateWind();
  }

  // 整分钟或交互状态变化时重新生成快照、侧栏、地图要素和图表。
  function render() {
    renderedMinute = Math.floor(minute);
    sensorFrame = undefined;
    current = snapshot();
    sampleOperations();
    updateScenarioControls();
    const info = modes[mode];
    el('scene-mode').textContent = mode === 'fire' && inPrediction() ? '蔓延预测' : info.label;
    el('inspector-title').textContent = info.title;
    el('inspector-status').textContent = mode === 'fire' && inPrediction() ? '模拟推演' : info.status;
    inspector.replaceChildren(...renderers[mode]());
    airportButtons.forEach(button => button.setAttribute('aria-pressed', button.dataset.airport === selectedAirport));
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', button.dataset.mode === mode));
    updateTimeButtons();
    updateWind();
    updateOverlay();
    updateMarks();
    updateCamera();
    paintMonitor();
    updateLegend();
    chartData = plotData();
    drawScene();
    renderCharts();
  }

  // 整分和关键状态变更触发全量刷新。分钟内只更新连续的火线、航迹和可见机载画面。
  function setTime(value, forceRender = false) {
    const previousPhase = inPrediction();
    minute = clamp(value, startTime, endTime);
    const phaseChanged = minute >= modelStart && current.wind !== weatherAt(getForecast().phases, minute - modelStart);
    if (forceRender || renderedMinute !== Math.floor(minute) || previousPhase !== inPrediction() || phaseChanged) {
      render();
      return;
    }
    slider.value = minute;
    current.elapsed = observedTime() - startTime;
    current.lead = Math.max(0, minute - modelStart);
    if (mode !== 'intel' || el('fleet-monitor').open) {
      sampleOperations();
      if (mode !== 'intel') {
        updateOverlay();
        drawScene(false);
      }
      paintCamera();
      paintMonitor();
    }
  }

  // 主动定位会刷新状态。正在播放时以新的时刻重建计时锚点。
  function seekTime(value) {
    setTime(value, true);
    if (!player.playing) return;
    if (minute >= endTime) player.pause();
    else playFromCurrentTime();
  }

  // 同步主时间轴和多画面窗口的按钮图标及播报标签。
  function updatePlayButton(playing) {
    const label = playing ? '暂停时间轴' : minute === endTime ? '从 08:00 重播' : '播放时间轴';
    el('time-play').setAttribute('aria-label', label);
    el('time-play').title = label;
    el('play-glyph').setAttribute('href', playing ? '#pause-icon' : '#play-icon');
    el('monitor-play').setAttribute('aria-label', label);
    el('monitor-play').title = label;
    el('monitor-play').querySelector('use').setAttribute('href', playing ? '#pause-icon' : '#play-icon');
  }

  const player = minutePlayback.create({
    onTime: setTime,
    onState: updatePlayButton,
  });

  // 以当前时刻和用户选择的速率启动播放，统一在演练末尾停下。
  function playFromCurrentTime() {
    player.play(minute, endTime, Number(el('time-speed').value));
  }

  // 切换工作视图并清除与原视图绑定的聚焦状态。
  function chooseMode(name) {
    if (name === mode) return;
    mode = name;
    followingAircraft = false;
    siteSelection = null;
    cameraExpanded = false;
    render();
  }

  // 更新相机视距的比例。三维模式由渲染器使用 Cesium 执行实际缩放。
  function changeZoom(amount) {
    cancelAnimationFrame(animation);
    view.zoom = clamp(view.zoom * amount, minimumZoom, maximumZoom);
    drawScene();
  }

  // 切换俯视与倾斜视角时补偿比例变化，尽量维持屏幕上相近的地面尺度。
  function setDimension(overhead) {
    if (!renderer && !overhead) return;
    cancelAnimationFrame(animation);
    const wasOverhead = view.overhead;
    if (overhead === wasOverhead) return;
    // Match the ground scale when crossing between orthographic and perspective views.
    view.zoom = clamp(view.zoom * (overhead ? .83 : 1 / .83), minimumZoom, maximumZoom);
    view.overhead = overhead;
    drawScene();
  }

  // 将连续指针移动合并到下一动画帧，避免一帧内重复重绘。
  function queueDraw() {
    if (!paintFrame) paintFrame = requestAnimationFrame(() => {
      paintFrame = 0;
      drawScene();
    });
  }

  // 平移、旋转和选点共用实际显示的画布。右键菜单仅在该地图交互区域内拦截。
  const interactionCanvas = renderer ? terrainCanvas : flatCanvas;
  scene.addEventListener('contextmenu', event => {
    if (event.target === interactionCanvas || markerHost.contains(event.target)) event.preventDefault();
  });
  // 保存拖动起点并捕获指针。地图标注模式的普通点击留给地表选点。
  interactionCanvas.onpointerdown = event => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    if (editTool && event.button === 0 && !event.shiftKey) return;
    cancelAnimationFrame(animation);
    drag = { x: event.clientX, y: event.clientY, id: event.pointerId, pan: event.shiftKey || event.button !== 0 || view.overhead };
    if (followingAircraft && drag.pan) {
      followingAircraft = false;
      render();
    }
    interactionCanvas.setPointerCapture(event.pointerId);
    interactionCanvas.classList.add('dragging');
  };
  // 平移时将像素位移转成地图坐标，旋转时更新偏航角和俯仰角。
  interactionCanvas.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (drag.pan) {
      const k = 1.55 / view.zoom;
      const a = view.overhead ? 0 : view.angle;
      view.x = clamp(view.x - (Math.cos(a) * dx + Math.sin(a) * dy) * k, mapWest - panMargin, mapEast + panMargin);
      view.y = clamp(view.y + (Math.sin(a) * dx - Math.cos(a) * dy) * k, mapNorth - panMargin, mapSouth + panMargin);
    } else {
      view.angle -= dx * .006;
      view.pitch = clamp(view.pitch + dy * .005, .21, 1.28);
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    queueDraw();
  };
  interactionCanvas.onlostpointercapture = () => {
    drag = null;
    interactionCanvas.classList.remove('dragging');
  };
  interactionCanvas.onclick = event => {
    if (editTool && !event.shiftKey) pickScenarioPoint(event.clientX, event.clientY);
  };
  interactionCanvas.addEventListener('wheel', event => {
    if (event.ctrlKey) return;
    event.preventDefault();
    changeZoom(Math.exp(-event.deltaY * .0016));
  }, { passive: false });
  // 方向键移动或旋转视图，标注模式下回车可选地图中心。
  interactionCanvas.onkeydown = event => {
    if (editTool && event.key === 'Enter') {
      event.preventDefault();
      const bounds = interactionCanvas.getBoundingClientRect();
      pickScenarioPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      return;
    }
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!nudge) return;
    event.preventDefault();
    if (view.overhead || event.shiftKey) {
      view.x = clamp(view.x + nudge[0] * 24 / view.zoom, mapWest - panMargin, mapEast + panMargin);
      view.y = clamp(view.y + nudge[1] * 24 / view.zoom, mapNorth - panMargin, mapSouth + panMargin);
    } else {
      view.angle += nudge[0] * .10;
      view.pitch = clamp(view.pitch + nudge[1] * .09, .21, 1.28);
    }
    drawScene();
  };

  document.querySelectorAll('[data-mode]').forEach(button => { button.onclick = () => chooseMode(button.dataset.mode); });
  document.querySelectorAll('[data-camera]').forEach(button => { button.onclick = () => setSensor(button.dataset.camera); });
  document.querySelectorAll('[data-grid]').forEach(button => { button.onclick = () => layoutMonitor(Number(button.dataset.grid)); });
  el('open-monitor').onclick = openMonitor;
  el('monitor-close').onclick = () => el('fleet-monitor').close();
  el('monitor-play').onclick = () => el('time-play').click();
  el('monitor-sensor').onclick = () => setSensor(aircraftImage === 'terrain' ? 'thermal' : 'terrain');
  el('close-camera').onclick = () => {
    showCamera = false;
    cameraExpanded = false;
    render();
    inspector.querySelector('.inspect-action')?.focus();
  };
  el('expand-camera').onclick = () => { cameraExpanded = !cameraExpanded; updateCamera(); };
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && editTool) setEditTool(undefined);
    if (event.key === 'Escape' && cameraExpanded) {
      cameraExpanded = false;
      updateCamera();
      el('expand-camera').focus();
    }
  });
  el('mode-2d').onclick = () => setDimension(true);
  el('mode-3d').onclick = () => setDimension(false);
  el('zoom-in').onclick = () => changeZoom(1.27);
  el('zoom-out').onclick = () => changeZoom(1 / 1.27);
  el('orient-north').onclick = () => { view.angle = 0; drawScene(); };
  el('reset-view').onclick = () => {
    cancelAnimationFrame(animation);
    Object.assign(view, defaultView, { overhead: view.overhead });
    setLocation('forest');
    drawScene();
  };
  // 维持区域快捷按钮的选中状态，并在切换至固定区域时退出跟随机型。
  function setLocation(location) {
    if (followingAircraft) {
      followingAircraft = false;
      render();
    }
    for (const viewName of ['forest', 'city', 'region']) {
      el('linfen-' + viewName).setAttribute('aria-pressed', viewName === location);
    }
  }

  // 按地图视窗宽高比决定显示范围，使整个目标矩形进入可视区。
  function focusBounds(west, north, east, south) {
    const aspect = scene.clientWidth / scene.clientHeight;
    const requiredHeight = Math.max(south - north, (east - west) / aspect);
    const overviewScale = renderer ? 620 : Math.min(world.height, world.width / aspect);
    focus([(west + east) / 2, (north + south) / 2], Math.max(minimumZoom, overviewScale / (requiredHeight * 1.12)));
  }
  el('linfen-forest').onclick = () => {
    setLocation('forest');
    setDimension(defaultView.overhead);
    focus([defaultView.x, defaultView.y], defaultView.zoom);
  };
  el('linfen-city').onclick = () => {
    setLocation('city');
    focus(cityPoint, .85);
  };
  el('linfen-region').onclick = () => {
    setLocation('region');
    setDimension(true);
    focusBounds(mapWest, mapNorth, mapEast, mapSouth);
  };
  el('airport-overview').onclick = () => {
    showCamera = false;
    cameraExpanded = false;
    followingAircraft = false;
    const coverage = document.querySelector('[data-layer="coverage"]');
    if (!coverage.checked) coverage.click();
    else render();
    setLocation('forest');
    if (renderer) setDimension(true);
    const ranges = airports.map(airport => ({ point: airport.point, span: airport.radius * 1000 / unitScale }));
    const west = Math.min(...ranges.map(({ point, span }) => point[0] - span));
    const east = Math.max(...ranges.map(({ point, span }) => point[0] + span));
    const north = Math.min(...ranges.map(({ point, span }) => point[1] - span));
    const south = Math.max(...ranges.map(({ point, span }) => point[1] + span));
    focusBounds(west, north, east, south);
    document.querySelector('.airfield-drawer').open = true;
  };
  const airportButtons = airports.map(airport => {
    const button = node('button', undefined, 'airport-card');
    button.type = 'button';
    button.dataset.airport = airport.id;
    button.style.setProperty('--radius-ink', airport.radius === 8 ? '#427d6d' : '#6a6193');
    button.append(node('strong', airport.id + ' ' + airport.name), node('span', airport.radius + ' km'));
    button.onclick = () => selectAirport(airport);
    el('airport-list').append(button);
    return button;
  });
  // 同一组时间轴回调服务拖动、快捷步进、多画面播放和演练编辑。
  bindSlider(slider, seekTime);
  el('time-prev').onclick = () => seekTime(minute - 1);
  el('time-next').onclick = () => seekTime(minute + 1);
  el('time-play').onclick = () => {
    if (player.playing) player.pause();
    else {
      if (minute === endTime) setTime(startTime, true);
      playFromCurrentTime();
    }
  };
  el('time-speed').onchange = () => { if (player.playing) playFromCurrentTime(); };
  for (const button of document.querySelectorAll('[data-scenario-tool]')) {
    button.onclick = () => setEditTool(editTool === button.dataset.scenarioTool ? undefined : button.dataset.scenarioTool);
  }
  el('scenario-finish').onclick = () => {
    if (editTool === 'break' && draft.length >= 2) addBarrier({ type: 'break', points: draft });
  };
  el('scenario-cancel').onclick = () => setEditTool(undefined);
  el('scenario-undo').onclick = () => {
    if (!barriers.length) return;
    barriers.pop();
    rebuildBarriers();
    render();
    feedback('已撤销最近一次地表标注。');
  };
  el('scenario-reset').onclick = () => loadIncident();
  el('dispatch-aircraft').onchange = updateScenarioControls;
  el('dispatch-send').onclick = dispatchAircraft;
  el('baseline-time').onclick = () => seekTime(modelStart);
  windButton.onclick = () => setWindControls(windControls.hidden);
  for (const input of [windSpeed, windDirection]) {
    input.oninput = editWind;
    input.onchange = () => { editingWind = undefined; updateWind(); };
  }
  el('wind-reset').onclick = () => { resetWind(); render(); };
  scene.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !windControls.hidden) {
      setWindControls(false);
      windButton.focus();
    }
  });
  reduceMotion.addEventListener('change', () => drawScene());
  layerSettings.forEach(([key, label, color]) => {
    const row = node('div', undefined, 'station-layer');
    const option = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = layers[key];
    input.style.accentColor = color;
    input.dataset.layer = key;
    const strength = node('input');
    strength.type = 'range';
    strength.min = 0;
    strength.max = 100;
    strength.value = 100;
    strength.setAttribute('aria-label', label + '不透明度');
    strength.oninput = () => {
      opacity[key] = Number(strength.value) / 100;
      updateOverlay();
      drawScene();
    };
    input.onchange = () => {
      layers[key] = input.checked;
      strength.disabled = !input.checked;
      render();
    };
    option.append(input, node('span', label));
    row.append(option, strength);
    el('station-layers').append(row);
  });

  // 读取响应看板共享的浏览器本地数据，读取失败时使用内置示例。
  function loadResources() {
    try { responseBoard = readBoard() ?? initialBoard(); } catch { responseBoard = initialBoard(); }
    if (mode === 'response' && current) render();
  }

  window.addEventListener('storage', event => { if (event.key === storageKey) loadResources(); });
  window.addEventListener('pageshow', loadResources);
  new ResizeObserver(() => {
    if (!current) return;
    drawScene();
    renderCharts();
  }).observe(scene);

  // 启动后启用实际可用的地图画布，再渲染首屏并撤下加载层。
  terrainCanvas.hidden = !renderer;
  flatCanvas.hidden = Boolean(renderer);
  el('cesium-base').hidden = !renderer;
  el('linfen-views').hidden = !renderer;
  if (!renderer) {
    flatCanvas.tabIndex = 0;
    el('mode-3d').disabled = true;
    el('mode-3d').title = location.protocol === 'file:' ? '请使用本地 HTTP 打开三维地图' : '当前浏览器无法启用三维地图';
  }
  el('geo-status').textContent = renderer ? '高程夸张 ' + renderer.verticalExaggeration + '×' : geography ?
    (location.protocol === 'file:' ? '临汾卫星预览 · 本地 HTTP 可启用 3D' : '临汾卫星预览 · 3D 不可用') :
    '地理底图加载失败';
  scene.dataset.renderer = renderer ? 'cesium-three' : 'canvas2d';
  if (renderer) scene.dataset.verticalExaggeration = renderer.verticalExaggeration;
  loadResources();
  render();
  el('scene-loader').hidden = true;
})();
