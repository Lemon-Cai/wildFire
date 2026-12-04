// 独立蔓延试算页面。把天气输入交给共享模型，并绘制不同推演时刻的火场。
(async () => {
  'use strict';

  const [geography, spreadReady] = await Promise.all([linfenGeography.ready, spreadWasm.load()]);
  if (!spreadReady) return;

  const { world, makeTerrain, riverX } = terrainSource;
  const { regions, polygon, perimeter } = fireData;
  const { initialize, project, scenarios, eastWindShift, weatherAt, areaAt, traceExtent, withObservation,
    observationPaths, scoreObservation } = spreadModel;
  const { formatClock, bindSlider } = minutePlayback;
  const byId = id => document.getElementById(id);
  const canvas = byId('projection');
  const context = canvas.getContext('2d');
  // 初次打开时使用演练边界，导入观测后按确认过火格显示。
  const exercisePerimeter = perimeter(8);
  let initialPerimeter = exercisePerimeter;
  let outsidePerimeter;
  const regionPaths = regions.map(region => polygon(region.points));
  const fuelSelect = byId('fuel-source');
  const models = new Map();
  if (!geography?.landCoverAt) {
    fuelSelect.options[0].disabled = true;
    fuelSelect.value = 'exercise';
  }
  function baseModel() {
    if (!models.has(fuelSelect.value)) models.set(fuelSelect.value, initialize(context, fuelSelect.value));
    return models.get(fuelSelect.value);
  }
  let model = baseModel();
  let observationTime = null;
  const localClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const localDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function atTime(minutes) {
    return observationTime === null ? formatClock(16 * 60 + Math.floor(minutes)) :
      localClock.format(observationTime + Math.floor(minutes) * 60_000);
  }
  function forecastEta(minutes) {
    const rounded = Math.ceil(minutes);
    const time = atTime(rounded);
    if (observationTime === null || time >= atTime(0)) return time;
    return localDate.format(observationTime + rounded * 60_000);
  }
  const terrain = makeTerrain();
  const lead = byId('lead');
  const play = byId('projection-play');
  const showEnvelope = byId('show-envelope');
  const windShift = byId('wind-shift');
  const scenarioButtons = [...document.querySelectorAll('[data-scenario]')];
  const parameters = {
    direction: byId('wind-direction'),
    speed: byId('wind-speed'),
    humidity: byId('humidity'),
    temp: byId('air-temp'),
  };
  let projection;
  let renderedMinute;
  let pending = 0;

  // 根据文字尺寸绘制 Canvas 地图标签。
  function label(text, x, y, color = '#f0e4d5') {
    context.font = '650 14px "PingFang SC", "Microsoft YaHei", sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const width = context.measureText(text).width + 18;
    context.beginPath();
    context.roundRect(x - width / 2, y - 13, width, 26, 4);
    context.fillStyle = '#141a19ee';
    context.fill();
    context.fillStyle = color;
    context.fillText(text, x, y + 1);
  }

  // 用当前推演风况绘制风矢量，并在同一画布上标注风速。
  function drawWeatherVector(weather) {
    context.save();
    context.translate(982, 116);
    context.rotate((weather.direction - 90) * Math.PI / 180);
    context.beginPath();
    context.moveTo(-30, 0);
    context.lineTo(30, 0);
    context.moveTo(21, -8);
    context.lineTo(30, 0);
    context.lineTo(21, 8);
    context.strokeStyle = '#d5e5ed';
    context.lineWidth = 2.3;
    context.stroke();
    context.restore();
    label('风速 ' + weather.speed + ' km/h', 982, 150, '#d5e5ed');
  }

  // 把可连续取样的模型等时线按指定填色和描边绘制。
  function drawExtent(field, minutes, fill, outline, dashed) {
    const { interior, border } = traceExtent(field, minutes);
    context.fillStyle = fill;
    context.fill(interior);
    context.strokeStyle = outline;
    context.lineWidth = 1.9;
    context.setLineDash(dashed ? [3, 3] : []);
    context.stroke(border);
    context.setLineDash([]);
  }

  // 在同一地形上叠加观测边界、推演范围及关注区。
  function drawMap(minutes) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    const physicalWidth = Math.round(width * ratio);
    const physicalHeight = Math.round(height * ratio);
    if (!width || !height) return;
    if (canvas.width !== physicalWidth || canvas.height !== physicalHeight) {
      canvas.width = physicalWidth;
      canvas.height = physicalHeight;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const scale = Math.max(width / world.width, height / world.height);
    if (width < 590) {
      // Keep the intervention areas visible on narrow screens.
      context.scale(width / 960, height / world.height);
      context.translate(-170, 0);
    } else {
      context.translate((width - world.width * scale) / 2, (height - world.height * scale) / 2);
      context.scale(scale, scale);
    }
    context.drawImage(terrain, 0, 0);
    context.fillStyle = '#141c2055';
    context.fillRect(0, 0, world.width, world.height);
    if (minutes > 0) {
      context.save();
      context.clip(outsidePerimeter, 'evenodd');
      if (showEnvelope.checked) drawExtent(projection.earliest, minutes, '#87c6ce39', '#a2d9db', true);
      drawExtent(projection.arrivals[0], minutes, '#f4b34772', '#ffd483', false);
      context.restore();
    }
    context.fillStyle = '#f467418a';
    context.strokeStyle = '#ff926d';
    context.lineWidth = 2;
    context.fill(initialPerimeter);
    context.stroke(initialPerimeter);
    regionPaths.forEach((path, index) => {
      context.strokeStyle = '#e0d5ad9a';
      context.lineWidth = 1.2;
      context.setLineDash([5, 4]);
      context.stroke(path);
      context.setLineDash([]);
      label(regions[index].name, regions[index].x, regions[index].y, '#eee0b5');
    });
    if (observationTime === null) label('16:00 观测火场', 547, 375, '#ffd0ba');
    if (!terrainSource.geography) label('清水河', riverX(448) - 42, 448, '#b0c9d2');
    drawWeatherVector(weatherAt(projection.phases, minutes));
  }

  // 用滑杆的相对分钟统一更新预测地图、面积和区域时间摘要。
  function render() {
    if (!projection) return;
    const minutes = Number(lead.value);
    renderedMinute = Math.floor(minutes);
    const time = atTime(minutes);
    const leadText = renderedMinute < 60 ? '+' + renderedMinute + ' 分钟' :
      '+' + Math.floor(renderedMinute / 60) + ' 小时' + (renderedMinute % 60 ? ' ' + renderedMinute % 60 + ' 分钟' : '');
    byId('map-time').textContent = time;
    byId('impact-time').textContent = time;
    const activeWeather = weatherAt(projection.phases, minutes);
    const direction = parameters.direction.querySelector('option[value="' + activeWeather.direction + '"]').textContent;
    byId('active-weather').textContent = time + ' 风吹向' + direction + '，' + activeWeather.speed + ' km/h';
    byId('lead-label').textContent = leadText;
    lead.setAttribute('aria-valuetext', time + '，' + leadText);
    lead.style.setProperty('--lead-progress', minutes / 360 * 100 + '%');
    const areas = projection.arrivals.map(field => areaAt(field, minutes, model.cellHectares));
    const format = value => value.toLocaleString('zh-CN');
    byId('projected-area').firstChild.textContent = format(areas[0]) + ' ';
    byId('area-range').textContent = showEnvelope.checked && minutes > 0 ?
      '情景范围\n' + format(Math.min(...areas)) + '–' + format(Math.max(...areas)) + ' 公顷' : '';
    byId('envelope-legend').hidden = !showEnvelope.checked;
    [...byId('zone-impact').children].forEach((row, index) => {
      const { nominal, earliest } = projection.zones[index];
      const estimate = showEnvelope.checked ? earliest : nominal;
      const match = estimate === 0 ? '基准时刻已触及' : Number.isFinite(estimate) ? forecastEta(estimate) : '6 小时内未触及';
      const target = row.lastElementChild;
      target.textContent = match;
      target.classList.toggle('zone-reached', estimate <= minutes);
      target.title = Number.isFinite(nominal) && nominal > 0 ? '所选情景预计 ' + forecastEta(nominal) : '';
    });
    canvas.setAttribute('aria-label', time + ' 模拟火势预测，预计新增 ' + areas[0] + ' 公顷');
    drawMap(minutes);
  }

  // 把表单输入转成模型参数，并按开关加入预设转风时段。
  function currentWeather() {
    const weather = Object.fromEntries(Object.entries(parameters).map(([key, input]) => [key, Number(input.value)]));
    return { ...weather, changes: windShift.checked ? [eastWindShift] : [] };
  }

  // 即时显示表单的风向、风速和天气参数。
  function updateLabels() {
    const weather = currentWeather();
    byId('wind-value').textContent = weather.speed + ' km/h';
    byId('humidity-value').textContent = weather.humidity + '%';
    byId('temp-value').textContent = weather.temp + ' °C';
    scenarioButtons.forEach(button => {
      const preset = scenarios[button.dataset.scenario];
      const sameInputs = Object.keys(parameters).every(key => weather[key] === preset[key]);
      button.setAttribute('aria-pressed', sameInputs && windShift.checked === Boolean(preset.changes?.length));
    });
    return weather;
  }

  // 在参数改变后为五组情景生成新的到达场，再刷新当前视图。
  function recalculate() {
    pending = 0;
    const weather = currentWeather();
    projection = project(model, weather);
    initialPerimeter = model.observed ? traceExtent(projection.arrivals[0], 0).interior : exercisePerimeter;
    outsidePerimeter = new Path2D();
    outsidePerimeter.rect(0, 0, world.width, world.height);
    outsidePerimeter.addPath(initialPerimeter);
    const { mappedCells, size } = model.landscape;
    byId('fuel-status').textContent = mappedCells ?
      'WorldCover 覆盖 ' + (100 * mappedCells / size).toFixed(0) + '% 的传播网格，分类速率待实测标定。' :
      '当前使用演练燃料。';
    render();
  }

  // 把一帧内连续触发的表单事件合并成一次重算。
  function queueCalculation() {
    updateLabels();
    if (!pending) pending = requestAnimationFrame(recalculate);
  }

  // 将天气预设写回表单，让预设和手动输入走同一计算路径。
  function chooseScenario(name) {
    const preset = scenarios[name];
    Object.entries(parameters).forEach(([key, input]) => { input.value = preset[key]; });
    windShift.checked = Boolean(preset.changes?.length);
    queueCalculation();
  }

  scenarioButtons.forEach(button => {
    button.addEventListener('click', () => chooseScenario(button.dataset.scenario));
  });
  Object.values(parameters).forEach(input => input.addEventListener('input', queueCalculation));
  windShift.addEventListener('change', queueCalculation);
  byId('scenario-reset').onclick = () => chooseScenario('baseline');
  showEnvelope.onchange = render;

  // 共享分钟播放器推进预测前视时间，沿用计算好的到达场。
  const player = minutePlayback.create({
    onTime(minutes) {
      lead.value = minutes;
      if (renderedMinute !== Math.floor(minutes)) render();
      else {
        lead.style.setProperty('--lead-progress', minutes / 360 * 100 + '%');
        drawMap(minutes);
      }
    },
    onState(active) {
      play.setAttribute('aria-label', active ? '暂停预测' : '播放预测');
      play.firstElementChild.firstElementChild.setAttribute('href', active ? '#icon-pause' : '#icon-play');
    },
  });
  play.onclick = () => {
    if (player.playing) {
      player.pause();
      return;
    }
    if (lead.value === lead.max) {
      lead.value = lead.min;
      render();
    }
    player.play(Number(lead.value), Number(lead.max));
  };
  bindSlider(lead, value => {
    player.pause();
    lead.value = value;
    render();
  });

  const observationForm = byId('observation-form');
  const observationFile = byId('observation-file');
  const observationStatus = byId('observation-status');
  const observationReset = byId('observation-reset');
  const observationTimeInput = byId('observation-time');
  observationForm.querySelector('button[type="submit"]').disabled = !geography;
  if (!geography) observationStatus.textContent = '地理数据加载后才能配准观测边界。';

  function updateOrigin() {
    byId('forecast-origin').textContent = observationTime === null ? '基于 12月2日 16:00 的模拟火场边界' :
      '基于 ' + localDate.format(observationTime) + ' 导入的观测边界';
    [...byId('forecast-ticks').children].forEach((tick, index) => { tick.textContent = atTime(index * 60); });
  }

  fuelSelect.onchange = () => {
    const next = baseModel();
    model = model.observed ? { ...next, seeds: model.seeds, observed: true, calibration: model.calibration } : next;
    observationStatus.textContent = model.observed ? '燃料已切换，已确认过火范围已用于重算。' : '';
    queueCalculation();
  };

  observationForm.onsubmit = async event => {
    event.preventDefault();
    const submit = observationForm.querySelector('button[type="submit"]');
    const file = observationFile.files[0];
    const time = Date.parse(observationTimeInput.value + '+08:00');
    if (!file || !geography || !Number.isFinite(time)) return;
    submit.disabled = true;
    observationReset.disabled = true;
    try {
      if (observationTime !== null && time <= observationTime) throw new RangeError('新观测时间必须晚于当前起算时间。');
      const perimeters = observationPaths(JSON.parse(await file.text()), geography.toPlane);
      const next = withObservation(model, context, perimeters);
      let message = '已使用观测火场重新起算。';
      if (observationTime !== null) {
        const minutes = (time - observationTime) / 60_000;
        if (minutes <= Number(lead.max)) {
          const field = project(model, currentWeather(), minutes).arrivals[0];
          const score = scoreObservation(field, next.seeds, minutes);
          const hectares = (score.predictedCount - score.observedCount) * model.cellHectares;
          message = score.iou === null ? '观测与回算均无新增过火格。' :
            '本次回算新增过火区 IoU ' + (score.iou * 100).toFixed(1) + '%，面积偏差 ' +
            (hectares > 0 ? '+' : '') + hectares.toFixed(1) + ' 公顷（预测减观测）。';
        } else {
          message = '两次观测相隔超过 6 小时，已使用新观测重新起算。';
        }
      }
      player.pause();
      model = next;
      observationTime = time;
      lead.value = 0;
      updateOrigin();
      observationStatus.textContent = message;
      observationFile.value = '';
      queueCalculation();
    } catch (error) {
      observationStatus.textContent = error instanceof SyntaxError ? '无法读取 GeoJSON，请检查文件格式。' : error.message;
    } finally {
      submit.disabled = false;
      observationReset.disabled = observationTime === null;
    }
  };

  observationReset.onclick = () => {
    player.pause();
    model = baseModel();
    observationTime = null;
    observationForm.reset();
    observationReset.disabled = true;
    observationStatus.textContent = '';
    lead.value = 120;
    updateOrigin();
    queueCalculation();
  };

  for (const region of regions) {
    const row = document.createElement('div');
    const name = document.createElement('span');
    name.textContent = region.name;
    row.append(name, document.createElement('span'));
    byId('zone-impact').append(row);
    const option = new Option(region.name, region.name);
    byId('dispatch-area').add(option);
  }

  // 独立页面的试算分配清单，用于记录该页中机组与区域的演练任务。
  const fleet = [
    { id: 'FL–01', role: '观测机', assignment: null },
    { id: 'FL–02', role: '观测机', assignment: null },
    { id: 'FL–03', role: '观测机', assignment: null },
  ];
  const dispatchMessage = byId('dispatch-message');
  const addAssignment = byId('dispatch-add');

  // 重绘演练分配清单与剩余可用机组。
  function renderFleet() {
    const available = fleet.filter(aircraft => aircraft.assignment === null).length;
    addAssignment.disabled = available === 0;
    byId('fleet').replaceChildren(...fleet.map(aircraft => {
      const card = document.createElement('article');
      card.className = 'fleet-card';
      const heading = document.createElement('h3');
      heading.textContent = aircraft.id;
      const status = document.createElement('span');
      status.className = aircraft.assignment ? 'fleet-assigned' : 'fleet-ready';
      status.textContent = aircraft.assignment ? '推演待命' : '可分配';
      const description = document.createElement('p');
      description.textContent = aircraft.assignment ? aircraft.assignment.task + ' · ' + aircraft.assignment.area : aircraft.role;
      card.append(heading, status, description);
      if (aircraft.assignment) {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = '撤回';
        cancel.setAttribute('aria-label', '撤回 ' + aircraft.id + ' 的推演任务');
        cancel.onclick = () => {
          aircraft.assignment = null;
          renderFleet();
          dispatchMessage.textContent = aircraft.id + ' 的推演任务已撤回。';
          addAssignment.focus();
        };
        card.append(cancel);
      }
      return card;
    }));
  }

  byId('dispatch-form').onsubmit = event => {
    event.preventDefault();
    const aircraft = fleet.find(item => item.assignment === null);
    if (!aircraft) return;
    const task = byId('dispatch-task').value;
    const area = byId('dispatch-area').value;
    aircraft.assignment = { task, area };
    renderFleet();
    dispatchMessage.textContent = aircraft.id + ' 已分配至 ' + area + '，任务为' + task + '。';
  };

  updateLabels();
  recalculate();
  renderFleet();
  new ResizeObserver(render).observe(canvas);
})();
