// 响应看板共享的数据规格、默认演练示例和资源状态计算。
const responseData = (() => {
  'use strict';

  // 响应分区同时包含表单用 ID、显示名称和地图范围。
  const sectors = [
    { id: 'north', name: '北部林区', x: 588, y: 156, points: [[408, 191], [476, 117], [547, 91], [650, 102], [719, 154], [708, 224], [648, 273], [551, 262], [468, 282]] },
    { id: 'east', name: '石桥村', x: 902, y: 218, points: [[806, 144], [902, 135], [963, 158], [1020, 214], [994, 285], [924, 326], [845, 303], [779, 254]] },
    { id: 'south', name: '青溪镇', x: 913, y: 411, points: [[791, 365], [851, 340], [936, 344], [1002, 370], [1043, 427], [1006, 482], [927, 507], [837, 489], [772, 436]] },
  ];
  const teams = ['松岭一队', '松岭二队', '石桥应急队', '青溪保障组', '联合巡护组'];
  const resources = [
    { name: '供水车', unit: '辆' },
    { name: '支援小组', unit: '组' },
    { name: '便携水泵', unit: '台' },
    { name: '照明设备', unit: '套' },
    { name: '急救包', unit: '套' },
  ];
  // 浏览器打开新演练看板时的行动、资源需求和交接日志。
  const base = {
    operations: [
      { id: 'OP-1', title: '北侧防线巡检', area: 'north', team: teams[0], progress: 65, blocked: false },
      { id: 'OP-2', title: '前线供水周转', area: 'north', team: teams[1], progress: 35, blocked: true },
      { id: 'OP-3', title: '林缘重点点位巡查', area: 'east', team: teams[2], progress: 75, blocked: false },
      { id: 'OP-4', title: '转移路线核查', area: 'south', team: teams[3], progress: 100, blocked: false },
      { id: 'OP-5', title: '撤离集合点复核', area: 'south', team: teams[3], progress: 100, blocked: false },
      { id: 'OP-6', title: '北部热点复核', area: 'north', team: teams[4], progress: 0, blocked: false },
      { id: 'OP-7', title: '进场通道核查', area: 'east', team: teams[4], progress: 100, blocked: false },
    ],
    requests: [
      { id: 'RS-1', item: '供水车', area: 'north', requested: 3, delivered: 1 },
      { id: 'RS-2', item: '支援小组', area: 'north', requested: 2, delivered: 1 },
      { id: 'RS-3', item: '便携水泵', area: 'east', requested: 2, delivered: 2 },
    ],
    log: [
      { at: '2026-12-02T16:18:00+08:00', title: '前线供水周转受阻', detail: '北部林区 · 松岭二队 · 进度 35%' },
      { at: '2026-12-02T16:14:00+08:00', title: '转移路线核查完成', detail: '青溪镇 · 青溪保障组 · 进度 100%' },
      { at: '2026-12-02T16:09:00+08:00', title: '便携水泵已到位', detail: '石桥村 · 到位 2 / 2 台' },
      { at: '2026-12-02T15:55:00+08:00', title: '北侧防线巡检开始', detail: '北部林区 · 松岭一队' },
    ],
  };

  // 响应页、主工作台和简报通过同一版本化键共享本地数据。
  const storageKey = 'fireline.response.v1';

  // 只接受含行动、资源和日志数组的本地记录。页面决定何时回落到默认演练。
  function readBoard() {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return Array.isArray(saved?.operations) && Array.isArray(saved?.requests) && Array.isArray(saved?.log)
      ? saved : null;
  }

  // 用分区 ID 查询页面显示名称。
  function sectorName(area) {
    return sectors.find(sector => sector.id === area).name;
  }

  // 先判定完成与受阻，再按进度区分进行中和待开始。
  function operationStatus(operation) {
    if (operation.progress === 100) return 'complete';
    if (operation.blocked) return 'blocked';
    return operation.progress > 0 ? 'active' : 'pending';
  }

  // 资源缺口是需求数量减去到位数量，正缺口会进入看板提示。
  const gap = request => request.requested - request.delivered;
  const needs = request => gap(request) > 0;
  const unitOf = item => resources.find(resource => resource.name === item).unit;
  // 每个页面拿到独立的示例副本，避免把临时修改写回默认模板。
  const initialBoard = () => structuredClone(base);

  return { teams, sectors, resources, storageKey, readBoard, initialBoard, sectorName, operationStatus, gap, needs, unitOf };
})();
