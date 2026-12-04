// 独立多源情报页面。按时刻和启用来源筛选证据，联动地图、热点和原始信号。
(async () => {
  'use strict';

  await linfenGeography.ready;

  const terrain = terrainSource.makeTerrain();
  const { sources, urgency, build } = intelSource;
  const { width, height } = thermalSource;
  const { feed, times, latestTime, pointCatalog, thermalPixels, fuse } = build(terrain);
  const { snapshots, perimeter, regions, polygon } = fireData;
  const enabled = new Set(Object.keys(sources));
  let asOf = latestTime;
  let selectedSpot = new URLSearchParams(location.search).get('spot') ?? 'H-01';
  let selectedSignal = null;
  let result;

  const el = id => document.getElementById(id);
  const map = el('fusion-map');
  const mapContext = map.getContext('2d');
  const regionPaths = regions.map(region => polygon(region.points));
  const signalContent = el('signal-content');
  const marks = el('fusion-markers');
  const alerts = el('intel-alerts');
  const timeline = el('intel-timeline');

  // 创建动态文本节点，避免把证据内容当成 HTML。
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  // 用 SVG 图标库生成页面控件需要的符号。
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#icon-' + name);
    svg.append(use);
    return svg;
  }

  // 把相对背景温差格式化为简短的摄氏度读数。
  function formatDelta(value) {
    return '+' + Math.round(value) + '°C';
  }

  // 根据地面反向证据和独立平台支持数量生成研判说明。
  function diagnosis(alert) {
    if (alert.counter) return '现场反向信号：巡查未见烟迹。';
    if (alert.platforms >= 2) return alert.platforms + ' 个独立平台支持。';
    if (alert.platforms === 1) return '单一平台信号，待交叉验证。';
    return '温差较小，持续观察。';
  }

  // 从当前最高优先级热点、天气和证据集合生成情报摘要。
  function summary() {
    const priority = result.alerts.filter(alert => alert.rating === 'priority');
    const verify = result.alerts.filter(alert => alert.rating === 'verify');
    const primary = priority[0] ?? verify[0];
    const weather = result.weather;
    let assessment;
    if (primary) {
      const action = primary.rating === 'priority' ? '建议优先复核' : '建议交叉验证';
      const reading = primary.reading ? '，较周边高 ' + Math.round(primary.reading.contrast) + '°C' : '';
      assessment = action + primary.name + reading + '。' + diagnosis(primary);
      if (verify.length > Number(primary.rating === 'verify')) {
        assessment += '另有 ' + (verify.length - Number(primary.rating === 'verify')) + ' 处待确认。';
      }
    } else if (result.alerts.length) {
      assessment = '当前可用信号中，' + result.alerts.length + ' 处低强度异常或信号冲突，保持观察。';
    } else {
      assessment = '当前来源与时段未形成可定位的热点警报。';
    }
    el('intel-summary').textContent = assessment + (weather ? ' 当前风吹向东北，' + weather.wind + ' km/h。' : '');
    el('source-count').textContent = new Set(result.records.map(record => record.source)).size + ' / ' + Object.keys(sources).length;
    el('signal-count').textContent = result.records.length;
    el('priority-count').textContent = priority.length;
    el('brief-time').textContent = asOf + ' UTC+8';
    el('alert-count').textContent = result.alerts.length + ' 处';
    el('intel-map-status').textContent = result.weather ? '↗ 东北向 ' + result.weather.wind + ' km/h' : asOf + ' UTC+8';
    el('intel-latest').disabled = asOf === latestTime;
    el('intel-latest-label').textContent = (asOf === latestTime ? '最新信号 ' : '返回最新 ') + latestTime;
    el('satellite-legend').hidden = !result.satellite;
  }

  // 按视窗显示底图、最近卫星火场及区域标注，再定位可点击的热点元素。
  function drawMap() {
    if (!result) return;
    const w = map.clientWidth;
    const h = map.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(w * dpr);
    const pixelHeight = Math.round(h * dpr);
    if (map.width !== pixelWidth || map.height !== pixelHeight) {
      map.width = pixelWidth;
      map.height = pixelHeight;
    }

    const focus = w < 560 ? { x: 286, y: 50, w: 748, h: 501 } : { x: 124, y: 65, w: 1000, h: 483 };
    mapContext.setTransform(w / focus.w * dpr, 0, 0, h / focus.h * dpr, 0, 0);
    mapContext.translate(-focus.x, -focus.y);
    mapContext.drawImage(terrain, 0, 0);
    mapContext.fillStyle = '#10192342';
    mapContext.fillRect(0, 0, terrain.width, terrain.height);
    mapContext.strokeStyle = '#b6c1cd29';
    mapContext.lineWidth = 1;
    mapContext.beginPath();
    for (let x = 200; x < 1200; x += 140) {
      mapContext.moveTo(x, 0);
      mapContext.lineTo(x, 680);
    }
    for (let y = 90; y < 680; y += 90) {
      mapContext.moveTo(0, y);
      mapContext.lineTo(1200, y);
    }
    mapContext.stroke();
    regionPaths.forEach(path => {
      mapContext.strokeStyle = '#e5ddbe9c';
      mapContext.lineWidth = 1.2;
      mapContext.setLineDash([4, 4]);
      mapContext.stroke(path);
      mapContext.setLineDash([]);
    });
    if (result.satellite) {
      const boundary = perimeter(result.satellite.frame);
      mapContext.fillStyle = '#e36c3c49';
      mapContext.strokeStyle = '#ffa37ded';
      mapContext.lineWidth = 2.2;
      mapContext.fill(boundary);
      mapContext.stroke(boundary);
    }
    mapContext.font = '600 15px "PingFang SC", sans-serif';
    mapContext.fillStyle = '#e5dec3';
    mapContext.strokeStyle = '#111918';
    mapContext.lineWidth = 3;
    mapContext.textAlign = 'center';
    regions.forEach(region => {
      mapContext.strokeText(region.name, region.x, region.y - 8);
      mapContext.fillText(region.name, region.x, region.y - 8);
    });
    const labels = marks.querySelectorAll('button');
    result.alerts.forEach((alert, index) => {
      const [x, y] = alert.position;
      labels[index].style.left = (x - focus.x) / focus.w * 100 + '%';
      labels[index].style.top = (y - focus.y) / focus.h * 100 + '%';
    });
  }

  // 把可选热点和各自优先级绑定到地图标记。
  function makeMarks() {
    marks.replaceChildren(...result.alerts.map(alert => {
      const button = node('button', undefined, 'fusion-mark ' + alert.rating);
      button.type = 'button';
      button.dataset.spot = alert.id;
      button.setAttribute('aria-label', alert.name + ' · ' + urgency[alert.rating].label);
      button.setAttribute('aria-pressed', selectedSpot === alert.id);
      button.append(node('i'), node('span', alert.id + ' ' + alert.label));
      button.onclick = () => chooseSpot(alert.id, marks);
      return button;
    }));
    map.setAttribute('aria-label', asOf + ' 的模拟情报地图，显示 ' + result.alerts.length + ' 处研判点位');
    drawMap();
  }

  // 输出融合结果的排序列表，并同步所选热点对应的证据。
  function renderAlerts() {
    alerts.replaceChildren(...result.alerts.map(alert => {
      const selected = selectedSpot === alert.id;
      const article = node('article', undefined, 'intel-alert ' + alert.rating);
      article.classList.toggle('selected', selected);
      const button = node('button', undefined, 'alert-select');
      button.type = 'button';
      button.dataset.spot = alert.id;
      button.setAttribute('aria-pressed', selected);
      const title = node('span', undefined, 'alert-name');
      title.append(node('strong', alert.name), node('small', alert.id + (alert.reading ? ' · 峰值 ' + Math.round(alert.reading.peak) + '°C' : '')));
      button.append(node('i'), title, node('span', urgency[alert.rating].label, 'alert-level'));
      button.onclick = () => chooseSpot(alert.id, alerts);
      article.append(button);
      if (selected) {
        article.append(node('p', diagnosis(alert), 'alert-diagnosis'));
        const references = node('div', undefined, 'alert-sources');
        alert.evidence.forEach(record => {
          const reference = node('button', sources[record.source].short, 'evidence-chip');
          reference.type = 'button';
          reference.dataset.signal = record.id;
          reference.title = record.time + ' ' + record.title;
          reference.setAttribute('aria-pressed', selectedSignal === record.id);
          reference.onclick = () => chooseSignal(record.id);
          references.append(reference);
        });
        article.append(references);
      }
      return article;
    }));
    if (!result.alerts.length) alerts.append(node('p', '当前时间与来源组合暂无热点警报。', 'intel-empty'));
  }

  // 按来源类型组装小幅卫星、热成像或其他示意预览。
  function makePreview(record) {
    const image = node('canvas', undefined, 'signal-preview ' + record.source);
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', record.title + '模拟画面');
    const ctx = image.getContext('2d');
    if (record.source === 'thermal') {
      image.width = width;
      image.height = height;
      ctx.putImageData(thermalPixels(record.index), 0, 0);
    } else {
      image.width = 600;
      image.height = 200;
      if (record.source === 'satellite') {
        ctx.scale(.6, .49);
        ctx.translate(-130, -120);
        ctx.drawImage(terrain, 0, 0);
        const boundary = perimeter(record.frame);
        ctx.strokeStyle = '#ffd7a0';
        ctx.fillStyle = '#e76f4770';
        ctx.lineWidth = 3;
        ctx.fill(boundary);
        ctx.stroke(boundary);
      } else {
        const [x, y] = pointCatalog.find(point => point.id === 'H-01').position;
        ctx.drawImage(terrain, x - 190, y - 65, 380, 130, 0, 0, image.width, image.height);
        ctx.strokeStyle = '#bbdfec';
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(250, 70, 100, 60);
      }
    }
    return image;
  }

  // 展示当前原始信号的来源、时刻、关联发现与详情。
  function renderSignal() {
    const record = result.records.find(record => record.id === selectedSignal);
    el('signal-time').textContent = record?.time ?? '';
    signalContent.replaceChildren();
    if (!record) {
      signalContent.append(node('p', '启用来源或选择信号时间，查看原始记录。', 'intel-empty'));
      return;
    }
    const heading = node('div', undefined, 'signal-heading');
    const title = node('div');
    title.append(node('strong', record.title), node('small', record.origin));
    heading.append(icon(record.source), title);
    signalContent.append(heading);
    if (['thermal', 'satellite', 'camera'].includes(record.source)) signalContent.append(makePreview(record));
    const entries = {
      satellite: [['观测火场', snapshots[record.frame]?.area.toLocaleString('zh-CN') + ' 公顷']],
      thermal: record.readings?.map(reading => [reading.sector.id, Math.round(reading.peak) + '°C / ' + formatDelta(reading.contrast)]),
      weather: [['风吹向东北', record.wind + ' km/h'], ['气温', record.temp + '°C'], ['湿度', record.humidity + '%']],
    }[record.source];
    if (entries?.length) {
      const details = node('dl', undefined, 'signal-values');
      entries.forEach(([label, value]) => {
        const group = node('div');
        group.append(node('dt', label), node('dd', value));
        details.append(group);
      });
      signalContent.append(details);
    }
    signalContent.append(node('p', record.detail, 'signal-detail'));
  }

  // 切换当前证据记录并刷新详情面板。
  function chooseSignal(id) {
    selectedSignal = id;
    alerts.querySelectorAll('[data-signal]').forEach(button => button.setAttribute('aria-pressed', button.dataset.signal === id));
    renderSignal();
  }

  // 定位热点并从该热点的证据中选择要展示的记录。
  function chooseSpot(id, controls) {
    selectedSpot = id;
    const spot = result.alerts.find(alert => alert.id === id);
    selectedSignal = spot.evidence[0]?.id ?? selectedSignal;
    renderAlerts();
    makeMarks();
    renderSignal();
    controls.querySelector('[data-spot="' + id + '"]')?.focus();
  }

  // 把固定情报时刻做成可切换的时间控件。
  function makeTimeline() {
    timeline.replaceChildren(...times.map(time => {
      const button = node('button', undefined, 'signal-step');
      const group = feed.filter(record => record.time === time);
      button.type = 'button';
      button.dataset.time = time;
      button.append(node('i'), node('strong', time), node('span', group.map(record => sources[record.source].short).join(' / ')));
      button.onclick = () => {
        asOf = time;
        selectedSignal = group.find(record => enabled.has(record.source))?.id ?? null;
        render();
      };
      return button;
    }));
    el('timeline-window').textContent = times[0] + '–' + latestTime;
  }

  // 按时间和来源重新融合，校正当前选中的热点与原始信号后绘制各区域。
  function render() {
    result = fuse(asOf, enabled);
    selectedSpot = result.alerts.find(alert => alert.id === selectedSpot)?.id ?? result.alerts[0]?.id ?? null;
    if (!result.records.some(record => record.id === selectedSignal)) {
      const spot = result.alerts.find(alert => alert.id === selectedSpot);
      selectedSignal = spot?.evidence[0]?.id ?? result.records.at(-1)?.id ?? null;
    }
    summary();
    makeMarks();
    renderAlerts();
    renderSignal();
    [...timeline.children].forEach(step => step.setAttribute('aria-pressed', step.dataset.time === asOf));
    document.querySelectorAll('.source-tally').forEach(tally => {
      tally.textContent = result.records.filter(record => record.source === tally.dataset.source).length;
    });
  }

  Object.entries(sources).forEach(([name, source]) => {
    const label = node('label', undefined, 'source-toggle');
    label.style.setProperty('--source-color', source.color);
    const checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    checkbox.dataset.source = name;
    checkbox.onchange = () => {
      if (checkbox.checked) enabled.add(name);
      else enabled.delete(name);
      render();
    };
    const tally = node('span', '0', 'source-tally');
    tally.dataset.source = name;
    label.append(checkbox, icon(name), node('span', source.label), tally);
    el('source-toggles').append(label);
  });

  // 快捷定位到最新归档时刻，同时刷新证据与态势摘要。
  el('intel-latest').onclick = () => {
    asOf = latestTime;
    selectedSpot = null;
    selectedSignal = null;
    render();
  };
  makeTimeline();
  render();
  new ResizeObserver(drawMap).observe(map);
})();
