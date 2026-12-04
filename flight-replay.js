// 演练无人机从机巢待命、接单到返航的时间轴状态。采样可用于播放、拖动回放和多画面。
const flightReplay = (() => {
  'use strict';

  const { track, onTrack, heading: bearing } = operationsReplay;
  // 固定演练机号和机型。待命飞机只有收到任务才产生可播放的航程。
  const roster = [
    { id: 'FL–07', type: 'quad', color: '#b3f4dc', role: '巡检发现与火情上报' },
    { id: 'FL–08', type: 'quad', color: '#fce4a6', role: '火场边缘测绘' },
    { id: 'FL–09', type: 'quad', color: '#f9bc9e', role: '东北火线巡查' },
    { id: 'FL–10', type: 'quad', color: '#c4deff', role: '村界巡查' },
    { id: 'FL–11', type: 'quad', color: '#dce5b2', role: '南侧沟谷复查' },
    { id: 'FL–12', type: 'quad', color: '#d7caf7', role: '山脊通信中继' },
    { id: 'FL–13', type: 'heavy', color: '#9addff', role: '大型投放无人机', height: 125 },
    { id: 'FL–14', type: 'heavy', color: '#7de0d5', role: '大型投放无人机', height: 135 },
    { id: 'FL–15', type: 'quad', color: '#f4d4bb', role: '消防进场道路巡查' },
  ];

  // 从机场经一个中间转向点到任务位置，用同一平面比例计算航段时间。
  function makeIngress(base, destination, speed, scale) {
    const [x, y] = base.point;
    const corridor = [x + (destination[0] - x) * .42, y + (destination[1] - y) * .58];
    return track([base.point, corridor, destination], speed, scale);
  }

  // 基于当前火情与覆盖机场初始化机队。只有执行发现任务的巡检机具有初始航线。
  function prepare(scale, base, incident = operationsReplay.report) {
    return roster.map(flight => {
      if (!base || flight.id !== incident.aircraft) return { ...flight, base, start: Infinity };
      const target = incident.point;
      const destination = [target[0] + 12, target[1] - 35];
      const ingress = makeIngress(base, destination, 71, scale);
      return { ...flight, base, target, destination, height: 180, start: incident.minute - 13,
        ingress, arrived: incident.minute - 13 + ingress.duration, reported: incident.minute, end: Infinity };
    });
  }

  // 验证大型机和任务点覆盖范围，生成进场、到点停留、返航三个时段。
  function dispatch(flight, base, target, start, scale) {
    if (flight.type !== 'heavy' || !operationsReplay.covers(base, target, scale)) return null;
    const ingress = makeIngress(base, target, 63, scale);
    const egress = track([...ingress.points].reverse(), 63, scale);
    const arrived = start + ingress.duration;
    const returning = arrived + 5;
    return { ...flight, base, target, destination: target, start, ingress, egress, arrived, returning, end: returning + egress.duration };
  }

  // 将给定时间分到进场或返航航段。返回空值表示已到任务区并停留。
  function legAt(flight, minute) {
    if (minute < flight.arrived) return { route: flight.ingress, elapsed: minute - flight.start, inbound: true };
    if (minute >= flight.returning) return { route: flight.egress, elapsed: minute - flight.returning, inbound: false };
    return null;
  }

  // 按演练时刻读取位置、航向、地速和任务状态。待命、出动前和返航完成后没有在空样本。
  function sample(flight, minute) {
    if (!flight.ingress || minute < flight.start || minute >= flight.end) return null;
    const leg = legAt(flight, minute);
    if (leg) {
      const state = onTrack(leg.route, leg.elapsed);
      const airborne = leg.inbound ? leg.elapsed : leg.route.duration - leg.elapsed;
      const climb = Math.max(0, Math.min(1, airborne / Math.min(1.4, leg.route.duration)));
      return { ...state, flight, lift: 8 + (flight.height - 8) * climb, time: minute,
        status: leg.inbound ? '沿规划航线进场' : '返航', observing: climb > .2 };
    }
    const releasing = flight.type === 'heavy' && minute < flight.arrived + 2;
    const status = releasing ? '到点 · 模拟投放与观测' : flight.type === 'heavy' ? '到点 · 火场观测' :
      minute < flight.reported + 2 ? '发现火情并上报' : '悬停观测';
    return { flight, point: flight.destination, lift: flight.height, heading: bearing(flight.destination, flight.target),
      speed: 0, time: minute, status, releasing, observing: true };
  }

  // 将已飞过的当前航段均匀采样为地图航迹。
  function trail({ flight, time }, count = 24) {
    const leg = legAt(flight, time);
    if (!leg) return [];
    return Array.from({ length: count + 1 }, (_, i) => onTrack(leg.route, leg.elapsed * i / count).point);
  }

  // 给地图提供当前航段的完整规划线。
  function planned({ flight, time }) {
    return legAt(flight, time)?.route.points ?? [];
  }

  return { prepare, dispatch, sample, trail, planned };
})();
