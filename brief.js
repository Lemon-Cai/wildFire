// 从示例火情、预测、情报与当前响应看板生成交接简报。
(async () => {
  'use strict';

  const [, spreadReady] = await Promise.all([linfenGeography.ready, spreadWasm.load()]);
  if (!spreadReady) return;

  const el = id => document.getElementById(id);
  const { makeTerrain, world } = terrainSource;
  const { snapshots, perimeter, regions, polygon } = fireData;
  const { initialize, project, baselineWeather, areaAt, localTime, traceExtent } = spreadModel;
  const { sectors, readBoard, initialBoard, storageKey, operationStatus, sectorName, gap, needs, unitOf } = responseData;
  const canvas = el('brief-map');
  const context = canvas.getContext('2d');
  const terrain = makeTerrain();
  const { latestTime, fuse } = intelSource.build(terrain);
  const intelligence = fuse();
  const hotspot = intelligence.alerts.find(alert => alert.rating === 'priority');
  const observedArea = snapshots[intelligence.satellite.frame].area;
  // 简报固定显示观测结束后两小时的推演，区域触及时间来自同一组天气情景。
  const outlook = 120;
  const model = initialize(context);
  const forecast = project(model, baselineWeather);
  const projectedArea = areaAt(forecast.arrivals[0], outlook, model.cellHectares);
  const observed = perimeter(intelligence.satellite.frame);
  const outsideObserved = new Path2D();
  outsideObserved.rect(0, 0, world.width, world.height);
  outsideObserved.addPath(observed);
  const { interior, border } = traceExtent(forecast.arrivals[0], outlook);
  const outline = regions.map(region => polygon(region.points));
  const areas = regions.map((region, index) => ({
    ...region,
    id: sectors.find(sector => sector.name === region.name).id,
    arrival: forecast.zones[index].earliest,
  }));
  const nextCommunity = areas.filter(area => area.id !== 'north' && area.arrival > 0 && Number.isFinite(area.arrival))
    .sort((a, b) => a.arrival - b.arrival)[0];
  const format = amount => amount.toLocaleString('zh-CN');
  const showForecast = el('brief-overlay');
  let actionBoard;
  let actionOrigin;
  let priorityRows;

  // 构建简报标题、列表条目和链接所用的文本节点。
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  // 生成可导航到响应分区或资料页面的简报链接。
  function link(text, href, className) {
    const anchor = node('a', text, className);
    anchor.href = href;
    return anchor;
  }

  // 地图上的分区标注链接到响应页的对应任务列表。
  const areaLinks = areas.map(area => {
    const anchor = link(area.name, 'response.html?sector=' + area.id + '#operations-title', 'brief-map-link');
    el('brief-map-links').append(anchor);
    return anchor;
  });

  // 按视窗裁切底图，叠加观测边界、按需显示的预测和重点定位。
  function drawMap() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * scale);
    const pixelHeight = Math.round(height * scale);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const frame = width < 560 ? { x: 308, y: 71, w: 735, h: 465 } : { x: 142, y: 68, w: 1000, h: 475 };
    context.setTransform(pixelWidth / frame.w, 0, 0, pixelHeight / frame.h, 0, 0);
    context.translate(-frame.x, -frame.y);
    context.drawImage(terrain, 0, 0);
    context.fillStyle = '#111c2349';
    context.fillRect(0, 0, world.width, world.height);
    if (showForecast.checked) {
      context.save();
      context.clip(outsideObserved, 'evenodd');
      context.fillStyle = '#f8c87870';
      context.strokeStyle = '#f7d38a';
      context.lineWidth = 1.6;
      context.fill(interior);
      context.stroke(border);
      context.restore();
    }
    context.fillStyle = '#dd70534d';
    context.strokeStyle = '#ffa181';
    context.lineWidth = 2.1;
    context.fill(observed);
    context.stroke(observed);
    outline.forEach(path => {
      context.setLineDash([5, 4]);
      context.strokeStyle = '#d8dee9bc';
      context.lineWidth = 1.3;
      context.stroke(path);
    });
    context.setLineDash([]);
    if (hotspot) {
      const [x, y] = hotspot.position;
      context.beginPath();
      context.arc(x, y, 12, 0, 2 * Math.PI);
      context.fillStyle = '#1a1516e8';
      context.strokeStyle = '#ffad8d';
      context.lineWidth = 2;
      context.fill();
      context.stroke();
      context.fillStyle = '#ffad8d';
      context.fillRect(x - 3, y - 3, 6, 6);
    }
    areaLinks.forEach((anchor, index) => {
      const area = areas[index];
      anchor.style.left = (area.x - frame.x) / frame.w * 100 + '%';
      anchor.style.top = (area.y - frame.y) / frame.h * 100 + '%';
    });
    el('brief-forecast-legend').hidden = !showForecast.checked;
    canvas.setAttribute('aria-label', showForecast.checked
      ? '临汾西部林区火情 16:00 观测边界和 18:00 基准预测'
      : '临汾西部林区火情 16:00 观测边界');
  }

  // 区分基准已触及、预测到达和推演窗口内未触及。
  function arriveLabel(arrival) {
    if (arrival === 0) return '16:00 已触及';
    return Number.isFinite(arrival) ? localTime(arrival) : '6 小时内未触及';
  }

  // 按资源类型组合缺口和计量单位。
  function shortageLabel(request) {
    return request.item + '缺 ' + gap(request) + ' ' + unitOf(request.item);
  }

  // 从当前看板汇总指定分区的行动和资源缺口。
  function areaStats(area) {
    const operations = actionBoard.operations.filter(task => task.area === area.id);
    const complete = operations.filter(task => operationStatus(task) === 'complete').length;
    const shortages = actionBoard.requests.filter(request => request.area === area.id && needs(request));
    return { complete, operations, shortages };
  }

  // 重新读取本地响应记录，据此更新优先事项、受阻行动与分区摘要。
  function refreshActionBoard() {
    let saved;
    try { saved = readBoard(); } catch { saved = null; }
    actionBoard = saved ?? initialBoard();
    actionOrigin = saved ? '本浏览器的行动记录' : '演练初始行动记录';
    el('brief-response-origin').textContent = actionOrigin;
    const shortages = actionBoard.requests.filter(needs);
    const blocked = actionBoard.operations.filter(task => operationStatus(task) === 'blocked');
    priorityRows = [];
    if (hotspot) {
      const report = hotspot.evidence.find(record => record.source === 'report');
      priorityRows.push({
        category: '热点复核', color: 'heat', title: hotspot.name,
        detail: '热读数较周边高 ' + Math.round(hotspot.reading.contrast) +
          '°C，' + report.time + ' 现场回报提供佐证。',
        href: 'intel.html?spot=' + hotspot.id,
        action: '核对热点依据',
      });
    }
    if (nextCommunity) {
      priorityRows.push({
        category: '社区关注', color: 'outlook', title: nextCommunity.name,
        detail: '多组天气情景中最早可能于 ' + localTime(nextCommunity.arrival) + ' 触及。交接时核对现场核查记录。',
        href: 'forecast.html',
        action: '查看蔓延情景',
      });
    }
    const firstGap = shortages[0];
    if (firstGap) {
      const sameArea = shortages.filter(request => request.area === firstGap.area);
      priorityRows.push({
        category: '资源协调', color: 'response', title: sectorName(firstGap.area),
        detail: sameArea.slice(0, 2).map(shortageLabel).join('，') +
          (sameArea.length > 2 ? '等 ' + sameArea.length + ' 项缺口。' : '。') +
          (blocked.length ? '当前还有 ' + blocked.length + ' 项行动受阻。' : ''),
        href: 'response.html?sector=' + firstGap.area + '#request-title',
        action: '核对资源需求',
      });
    } else {
      priorityRows.push({
        category: '资源协调', color: 'response', title: '已登记需求均已补足',
        detail: blocked.length ? '当前仍有 ' + blocked.length + ' 项行动受阻。' : '当前没有受阻行动。',
        href: 'response.html',
        action: '查看消防行动',
      });
    }
    el('brief-priorities').replaceChildren(...priorityRows.map(item => {
      const row = node('li', undefined, item.color);
      row.append(node('span', item.category, 'priority-category'), node('h3', item.title),
        node('p', item.detail), link(item.action, item.href));
      return row;
    }));
    el('brief-areas').replaceChildren(...areas.map(area => {
      const { complete, operations, shortages } = areaStats(area);
      const row = node('tr');
      const label = node('th');
      label.scope = 'row';
      label.append(link(area.name, 'response.html?sector=' + area.id + '#operations-title'));
      row.append(label, node('td', arriveLabel(area.arrival)), node('td', complete + ' / ' + operations.length),
        node('td', shortages.length ? shortages.length + ' 项' : '—', shortages.length ? 'area-gap' : ''));
      return row;
    }));
  }

  // 用界面当前数据组装纯文本交接内容，供复制及下载共享。
  function briefText() {
    refreshActionBoard();
    const section = priorityRows.map(item => item.category + '｜' + item.title + '。' + item.detail);
    const areaLines = areas.map(area => {
      const { complete, operations, shortages } = areaStats(area);
      return area.name + '｜情景最早触及 ' + arriveLabel(area.arrival) + '｜行动完成 ' + complete + '/' +
        operations.length + '｜' + (shortages.length ? shortages.map(shortageLabel).join('、') : '已登记需求无缺口');
    });
    const blockers = actionBoard.operations.filter(task => operationStatus(task) === 'blocked')
      .map(task => sectorName(task.area) + '｜' + task.team + '｜' + task.title + '，进度 ' + task.progress + '%');
    return [
      '临汾西部林区火情交接简报 · WF-2026-012',
      '模拟演练资料｜2026-12-02｜时间均为 UTC+8',
      '情报截至 ' + latestTime + '｜行动来源：' + actionOrigin,
      '',
      '火场态势',
      '16:00 观测火场 ' + format(observedArea) + ' 公顷。',
      '18:00 基准情景预计新增 ' + format(projectedArea) + ' 公顷。',
      latestTime + ' 气象站观测：风吹向东北，' + intelligence.weather.wind + ' km/h。',
      '',
      '交接重点',
      ...section,
      '',
      '社区与生态关注',
      ...areaLines,
      '',
      '受阻行动',
      ...(blockers.length ? blockers : ['当前记录无受阻行动。']),
      '',
      '区域触及时间取多组模拟天气情景中的最早值。简报仅用于协同演练。',
    ].join('\n');
  }

  const copyDialog = el('brief-copy-dialog');
  // 优先复制到剪贴板。权限或接口受限时显示可手动复制的文本框。
  el('copy-brief').onclick = async () => {
    const text = briefText();
    try {
      await navigator.clipboard.writeText(text);
      el('export-status').textContent = '已复制';
    } catch {
      el('brief-text').value = text;
      copyDialog.showModal();
      el('brief-text').select();
      el('export-status').textContent = '简报已准备';
    }
  };
  el('close-brief-copy').onclick = () => copyDialog.close();
  // 将当前简报组装成 UTF-8 文本文件，下载发起后释放对象地址。
  el('download-brief').onclick = () => {
    const data = new Blob(['\uFEFF', briefText()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(data);
    const download = link('', url);
    download.download = 'WF-2026-012-应急交接简报.txt';
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    el('export-status').textContent = '简报已生成';
  };

  el('brief-as-of').textContent = '12月2日情报截至 ' + latestTime + ' UTC+8';
  el('brief-intel-time').textContent = latestTime + ' 情报更新';
  el('brief-observed').textContent = format(observedArea);
  el('brief-projected').textContent = '+' + format(projectedArea);
  el('brief-wind').textContent = intelligence.weather.wind;
  el('brief-hotspot-legend').hidden = !hotspot;
  showForecast.onchange = drawMap;
  window.addEventListener('storage', event => { if (event.key === storageKey) refreshActionBoard(); });
  window.addEventListener('pageshow', refreshActionBoard);
  refreshActionBoard();
  new ResizeObserver(drawMap).observe(canvas);
})();
