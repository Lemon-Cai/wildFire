// 演练机场覆盖、消防站出车以及可沿路网回放的地面响应任务。
const operationsReplay = (() => {
  'use strict';

  // 默认事件的首报时刻、火点和执行发现任务的巡检机。
  const report = { minute: 480, point: [477, 408], aircraft: 'FL–07' };
  // 机场使用地图平面坐标，服务半径单位为公里。
  const airports = [
    { id: 'A01', name: '西林机场', point: [323, 241], radius: 8 },
    { id: 'A02', name: '北岭机场', point: [-648, -2126], radius: 12 },
    { id: 'A03', name: '高崖机场', point: [-460, -680], radius: 8 },
    { id: 'A04', name: '石桥机场', point: [1606, -953], radius: 12 },
    { id: 'A05', name: '青溪机场', point: [1697, 355], radius: 8 },
    { id: 'A06', name: '南谷机场', point: [981, 1455], radius: 12 },
    { id: 'A07', name: '清河机场', point: [-357, 1841], radius: 8 },
    { id: 'A08', name: '西坡机场', point: [-2496, -2065], radius: 12 },
  ];
  const stations = [
    { id: 'S01', name: '西林 119 消防站', hint: [205, 380] },
    { id: 'S02', name: '青溪 119 消防站', hint: [900, 516] },
  ];
  const assignments = [
    { id: 'FT–01', station: 'S01', start: 483, target: [362, 267], role: '西段地面灭火' },
    { id: 'FT–02', station: 'S02', start: 485, target: [720, 319], role: '东北段地面灭火' },
    { id: 'FT–03', station: 'S02', start: 488, target: [783, 395], role: '南段地面灭火' },
  ];
  const roadSpeeds = { motorway: 53, trunk: 46, primary: 40, secondary: 35, tertiary: 32 };
  const gap = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const heading = (a, b) => (Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI + 360) % 360;

  // 把路径折线转换为带起止分钟的航段。比例尺给出每平面单位米数，速度使用公里/小时。
  function track(points, speeds, scale) {
    let duration = 0;
    let metres = 0;
    const legs = [];
    for (let i = 1; i < points.length; i += 1) {
      const from = points[i - 1];
      const to = points[i];
      const distance = gap(from, to) * scale;
      if (distance < .01) continue;
      const speed = typeof speeds === 'number' ? speeds : speeds[i - 1];
      const start = duration;
      duration += distance * .06 / speed;
      metres += distance;
      legs.push({ from, to, start, end: duration, speed, heading: heading(from, to) });
    }
    return { points, legs, duration, metres };
  }

  // 选择给定时刻所在的航段，线性插值位置并返回该段的航向和速度。
  function onTrack(route, minute) {
    const elapsed = Math.max(0, Math.min(route.duration, minute));
    const leg = route.legs.find(item => item.end >= elapsed) ?? route.legs.at(-1);
    if (!leg) return { point: route.points[0], heading: 0, speed: 0 };
    const fraction = (elapsed - leg.start) / (leg.end - leg.start);
    return {
      point: leg.from.map((value, i) => value + (leg.to[i] - value) * fraction),
      heading: leg.heading,
      speed: elapsed === route.duration ? 0 : leg.speed,
    };
  }

  // The map's OSM way nodes are shared at road junctions. Preserve one-way restrictions at both ends.
  function roadGraph(data) {
    const edges = Array.from({ length: data.points.length }, () => []);
    for (const way of data.ways) {
      const speed = roadSpeeds[way.kind] ?? (way.kind.endsWith('_link') ? 25 : 22);
      const roadside = !way.tunnel && !way.kind.endsWith('_link') && !['motorway', 'trunk'].includes(way.kind);
      way.nodes.slice(1).forEach((b, i) => {
        const a = way.nodes[i];
        const length = gap(data.points[a], data.points[b]);
        if (!length) return;
        if (way.oneway !== -1) edges[a].push({ to: b, length, speed, roadside, way: way.id });
        if (way.oneway !== 1) edges[b].push({ to: a, length, speed, roadside, way: way.id });
      });
    }
    return { edges, points: data.points };
  }

  // 把消防站的预设位置吸附到可行车路网节点，保留后续寻路需要的节点索引。
  function mapStation(graph, station) {
    let index = -1;
    let nearest = Infinity;
    graph.points.forEach((point, i) => {
      if (!graph.edges[i].some(edge => edge.roadside)) return;
      const distance = gap(point, station.hint);
      if (distance < nearest) [nearest, index] = [distance, i];
    });
    return { ...station, index, point: graph.points[index] };
  }

  // 从消防站遍历有向路网，以行车时间累加代价，并寻找最接近任务点的可达节点。
  function planRoad(graph, start, target, scale) {
    if (start < 0) return null;
    const { edges, points } = graph;
    const times = new Float64Array(points.length).fill(Infinity);
    const previous = [];
    const pending = new Set([start]);
    times[start] = 0;
    let best;
    while (pending.size) {
      let node;
      for (const candidate of pending) {
        if (node === undefined || times[candidate] < times[node]) node = candidate;
      }
      pending.delete(node);
      const [x, y] = points[node];
      for (const edge of edges[node]) {
        const [nextX, nextY] = points[edge.to];
        const travel = edge.length * scale * .06 / edge.speed;
        if (edge.roadside) {
          const dx = nextX - x;
          const dy = nextY - y;
          const progress = Math.max(0, Math.min(1, ((target[0] - x) * dx + (target[1] - y) * dy) / edge.length ** 2));
          const point = [x + dx * progress, y + dy * progress];
          const distance = gap(point, target) * scale;
          const cost = distance + 12 * (times[node] + travel * progress);
          if (!best || cost < best.cost) best = { node, edge, point, distance, cost };
        }
        const arrival = times[node] + travel;
        if (arrival < times[edge.to]) {
          times[edge.to] = arrival;
          previous[edge.to] = { node, edge };
          pending.add(edge.to);
        }
      }
    }
    if (!best) return null;
    const route = [best.point, points[best.node]];
    const speeds = [best.edge.speed];
    const ways = [best.edge.way];
    for (let i = best.node; i !== start;) {
      const step = previous[i];
      i = step.node;
      route.push(points[i]);
      speeds.push(step.edge.speed);
      ways.push(step.edge.way);
    }
    return { ...track(route.reverse(), speeds.reverse(), scale), ways: ways.reverse(), accessGap: best.distance };
  }

  // 使用以米换算的平面距离检查某一点是否位于机场服务半径内。
  function covers(base, point, scale) {
    return Boolean(base && gap(base.point, point) * scale <= base.radius * 1000);
  }

  // 选取覆盖火点的最近机场，并按当前火点位置生成路网可达的消防车任务。
  function prepare(roads, scale, incident = report) {
    const origin = airports.filter(base => covers(base, incident.point, scale))
      .sort((a, b) => gap(a.point, incident.point) - gap(b.point, incident.point))[0];
    if (!roads) return { origin, stations: [], engines: [] };
    const graph = roadGraph(roads);
    const startPoints = stations.map(station => mapStation(graph, station));
    const engines = assignments.flatMap(unit => {
      const station = startPoints.find(item => item.id === unit.station);
      const target = unit.target.map((value, axis) => value + incident.point[axis] - report.point[axis]);
      const route = planRoad(graph, station.index, target, scale);
      return route && (incident === report || route.accessGap <= 1500) ? [{ ...unit, target, station, route }] : [];
    });
    return { origin, stations: startPoints.filter(station => station.point), engines };
  }

  // 根据时间轴区分待出车、沿路出车和抵达后的演练灭火状态。
  function engineAt(unit, minute) {
    const elapsed = minute - unit.start;
    const state = onTrack(unit.route, elapsed);
    const status = elapsed < 0 ? '待出车' : elapsed < unit.route.duration ? '沿公路出警' : '到位 · 地面灭火';
    return { ...state, speed: elapsed < 0 ? 0 : state.speed, unit, status, altitude: 7, time: minute, fighting: elapsed >= unit.route.duration };
  }

  return { airports, report, covers, prepare, track, onTrack, heading, roadGraph, planRoad, engineAt };
})();
