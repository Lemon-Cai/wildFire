// 独立响应看板。维护分区行动、物资需求和操作日志，并把更新同步给其他演练页面。
(async () => {
  'use strict';

  await linfenGeography.ready;

  const { teams, sectors, resources, storageKey, readBoard, initialBoard,
    sectorName, operationStatus, gap, needs, unitOf } = responseData;
  const statusLabels = { complete: '已完成', active: '进行中', blocked: '受阻', pending: '待开始' };
  const statusOrder = { blocked: 0, active: 1, pending: 2, complete: 3 };
  const colors = {
    gap: { fill: '#ff935045', line: '#ffd08e', muted: '#cda37c' },
    active: { fill: '#69aec745', line: '#a3deea', muted: '#87aebb' },
    complete: { fill: '#62a98b42', line: '#a1d9bf', muted: '#87b9a3' },
    pending: { fill: '#b2b8ca30', line: '#c4c9d7', muted: '#929caa' },
  };
  const el = id => document.getElementById(id);
  let board = initialBoard();
  let storageAvailable = true;

  // 浏览器存储受限时保留当前页面的改动，并说明保存范围。
  function usePageOnlyStorage() {
    storageAvailable = false;
    el('storage-status').textContent = '记录仅保留在当前页面';
  }

  try {
    const saved = readBoard();
    if (saved) board = saved;
    else localStorage.setItem(storageKey, JSON.stringify(board));
  } catch {
    usePageOnlyStorage();
  }

  // 创建看板动态元素，以文本方式填入记录内容。
  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  const sectorFilter = el('sector-filter');
  const statusFilter = el('status-filter');
  const operations = el('operations');
  const requestList = el('request-list');
  const actionLog = el('action-log');
  const toggleLog = el('toggle-log');
  const dialog = el('response-dialog');
  const fields = el('response-fields');
  const map = el('response-map');
  const mapContext = map.getContext('2d');
  const terrain = terrainSource.makeTerrain();
  const perimeter = fireData.perimeter(8);
  const sectorPaths = sectors.map(sector => fireData.polygon(sector.points));
  // 分区标记可直接筛选同一分区的行动和资源。
  const markers = sectors.map(sector => {
    const button = element('button', undefined, 'response-marker');
    button.type = 'button';
    button.append(element('strong', sector.name), element('span'));
    button.onclick = () => {
      sectorFilter.value = sectorFilter.value === sector.id ? '' : sector.id;
      setFilter();
    };
    el('sector-markers').append(button);
    return button;
  });
  let expandedLog = false;

  // 以行动进度和受阻状态推导地图标记样式。
  function sectorState(sector) {
    if (board.requests.some(request => request.area === sector.id && needs(request))) return 'gap';
    const entries = board.operations.filter(operation => operation.area === sector.id);
    if (entries.length && entries.every(operation => operationStatus(operation) === 'complete')) return 'complete';
    return entries.some(operation => operationStatus(operation) !== 'pending') ? 'active' : 'pending';
  }

  // 裁切当前底图，绘制示例火场和分区，并同步标记选中位置。
  function drawMap() {
    const width = map.clientWidth;
    const height = map.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (!width || !height) return;
    if (map.width !== Math.round(width * dpr) || map.height !== Math.round(height * dpr)) {
      map.width = Math.round(width * dpr);
      map.height = Math.round(height * dpr);
    }

    const focus = width < 525 ? { x: 354, y: 55, w: 725, h: 500 } : { x: 150, y: 60, w: 997, h: 510 };
    mapContext.setTransform(width / focus.w * dpr, 0, 0, height / focus.h * dpr, 0, 0);
    mapContext.translate(-focus.x, -focus.y);
    mapContext.drawImage(terrain, 0, 0);
    mapContext.fillStyle = '#0c151d42';
    mapContext.fillRect(0, 0, terrain.width, terrain.height);

    mapContext.fillStyle = '#d4533640';
    mapContext.strokeStyle = '#ff9473b7';
    mapContext.lineWidth = 2.25;
    mapContext.fill(perimeter);
    mapContext.stroke(perimeter);

    const selection = sectorFilter.value;
    sectors.forEach((sector, index) => {
      const state = sectorState(sector);
      const palette = colors[state];
      const path = sectorPaths[index];
      const selected = selection === sector.id;
      mapContext.globalAlpha = selection && !selected ? .62 : 1;
      mapContext.fillStyle = palette.fill;
      mapContext.strokeStyle = selected ? '#f6f5ed' : palette.line;
      mapContext.lineWidth = selected ? 2.8 : 1.75;
      mapContext.fill(path);
      mapContext.stroke(path);
      if (state === 'gap') {
        mapContext.save();
        mapContext.clip(path);
        mapContext.strokeStyle = '#ffcb8455';
        mapContext.lineWidth = 1;
        mapContext.beginPath();
        for (let x = 180; x < 1200; x += 13) {
          mapContext.moveTo(x, 580);
          mapContext.lineTo(x + 550, 30);
        }
        mapContext.stroke();
        mapContext.restore();
      }
      mapContext.globalAlpha = 1;

      const marker = markers[index];
      marker.style.left = (sector.x - focus.x) / focus.w * 100 + '%';
      const markerY = width < 525 && sector.id === 'north' ? 191 : sector.y;
      marker.style.top = (markerY - focus.y) / focus.h * 100 + '%';
      marker.dataset.state = state;
      marker.setAttribute('aria-pressed', selected);
      marker.lastElementChild.textContent = { gap: '待补资源', active: '行动中', complete: '已完成', pending: '待开始' }[state];
    });

    mapContext.textAlign = 'center';
    mapContext.font = '600 15px "PingFang SC", sans-serif';
    mapContext.strokeStyle = '#152220';
    mapContext.lineWidth = 4;
    mapContext.fillStyle = '#d3dfd8';
    mapContext.strokeText('观测火场', 544, 397);
    mapContext.fillText('观测火场', 544, 397);
  }

  // 从完整看板汇总完成行动、活跃队伍和资源缺口。
  function renderMetrics() {
    const completed = board.operations.filter(operation => operationStatus(operation) === 'complete').length;
    const activeTeams = new Set(board.operations.filter(operation => ['active', 'blocked'].includes(operationStatus(operation))).map(operation => operation.team));
    el('sector-count').textContent = sectors.length;
    el('team-count').textContent = activeTeams.size;
    el('done-count').textContent = completed + ' / ' + board.operations.length;
    el('shortage-count').textContent = board.requests.filter(needs).length;
  }

  // 按分区及状态筛选行动，并把需要优先关注的状态排在前面。
  function renderOperations() {
    const shown = board.operations.filter(operation =>
      (!sectorFilter.value || operation.area === sectorFilter.value) &&
      (!statusFilter.value || operationStatus(operation) === statusFilter.value));
    shown.sort((a, b) => statusOrder[operationStatus(a)] - statusOrder[operationStatus(b)]);

    operations.replaceChildren(...shown.map(operation => {
      const state = operationStatus(operation);
      const row = element('tr');
      const name = element('td');
      name.append(element('strong', operation.title), element('span', sectorName(operation.area), 'operation-area'));
      const progress = element('progress');
      progress.max = 100;
      progress.value = operation.progress;
      progress.setAttribute('aria-label', operation.title + '进度');
      const value = element('td', undefined, 'operation-progress');
      value.append(progress, element('span', operation.progress + '%'));
      const status = element('td');
      status.append(element('span', statusLabels[state], 'operation-status ' + state));
      const action = element('td');
      const edit = element('button', '更新', 'response-text');
      edit.type = 'button';
      edit.setAttribute('aria-label', '更新' + operation.title);
      edit.onclick = () => openOperation(operation);
      action.append(edit);
      row.append(name, element('td', operation.team), value, status, action);
      return row;
    }));
    el('operations-empty').hidden = shown.length > 0;
  }

  // 按分区显示物资需求与到位量，并标明是否还有缺口。
  function renderRequests() {
    const shown = board.requests.filter(request => !sectorFilter.value || request.area === sectorFilter.value);
    shown.sort((a, b) => Number(needs(b)) - Number(needs(a)));
    if (!shown.length) {
      requestList.replaceChildren(element('p', '该分区暂无资源需求。', 'response-empty'));
      return;
    }
    requestList.replaceChildren(...shown.map(request => {
      const unit = unitOf(request.item);
      const short = gap(request);
      const article = element('article', undefined, 'request-entry');
      const header = element('div', undefined, 'request-row');
      const name = element('h3', request.item);
      const amount = short > 0 ? '缺 ' + short + ' ' + unit : '已补足';
      const shortage = element('span', amount, 'request-shortage ' + (short > 0 ? 'has-gap' : 'fulfilled'));
      header.append(name, shortage);
      const counts = element('div', undefined, 'request-row request-counts');
      counts.append(element('span', sectorName(request.area)), element('span', '到位 ' + request.delivered + ' / ' + request.requested + ' ' + unit));
      const progress = element('progress', undefined, short > 0 ? 'request-progress short' : 'request-progress');
      progress.max = request.requested;
      progress.value = request.delivered;
      progress.setAttribute('aria-label', request.item + '到位数量');
      const button = element('button', '更新需求', 'response-text request-update');
      button.type = 'button';
      button.setAttribute('aria-label', '更新' + sectorName(request.area) + request.item + '需求');
      button.onclick = () => openRequest(request);
      article.append(header, counts, progress, button);
      return article;
    }));
  }

  const dateFormat = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });

  // 根据展开状态显示近期记录或完整操作日志。
  function renderLog() {
    const records = expandedLog ? board.log : board.log.slice(0, 3);
    actionLog.replaceChildren(...records.map(record => {
      const row = element('li');
      const time = element('time', dateFormat.format(new Date(record.at)));
      time.dateTime = record.at;
      row.append(time, element('strong', record.title), element('p', record.detail));
      return row;
    }));
    toggleLog.textContent = expandedLog ? '收起' : '全部记录';
    toggleLog.setAttribute('aria-expanded', expandedLog);
  }

  // 同步分区相关列表与地图状态。
  function setFilter() {
    el('response-map-selection').textContent = sectorFilter.value ? sectorName(sectorFilter.value) : '全部分区';
    drawMap();
    renderOperations();
    renderRequests();
  }

  // 刷新看板各依赖区域，供表单保存和跨标签页变更共用。
  function renderBoard() {
    renderMetrics();
    setFilter();
    renderLog();
  }

  // 先读取其他标签页可能写入的最新记录，再按 ID 插入或更新并追加操作日志。
  function save(collection, entry, title, detail, focusId) {
    if (storageAvailable) {
      try {
        board = readBoard() ?? board;
      } catch {
        usePageOnlyStorage();
      }
    }
    const entries = board[collection];
    const index = entries.findIndex(item => item.id === entry.id);
    if (index === -1) entries.unshift(entry);
    else entries[index] = entry;
    board.log.unshift({ at: new Date().toISOString(), title, detail });
    if (storageAvailable) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(board));
      } catch {
        usePageOnlyStorage();
      }
    }
    dialog.close();
    renderBoard();
    el('response-announcement').textContent = title + '，' + detail;
    el(focusId).focus();
  }

  // 用值和显示名称对填充表单下拉项。
  function fillSelect(select, options) {
    options.forEach(([value, label]) => select.add(new Option(label, value)));
  }

  const sectorOptions = sectors.map(sector => [sector.id, sector.name]);
  fillSelect(sectorFilter, [['', '全部分区'], ...sectorOptions]);
  // 从链接恢复指定分区，便于在地图、简报和响应页之间跳转。
  const requestedSector = new URLSearchParams(location.search).get('sector');
  if (sectors.some(sector => sector.id === requestedSector)) sectorFilter.value = requestedSector;

  // 按字段规格动态创建表单值、输入约束和标签，供两种录入对话框共用。
  function field(label, name, { type = 'text', value, options, min, max, maxLength } = {}) {
    const wrapper = element('label', undefined, 'response-field');
    const input = element(options ? 'select' : 'input');
    wrapper.append(element('span', label), input);
    if (options) {
      fillSelect(input, options);
    } else {
      input.type = type;
      if (min !== undefined) input.min = min;
      if (max !== undefined) input.max = max;
      if (maxLength !== undefined) input.maxLength = maxLength;
    }
    input.name = name;
    input.required = type !== 'checkbox';
    if (value !== undefined) {
      if (type === 'checkbox') input.checked = value;
      else input.value = value;
    }
    if (type === 'checkbox') wrapper.classList.add('response-check');
    fields.append(wrapper);
    return input;
  }

  // 在打开另一条记录前清空旧字段，并更新对话框名称。
  function prepareDialog(title) {
    el('response-dialog-title').textContent = title;
    fields.replaceChildren();
  }

  // 编辑行动时保留原 ID、校验标题，并使完成进度与受阻状态一致。
  function openOperation(operation) {
    prepareDialog(operation ? '更新行动' : '记录行动');
    const title = field('行动名称', 'title', { value: operation?.title, maxLength: 36 });
    const area = field('响应分区', 'area', { options: sectorOptions, value: operation?.area ?? (sectorFilter.value || sectors[0].id) });
    const team = field('责任队伍', 'team', { options: teams.map(name => [name, name]), value: operation?.team });
    const progress = field('进度（%）', 'progress', { type: 'number', min: 0, max: 100, value: operation?.progress ?? 0 });
    const blocked = field('行动受阻', 'blocked', { type: 'checkbox', value: operation?.blocked ?? false });
    const syncBlocked = () => {
      blocked.disabled = Number(progress.value) === 100;
      if (blocked.disabled) blocked.checked = false;
    };
    syncBlocked();
    progress.oninput = syncBlocked;
    title.oninput = () => title.setCustomValidity('');
    el('response-form').onsubmit = event => {
      event.preventDefault();
      if (!title.value.trim()) {
        title.setCustomValidity('请输入行动名称。');
        title.reportValidity();
        return;
      }
      const entry = {
        id: operation?.id ?? crypto.randomUUID(), title: title.value.trim(), area: area.value,
        team: team.value, progress: Number(progress.value), blocked: blocked.checked,
      };
      save('operations', entry, (operation ? '更新行动：' : '记录行动：') + entry.title,
        sectorName(entry.area) + ' · ' + entry.team + ' · 进度 ' + entry.progress + '% · ' + statusLabels[operationStatus(entry)], 'add-operation');
    };
    dialog.showModal();
    title.focus();
  }

  // 录入资源时按需求量约束到位量，并把表单值转成数值写回看板。
  function openRequest(request) {
    prepareDialog(request ? '更新资源需求' : '记录资源需求');
    const item = field('资源类型', 'item', { options: resources.map(resource => [resource.name, resource.name]), value: request?.item });
    const area = field('响应分区', 'area', { options: sectorOptions, value: request?.area ?? (sectorFilter.value || sectors[0].id) });
    const requested = field('需求数量', 'requested', { type: 'number', min: 1, max: 500, value: request?.requested ?? 1 });
    const delivered = field('到位数量', 'delivered', { type: 'number', min: 0, max: requested.value, value: request?.delivered ?? 0 });
    requested.oninput = () => { delivered.max = requested.value; };
    el('response-form').onsubmit = event => {
      event.preventDefault();
      const entry = {
        id: request?.id ?? crypto.randomUUID(), item: item.value, area: area.value,
        requested: Number(requested.value), delivered: Number(delivered.value),
      };
      save('requests', entry, (request ? '更新资源：' : '记录资源：') + entry.item,
        sectorName(entry.area) + ' · 到位 ' + entry.delivered + ' / ' + entry.requested + ' ' + unitOf(entry.item), 'add-request');
    };
    dialog.showModal();
    item.focus();
  }

  sectorFilter.onchange = setFilter;
  statusFilter.onchange = renderOperations;
  toggleLog.onclick = () => {
    expandedLog = !expandedLog;
    renderLog();
  };
  el('add-operation').onclick = () => openOperation();
  el('add-request').onclick = () => openRequest();
  el('close-response-dialog').onclick = () => dialog.close();
  el('cancel-response-dialog').onclick = () => dialog.close();
  // 接收同源页面的看板更新并读取最新记录。
  window.addEventListener('storage', event => {
    if (event.key !== storageKey || !storageAvailable) return;
    try {
      board = readBoard() ?? initialBoard();
      renderBoard();
    } catch {
      usePageOnlyStorage();
    }
  });
  renderBoard();
  new ResizeObserver(drawMap).observe(map);
})();
