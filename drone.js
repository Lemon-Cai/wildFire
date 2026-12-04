// 独立的无人机巡检归档页面。联动架次、模拟成像、热点筛选和当前会话的复核状态。
(async () => {
  'use strict';

  await linfenGeography.ready;

  const el = id => document.getElementById(id);
  const canvas = el('scan-raster');
  const context = canvas.getContext('2d');
  const { width, height, priorities, analyze } = thermalSource;
  const { surveyData, terrainPixels, thermalPixels } = analyze(terrainSource.makeTerrain());

  let activeScan = surveyData.length - 1;
  let selectedId = null;
  let mode = 'thermal';
  const reviewed = new Set();
  const filter = el('priority-filter');
  const marks = el('sensor-marks');
  const list = el('hotspot-list');
  const timeline = el('flight-timeline');
  const review = el('review-button');

  // 同一份热点筛选结果同时用于地图标记和列表。
  function visibleAnomalies() {
    return surveyData[activeScan].anomalies.filter(item => !filter.checked || item.priority === 'high');
  }

  // 同一热点在不同架次分别记录复核状态。
  function reviewKey(id) {
    return activeScan + '/' + id;
  }

  // 重绘红外图或局部地形，并同步架次标题和画面说明。
  function paint() {
    const scan = surveyData[activeScan];
    if (mode === 'terrain') {
      context.putImageData(terrainPixels, 0, 0);
    } else {
      context.putImageData(thermalPixels(activeScan), 0, 0);
    }
    const label = mode === 'thermal' ? '红外影像' : '地形底图';
    el('sensor-feed').textContent = label;
    el('sensor-time').textContent = '12月2日 ' + scan.time;
    el('thermal-key').hidden = mode !== 'thermal';
    canvas.setAttribute('aria-label', '模拟' + label + '，' + scan.time + '，检出 ' + scan.anomalies.length + ' 处疑似热点');
  }

  // 创建页面节点并填入文本，供各组动态控件复用。
  function node(tag, className, content) {
    const element = document.createElement(tag);
    element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  // 将热点外接框映射为画面百分比定位，便于不同屏幕尺寸共用。
  function makeMarker(item) {
    const marker = node('button', 'scan-marker ' + item.priority);
    const id = item.sector.id;
    marker.type = 'button';
    marker.dataset.id = id;
    marker.title = item.sector.name;
    marker.setAttribute('aria-label', item.sector.name + '，峰值 ' + Math.round(item.peak) + ' 摄氏度');
    const boxWidth = Math.max(36, item.right - item.left + 12);
    const boxHeight = Math.max(30, item.bottom - item.top + 12);
    marker.style.left = ((item.left + item.right) / 2 / width * 100) + '%';
    marker.style.top = ((item.top + item.bottom) / 2 / height * 100) + '%';
    marker.style.width = (boxWidth / width * 100) + '%';
    marker.style.height = (boxHeight / height * 100) + '%';
    marker.append(node('i', 'marker-box'), node('span', 'marker-label', id));
    marker.onclick = () => selectHotspot(id);
    return marker;
  }

  // 显示热点分区、优先级和温度，并联动画面中的选中态。
  function makeHotspotRow(item) {
    const id = item.sector.id;
    const button = node('button', 'hotspot-row ' + item.priority);
    button.type = 'button';
    button.dataset.id = id;
    const description = node('span', 'hotspot-description');
    description.append(node('strong', 'hotspot-name', item.sector.name), node('span', 'hotspot-meta', id));
    button.append(
      node('span', 'hotspot-dot'),
      description,
      node('span', 'hotspot-temperature', Math.round(item.peak) + '°C'),
      node('span', 'priority-tag', priorities[item.priority].label),
    );
    button.onclick = () => selectHotspot(id);
    return button;
  }

  // 根据当前筛选后的热点显示温度、前后架次变化和复核控件。
  function selectHotspot(id) {
    selectedId = id;
    const item = visibleAnomalies().find(candidate => candidate.sector.id === id);
    for (const button of [...marks.children, ...list.querySelectorAll('button')]) {
      const selected = button.dataset.id === id;
      const isReviewed = reviewed.has(reviewKey(button.dataset.id));
      button.setAttribute('aria-pressed', selected);
      button.classList.toggle('is-reviewed', isReviewed);
      const meta = button.querySelector('.hotspot-meta');
      if (meta) meta.textContent = button.dataset.id + (isReviewed ? ' · 已标记复核' : '');
    }
    el('evidence-content').hidden = !item;
    el('empty-evidence').hidden = Boolean(item);
    el('evidence-id').textContent = id ?? '';
    if (!item) return;
    el('evidence-name').textContent = item.sector.name;
    el('evidence-peak').textContent = Math.round(item.peak) + ' °C';
    el('evidence-contrast').textContent = '+' + Math.round(item.contrast) + ' °C';
    el('evidence-repeat').textContent = item.repeats + ' 次';
    const trend = item.previousPeak === undefined ? '本架次首次检出。' :
      '较上次峰值' + (Math.round(item.peak - item.previousPeak) >= 0 ? '变化 +' : '变化 ') +
      Math.round(item.peak - item.previousPeak) + ' °C。';
    el('evidence-reason').textContent = item.sector.access + trend;
    const isReviewed = reviewed.has(reviewKey(id));
    review.querySelector('span').textContent = isReviewed ? '取消已复核标记' : '标记为已复核';
    review.setAttribute('aria-pressed', isReviewed);
  }

  // 重建地图热点和列表。原热点不可见时选取第一个可用项。
  function updateAnomalies() {
    const items = visibleAnomalies();
    marks.replaceChildren(...items.map(makeMarker));
    list.replaceChildren(...items.map(makeHotspotRow));
    if (!items.length) list.append(node('p', 'empty-hotspots', '该架次无高优先级热点。'));
    el('hotspot-count').textContent = items.length;
    el('sensor-summary').textContent = '显示 ' + items.length + ' / ' + surveyData[activeScan].anomalies.length + ' 处';
    const target = items.find(item => item.sector.id === selectedId) ?? items[0];
    selectHotspot(target?.sector.id ?? null);
  }

  // 切换架次后更新画面、热点和当前时间条目。
  function selectSurvey(index) {
    activeScan = index;
    [...timeline.children].forEach((button, i) => button.setAttribute('aria-pressed', i === index));
    paint();
    updateAnomalies();
  }

  // 为每个归档架次生成可跳转的时间按钮。
  surveyData.forEach((scan, index) => {
    const button = node('button', 'flight-step');
    button.type = 'button';
    button.append(node('i', 'flight-dot'), node('strong', 'flight-time', scan.time), node('span', 'flight-count', scan.anomalies.length + ' 处疑似热点'));
    button.onclick = () => selectSurvey(index);
    timeline.append(button);
  });

  // 成像模式切换只改变当前架次的画面表现。
  document.querySelectorAll('[data-mode]').forEach(button => {
    button.onclick = () => {
      mode = button.dataset.mode;
      document.querySelectorAll('[data-mode]').forEach(option => option.setAttribute('aria-pressed', option === button));
      paint();
    };
  });
  filter.onchange = updateAnomalies;
  review.onclick = () => {
    const key = reviewKey(selectedId);
    if (reviewed.has(key)) reviewed.delete(key);
    else reviewed.add(key);
    selectHotspot(selectedId);
  };

  selectSurvey(activeScan);
})();
