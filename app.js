// 独立火势时间轴页面。管理观测样本发布、地图图层和连续的分钟回放。
(async () => {
  'use strict';

  await linfenGeography.ready;

  const { makeTerrain, world } = terrainSource;
  const { snapshots, regions, polygon, perimeter, perimeterAt, sampleAt } = fireData;
  const { formatClock, bindSlider } = minutePlayback;

  const keyEvents = new Map([
    [0, ['首次发现火点', '松岭西坡发现火点，初始面积约 42 公顷。']],
    [3, ['北部林区受到影响', '火场扩至 298 公顷，火线向东北偏东蔓延。']],
    [5, ['火线转向东北', '风速升至 21 km/h，石桥村周边林地受到影响。']],
    [8, ['火线逼近青溪镇外围', '受影响区域增至 3 处，面积较上一时刻增长 18.5%。']],
    [9, ['火线转向北部', '东北侧火线放缓，主要蔓延方向转向北。']],
    [12, ['火场扩张放缓', '风速降至 11 km/h，火场面积达 1,628 公顷。']],
  ]);

  const { mainRoad, ridgeRoad, eastRoad, trail } = fireData;

  const map = document.querySelector('#map');
  const panel = map.parentElement;
  const ctx = map.getContext('2d');
  const terrain = makeTerrain();
  const layers = { history: true, zones: true, direction: true, roads: true };
  const view = { width: 0, height: 0, dpr: 1, zoom: 1, x: 0, y: 0 };
  let drag;
  let latest = 8;
  let current = latest * 60;
  let following = true;
  let renderedMinute;

  // 独立回放以 08:00 为零点，将相对分钟转为钟点。
  function timeOf(minutes) {
    return formatClock(8 * 60 + minutes);
  }

  const perimeters = snapshots.map((_, index) => perimeter(index));
  const zonePaths = regions.map(region => polygon(region.points));

  // 在地图上按文字宽度绘制带边框的标注，锚点和地图使用同一坐标系。
  function roundedLabel(text, x, y, border, foreground, bg = '#191f20ee') {
    ctx.font = '600 13px "PingFang SC", "Microsoft YaHei", sans-serif';
    const width = ctx.measureText(text).width + 18;
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y - 11, width, 23, 4);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = border;
    ctx.stroke();
    ctx.fillStyle = foreground;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 1);
  }

  // 为底图地名等简短文字绘制轮廓和填色，增加地图上的可读性。
  function mapText(text, x, y, color, size = 12) {
    ctx.font = '500 ' + size + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.strokeStyle = '#151c1bf0';
    ctx.lineWidth = 3;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  // 优先复用地理路网，程序底图用预设道路路径作为回退。
  function drawRoads() {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (terrainSource.geography) {
      const { main, local } = terrainSource.geography.roads;
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#ebddbac0';
      ctx.stroke(local);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffe3a3e5';
      ctx.stroke(main);
      ctx.restore();
      return;
    }
    ctx.lineWidth = 3.6;
    ctx.strokeStyle = '#202321';
    ctx.stroke(mainRoad);
    ctx.stroke(eastRoad);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#bbab879d';
    ctx.stroke(mainRoad);
    ctx.stroke(eastRoad);
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = '#b1ad9590';
    ctx.setLineDash([4, 4]);
    ctx.stroke(ridgeRoad);
    ctx.stroke(trail);
    ctx.setLineDash([]);
    mapText('松 岭 山 脉', 414, 132, '#b0b7a7', 15);
    mapText('临汾西部林区', 523, 511, '#c5cec0', 16);
    mapText('清 水 河', 257, 335, '#a7c2c4');
    mapText('白石峰', 1027, 288, '#c2c9bd');
    mapText('西坡观测点', 341, 461, '#c2c9bd');
    mapText('南部林道', 725, 553, '#b0baad');
    mapText('S206', 1026, 467, '#d3c9a8', 11);
    ctx.restore();
  }

  // 按当前观测标出已受影响的示例关注区。
  function drawZones() {
    const affectedZones = sampleAt(current).zones;
    regions.forEach((region, i) => {
      const affected = i < affectedZones;
      ctx.fillStyle = affected ? '#edb95a25' : '#e3ce9110';
      ctx.strokeStyle = affected ? '#ecc573c9' : '#d2c89765';
      ctx.lineWidth = 1.15;
      ctx.setLineDash([5, 5]);
      ctx.fill(zonePaths[i]);
      ctx.stroke(zonePaths[i]);
      ctx.setLineDash([]);
      roundedLabel(region.name, region.x, region.y, affected ? '#a98b55' : '#6e715d', affected ? '#ffe1a4' : '#e2ddc9');
    });
  }

  // 叠加观测历史和当前火场。当前轮廓读取可插值的演练时刻。
  function drawFire() {
    ctx.save();
    ctx.lineJoin = 'round';
    const snapshot = sampleAt(current);
    const fire = perimeterAt(current);
    const fill = ctx.createLinearGradient(405, 451, 773, 246);
    fill.addColorStop(0, '#d84b2c73');
    fill.addColorStop(.6, '#f4543186');
    fill.addColorStop(1, '#ff824998');
    ctx.fillStyle = fill;
    ctx.shadowColor = '#ff653cad';
    ctx.shadowBlur = 14;
    ctx.fill(fire);
    ctx.shadowBlur = 0;

    if (layers.history && current > 0) {
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      [0, 2, 4, 6, 8, 10].filter(i => i < snapshot.frame).forEach(i => {
        ctx.strokeStyle = i === 0 ? '#ffdfb8b9' : '#ffc392d4';
        ctx.stroke(perimeters[i]);
      });
      const previousFrame = Math.ceil(current / 60) - 1;
      if (previousFrame % 2 === 1) {
        ctx.strokeStyle = '#ffd4a6a5';
        ctx.stroke(perimeters[previousFrame]);
      }
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = '#ff936b';
    ctx.lineWidth = 2.1;
    ctx.stroke(fire);
    ctx.clip(fire);
    const hotSpots = [[478, 405], [510, 380], [570, 375], [598, 314], [636, 344], [650, 300], [689, 269], [719, 298], [801, 246], [741, 226]];
    hotSpots.forEach(([x, y], i) => {
      const radius = 16 + i % 4 * 4;
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
      glow.addColorStop(0, '#ffca7177');
      glow.addColorStop(1, '#ff824800');
      ctx.fillStyle = glow;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      ctx.beginPath();
      ctx.arc(x, y, 1.7, 0, 2 * Math.PI);
      ctx.fillStyle = '#ffe6aecc';
      ctx.fill();
    });
    ctx.restore();
    const labelDistance = 104 - 37 * Math.min(1, Math.max(0, (current - 180) / 60));
    const progress = Math.sqrt(snapshot.area / 1284);
    roundedLabel('当前火场', 464 + progress * 116, 397 - progress * 70 + labelDistance, '#e77953', '#ffb194', '#261c1aee');
  }

  // 用当前边界附近的方向箭头展示首要蔓延方向。
  function drawDirection() {
    const snapshot = sampleAt(current);
    const p = Math.sqrt(snapshot.area / 1284);
    const x = 464 + 122 * p;
    const y = 397 - 70 * p;
    const offset = 57 + 128 * p;
    const length = 51 + p * 18;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(snapshot.angle);
    const arrow = new Path2D();
    arrow.moveTo(offset, -5);
    arrow.lineTo(offset + length - 18, -5);
    arrow.lineTo(offset + length - 18, -14);
    arrow.lineTo(offset + length, 0);
    arrow.lineTo(offset + length - 18, 14);
    arrow.lineTo(offset + length - 18, 5);
    arrow.lineTo(offset, 5);
    arrow.closePath();
    const gradient = ctx.createLinearGradient(offset, 0, offset + length, 0);
    gradient.addColorStop(0, '#ff8d6320');
    gradient.addColorStop(1, '#ffba8b');
    ctx.fillStyle = gradient;
    ctx.fill(arrow);
    ctx.restore();
    if (current >= 3 * 60) {
      const labelX = x + Math.cos(snapshot.angle) * (offset + length * .59);
      const labelY = y + Math.sin(snapshot.angle) * (offset + length * .59);
      mapText(snapshot.direction + '向蔓延', labelX, labelY - 25, '#ffbb97', 13);
    }
  }

  // 以能够铺满画布的比例呈现演练底图，后续叠加交互缩放。
  function baseScale() {
    return Math.max(view.width / world.width, view.height / world.height);
  }

  // 计算设备像素变换后重绘地图、启用图层和当前比例尺。
  function renderMap() {
    if (!view.width || !view.height) return;
    const scale = baseScale() * view.zoom;
    const mapCenterX = view.width < 550 ? 630 : 600;
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    ctx.translate(view.width / 2 + view.x, view.height / 2 + view.y);
    ctx.scale(scale, scale);
    ctx.translate(-mapCenterX, -world.height / 2);
    ctx.drawImage(terrain, 0, 0);
    if (layers.roads) drawRoads();
    if (layers.zones) drawZones();
    drawFire();
    if (layers.direction) drawDirection();
    const scaleKm = scale > 1.9 ? 1 : 2;
    const scaleLabel = document.querySelector('#scale');
    scaleLabel.textContent = scaleKm + ' 公里';
    scaleLabel.style.width = (scaleKm * scale * 43) + 'px';
    document.querySelector('#zoom-in').disabled = view.zoom >= 3;
    document.querySelector('#zoom-out').disabled = view.zoom <= 1;
  }

  // 把拖动范围限制在当前画布和底图的可用边界内。
  function constrainView() {
    const scale = baseScale() * view.zoom;
    const mapCenterX = view.width < 550 ? 630 : 600;
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    view.x = clamp(view.x, view.width / 2 - (world.width - mapCenterX) * scale, mapCenterX * scale - view.width / 2);
    const extraHeight = Math.max(0, (world.height * scale - view.height) / 2);
    view.y = clamp(view.y, -extraHeight, extraHeight);
  }

  new ResizeObserver(() => {
    view.width = map.clientWidth;
    view.height = map.clientHeight;
    view.dpr = window.devicePixelRatio || 1;
    map.width = Math.round(view.width * view.dpr);
    map.height = Math.round(view.height * view.dpr);
    constrainView();
    renderMap();
  }).observe(map);

  // 以指针或画布中心为锚点缩放，让锚点对应的地面位置保持稳定。
  function zoomBy(amount, x = view.width / 2, y = view.height / 2) {
    const before = view.zoom;
    view.zoom = Math.max(1, Math.min(3, view.zoom * amount));
    const factor = view.zoom / before;
    view.x = (x - view.width / 2) * (1 - factor) + view.x * factor;
    view.y = (y - view.height / 2) * (1 - factor) + view.y * factor;
    constrainView();
    renderMap();
  }

  document.querySelector('#zoom-in').onclick = () => zoomBy(1.35);
  document.querySelector('#zoom-out').onclick = () => zoomBy(1 / 1.35);
  document.querySelector('#reset-map').onclick = () => {
    Object.assign(view, { zoom: 1, x: 0, y: 0 });
    constrainView();
    renderMap();
  };
  map.addEventListener('wheel', event => {
    event.preventDefault();
    zoomBy(Math.exp(-event.deltaY * .002), event.offsetX, event.offsetY);
  }, { passive: false });
  // 用指针捕获接续拖动，释放后恢复默认交互样式。
  map.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    map.setPointerCapture(event.pointerId);
    map.classList.add('is-dragging');
  });
  map.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    view.x += event.clientX - drag.x;
    view.y += event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    constrainView();
    renderMap();
  });
  map.addEventListener('lostpointercapture', () => {
    drag = undefined;
    map.classList.remove('is-dragging');
  });

  const expand = document.querySelector('#expand-map');
  // 在展开与常规地图之间切换，同步按钮状态和画布尺寸计算。
  function setExpanded(open) {
    panel.classList.toggle('is-expanded', open);
    expand.setAttribute('aria-pressed', open);
    expand.setAttribute('aria-label', open ? '退出展开地图' : '展开地图');
    expand.title = expand.getAttribute('aria-label');
  }
  expand.onclick = () => setExpanded(!panel.classList.contains('is-expanded'));

  const layerButton = document.querySelector('#layers-button');
  const menu = document.querySelector('#layers-menu');
  // 控制图层菜单的展示及其无障碍展开标记。
  function setMenu(open) {
    menu.hidden = !open;
    layerButton.setAttribute('aria-expanded', open);
  }
  layerButton.onclick = () => setMenu(menu.hidden);
  menu.addEventListener('change', event => {
    layers[event.target.dataset.layer] = event.target.checked;
    renderMap();
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.layer-group')) setMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!menu.hidden) {
      setMenu(false);
      layerButton.focus();
    } else if (panel.classList.contains('is-expanded')) {
      setExpanded(false);
      expand.focus();
    }
  });

  const slider = document.querySelector('#timeline');
  const graph = document.querySelector('#timeline-graph');
  const ticks = document.querySelector('#ticks');
  const events = document.querySelector('#events');
  const play = document.querySelector('#play');
  const speed = document.querySelector('#speed');
  const next = document.querySelector('#next');
  const previous = document.querySelector('#previous');
  const latestButton = document.querySelector('#latest');

  // 观测范围增长时重建刻度、面积图和可选事件。
  function renderTimelineStructure() {
    slider.max = latest * 60;
    const bars = [];
    for (let i = 0; i <= latest * 4; i += 1) {
      const area = sampleAt(i * 15).area;
      const bar = document.createElement('i');
      bar.className = 'graph-bar';
      bar.style.height = (11 + area / snapshots[latest].area * 82) + '%';
      bars.push(bar);
    }
    graph.replaceChildren(...bars);
    ticks.replaceChildren(...snapshots.slice(0, latest + 1).map((_, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tick';
      button.textContent = timeOf(index * 60);
      button.onclick = () => seek(index * 60);
      return button;
    }));
    events.replaceChildren(...[...keyEvents].filter(([index]) => index <= latest).reverse().slice(0, 4).map(([index, [title, description]]) => {
      const item = document.createElement('li');
      item.className = 'event';
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.index = index;
      const time = document.createElement('time');
      time.dateTime = '2026-12-02T' + timeOf(index * 60) + ':00+08:00';
      time.textContent = timeOf(index * 60);
      const heading = document.createElement('strong');
      heading.textContent = title;
      const body = document.createElement('span');
      body.textContent = description;
      button.append(time, heading, body);
      button.onclick = () => seek(index * 60);
      item.append(button);
      return item;
    }));
  }

  // 根据当前分钟刷新事件、火场指标、受影响地区与地图说明。
  function renderState() {
    renderedMinute = Math.floor(current);
    const snapshot = sampleAt(current);
    const time = timeOf(current);
    const delta = current === 0 ? null : snapshot.area / sampleAt(current - 60).area - 1;
    const finished = latest === snapshots.length - 1 && current === latest * 60;
    const updates = {
      'map-time': '12月2日 ' + time,
      'overview-time': time,
      area: Math.round(snapshot.area).toLocaleString('zh-CN'),
      change: delta === null ? '起始记录' : '+' + (delta * 100).toFixed(1) + '%',
      'zones-count': snapshot.zones,
      'zone-name': snapshot.zones > 1 ? '北部林区等' : snapshot.zones === 1 ? regions[0].name : '暂无记录',
      direction: snapshot.direction,
      'wind-speed': '风速 ' + Math.round(snapshot.wind) + ' km/h',
      'footer-time': '最新情报 ' + timeOf(latest * 60) + ' UTC+8',
      'incident-status': current >= 11 * 60 ? '扩张放缓' : '持续蔓延',
      'latest-label': following ? (finished ? '演练已结束' : '跟踪最新') : '返回最新',
    };
    Object.entries(updates).forEach(([id, value]) => { document.getElementById(id).textContent = value; });
    const mapDescription = '模拟火场，' + time + '，火场面积 ' + Math.round(snapshot.area) + ' 公顷，向' + snapshot.direction + '蔓延';
    const affected = regions.slice(0, snapshot.zones).map(region => region.name).join('、');
    map.setAttribute('aria-label', mapDescription + (affected ? '，受影响区域 ' + affected : ''));
    slider.setAttribute('aria-valuetext', time);
    updateProgress();
    [...graph.children].forEach((bar, index) => {
      bar.classList.toggle('elapsed', index * 15 < current);
      bar.classList.toggle('selected', index === Math.floor(current / 15));
    });
    [...ticks.children].forEach((tick, index) => {
      tick.setAttribute('aria-current', index * 60 === renderedMinute ? 'time' : 'false');
    });
    events.querySelectorAll('button').forEach(button => {
      button.setAttribute('aria-current', Number(button.dataset.index) * 60 === renderedMinute ? 'time' : 'false');
    });
    next.disabled = current === latest * 60;
    previous.disabled = current === 0;
    latestButton.setAttribute('aria-pressed', following);
    latestButton.disabled = following && finished;
    latestButton.title = latestButton.disabled ? '模拟演练已结束' : following ? '暂停跟踪最新情报' : '返回并跟踪最新情报';
    renderMap();
  }

  // 同步滑杆位置和 CSS 时间轴进度。
  function updateProgress() {
    slider.value = current;
    slider.style.setProperty('--progress', (current / (latest * 60) * 100) + '%');
  }

  // 跨过整分钟时完整刷新页面，分钟内只更新地图和进度。
  function animateAt(minutes) {
    current = minutes;
    if (renderedMinute !== Math.floor(current) || current === latest * 60) renderState();
    else {
      updateProgress();
      renderMap();
    }
  }

  const player = minutePlayback.create({
    onTime: animateAt,
    onState(playing) {
      const label = playing ? '暂停' : '播放';
      play.setAttribute('aria-label', label);
      play.title = label;
      document.querySelector('#play-icon').setAttribute('href', playing ? '#icon-pause' : '#icon-play');
    },
  });
  // 跟随最新观测使用独立的较快时间过渡，手动回放会暂停此过渡。
  const followPlayer = minutePlayback.create({ onTime: animateAt, minutesPerSecond: 15 });

  // 手动定位会结束自动跟随和当前播放，再对新时刻完整重绘。
  function seek(minutes) {
    following = false;
    player.pause();
    followPlayer.pause();
    current = Math.max(0, Math.min(latest * 60, minutes));
    renderState();
  }

  bindSlider(slider, seek);
  previous.onclick = () => seek(Math.round(current) - 1);
  next.onclick = () => seek(Math.round(current) + 1);
  play.onclick = () => {
    if (player.playing) {
      player.pause();
      return;
    }
    following = false;
    followPlayer.pause();
    if (current === latest * 60) current = 0;
    renderState();
    player.play(current, latest * 60, Number(speed.value));
  };
  speed.onchange = () => {
    if (player.playing) player.play(current, latest * 60, Number(speed.value));
  };
  latestButton.onclick = () => {
    following = !following;
    player.pause();
    followPlayer.pause();
    if (following) current = latest * 60;
    renderState();
  };

  renderTimelineStructure();
  renderState();

  // 每次定时回调释放一条新的演练观测，所有样本释放后停止计时。
  const liveTimer = window.setInterval(() => {
    if (latest === snapshots.length - 1) return;
    latest += 1;
    renderTimelineStructure();
    renderState();
    if (following) followPlayer.play(current, latest * 60);
    if (latest === snapshots.length - 1) window.clearInterval(liveTimer);
  }, 24000);
})();
