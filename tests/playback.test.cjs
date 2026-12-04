// 验证示例回放、连续火线、人工派遣及路网覆盖约束。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// 用沙箱读取脚本导出的全局模块，为各测试注入所需的最小依赖。
const load = (filename, symbol, globals) => vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, '..', filename), 'utf8') + '\n' + symbol + ';', globals,
);

// 用轻量画布路径替身记录线段，便于直接断言火线插值位置。
class TestPath {
  points = [];
  moveTo(...point) { this.points.push(point); }
  lineTo(...point) { this.points.push(point); }
  rect() {}
  closePath() {}
}

test('historical fire geometry and metrics vary within a minute and stay continuous at observation times', () => {
  const { perimeterPointsAt, sampleAt } = load('fire-data.js', 'fireData', { Path2D: TestPath });
  assert.equal(sampleAt(360).area, 864);
  assert.equal(sampleAt(390).area, 974);
  assert.equal(sampleAt(420).area, 1084);
  assert.notDeepEqual(perimeterPointsAt(390.1), perimeterPointsAt(390.9));
  assert.ok(Math.abs(perimeterPointsAt(419.99)[0][0] - perimeterPointsAt(420)[0][0]) < .02);
});

test('forecast contours interpolate between neighbouring cell arrival times', () => {
  const { traceArrival } = load('spread.js', 'spreadModel', {
    terrainSource: { world: { width: 1200, height: 680 } }, Path2D: TestPath,
  });
  const field = new Float64Array([0, 10, 0, 10]);
  const lineAt = minutes => traceArrival(field, minutes, 2, 2, 8).border.points
    .filter(([, y]) => y >= 4 && y <= 12).map(([x]) => x);
  assert.ok(lineAt(5).includes(8));
  assert.ok(lineAt(5.5).some(x => Math.abs(x - 8.4) < 1e-10));

  const barrier = traceArrival(new Float64Array([0, Infinity]), 9, 2, 1, 8);
  assert.ok(barrier.border.points.every(([x]) => x <= 8));
});

test('changing wind at the playhead preserves the visible front and changes its future advance', () => {
  const { traceArrival } = load('spread.js', 'spreadModel', {
    terrainSource: { world: { width: 1200, height: 680 } }, Path2D: TestPath,
  });
  const original = new Float64Array([0, 10, 0, 10]);
  const slower = new Float64Array([0, 20, 0, 20]);
  const historical = [{ minute: 5, field: original }];
  const contour = (field, time, past) => traceArrival(field, time, 2, 2, 8, past).border.points;
  assert.deepEqual(contour(slower, 5, historical), contour(original, 5));
  const newFace = contour(slower, 8, historical).filter(([, y]) => y >= 4 && y <= 12);
  assert.ok(newFace.some(([x]) => Math.abs(x - 8.8) < 1e-9));
});

// 从首报、人工派遣到返航验证同一时钟下的状态，并覆盖超出机场范围的情况。
test('only the reporting aircraft is airborne until a covered base gets a manual order', () => {
  const operationsReplay = load('operations-replay.js', 'operationsReplay');
  const { prepare, dispatch, sample, trail, planned } = load('flight-replay.js', 'flightReplay', { operationsReplay });
  const scale = 12.7;
  const { origin } = operationsReplay.prepare(null, scale);
  const aircraft = prepare(scale, origin);
  assert.equal(origin.name, '西林机场');
  assert.equal(aircraft.length, 9);
  const heavy = aircraft.filter(flight => flight.type === 'heavy');
  assert.equal(heavy.length, 2);
  assert.equal(aircraft.filter(flight => sample(flight, 480)).length, 1);
  assert.equal(aircraft.filter(flight => sample(flight, 960)).length, 1);
  assert.equal(sample(aircraft[0], 480).status, '发现火情并上报');
  assert.deepEqual(sample(aircraft[0], 960).point, sample(aircraft[0], 960.25).point);
  const point = [493, 389];
  const order = dispatch(heavy[0], origin, point, 480, scale);
  assert.equal(order.base, origin);
  assert.equal(sample(order, 479), null);
  assert.deepEqual(sample(order, 480).point, origin.point);
  assert.deepEqual(planned(sample(order, 480))[0], origin.point);
  const moving = sample(order, 481.25);
  assert.notDeepEqual(moving.point, sample(order, 481.5).point);
  assert.deepEqual(trail(moving).at(-1), moving.point);
  const onSite = sample(order, order.arrived + .5);
  assert.deepEqual(onSite.point, point);
  assert.equal(onSite.releasing, true);
  assert.equal(sample(heavy[1], order.arrived), null);
  assert.equal(sample(order, order.returning + .5).status, '返航');
  assert.equal(sample(order, order.end), null);
  assert.equal(dispatch(heavy[1], origin, [-2496, -2065], 480, scale), null);
  const moved = { ...operationsReplay.report, point: operationsReplay.airports.at(-1).point };
  const newOrigin = operationsReplay.prepare(null, scale, moved).origin;
  assert.equal(newOrigin.id, 'A08');
  assert.deepEqual(sample(prepare(scale, newOrigin, moved)[0], 480).flight.target, moved.point);
  const outside = { ...moved, point: [-10000, -10000] };
  assert.equal(operationsReplay.prepare(null, scale, outside).origin, undefined);
  assert.equal(prepare(scale, undefined, outside).filter(flight => sample(flight, 480)).length, 0);
});

test('a response route snaps to reachable roads and respects one-way streets', () => {
  const { roadGraph, planRoad, engineAt, prepare, airports, report } = load('operations-replay.js', 'operationsReplay');
  const graph = roadGraph({
    points: [[0, 0], [100, 0], [100, 100], [0, 100]],
    ways: [{ nodes: [0, 1, 2], id: 8, kind: 'primary', oneway: 1 },
      { nodes: [2, 3, 0], id: 9, kind: 'secondary', oneway: 1 }],
  });
  const route = planRoad(graph, 0, [75, 90], 1);
  assert.deepEqual([...route.ways], [8, 8, 9]);
  assert.deepEqual([...route.points.at(-1)], [75, 100]);
  assert.equal(route.accessGap, 10);
  const unit = { route, start: 483 };
  assert.equal(engineAt(unit, 482).speed, 0);
  const [x, y] = engineAt(unit, 483.03).point;
  assert.ok(Math.abs(x - 20) < 1e-9);
  assert.equal(y, 0);
  assert.equal(engineAt(unit, 489).fighting, true);
  assert.equal(airports.length, 8);
  assert.equal(airports.filter(site => site.radius === 8).length, 4);
  const { origin } = prepare(null, 12.7);
  assert.ok(Math.hypot(origin.point[0] - report.point[0], origin.point[1] - report.point[1]) * 12.7 < origin.radius * 1000);
});

// 用地理距离、行政边界和道路邻近关系核对内置演练机场布局。
test('roadside airport coverage overlaps only between adjacent sites on the corridor', () => {
  const { airports, report } = load('operations-replay.js', 'operationsReplay');
  const scale = Math.sqrt(1284 * 10000 / 1244) / 8;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * scale / 1000;
  const covering = airports.filter(site => distance(site.point, report.point) < site.radius);
  assert.deepEqual(Array.from(covering, site => site.id), ['A01']);
  const overlaps = [];
  for (const [i, a] of airports.entries()) {
    for (const b of airports.slice(i + 1)) {
      const depth = a.radius + b.radius - distance(a.point, b.point);
      if (depth > 0) {
        assert.ok(depth < 3.5, a.id + ' / ' + b.id + ' overlap is too large');
        overlaps.push(a.id + '/' + b.id);
      }
    }
  }
  assert.deepEqual(overlaps, ['A01/A03', 'A01/A06', 'A02/A03', 'A02/A08', 'A04/A05', 'A05/A06', 'A06/A07']);

  const readMap = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'maps', name), 'utf8'));
  const local = readMap('linfen-roads.json');
  const project = ([lon, lat]) => [
    600 + (lon - 110.91) * 111320 * Math.cos(35.925 * Math.PI / 180) / scale,
    340 - (lat - 35.925) * 111320 / scale,
  ];
  const roads = readMap('linfen-corridor-roads.json').map(([, points]) => points.map(project));
  const districts = readMap('linfen-boundary.json').geometry.coordinates.map(polygon => polygon.map(ring => ring.map(project)));
  local.ways.filter(way => !way.tunnel && way.name === '台乡线').forEach(way =>
    roads.push(way.nodes.map(index => project(local.points[index]))));
  function distanceToEdge(point, from, to) {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const squaredLength = dx * dx + dy * dy;
    if (!squaredLength) return distance(point, from);
    const t = Math.min(1, Math.max(0, ((point[0] - from[0]) * dx + (point[1] - from[1]) * dy) / squaredLength));
    return distance(point, [from[0] + t * dx, from[1] + t * dy]);
  }
  function contains([x, y], ring) {
    let within = false;
    for (let i = 1; i < ring.length; i += 1) {
      const [ax, ay] = ring[i - 1];
      const [bx, by] = ring[i];
      if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) within = !within;
    }
    return within;
  }
  for (const site of airports) {
    const roadside = roads.some(road => road.some((point, i) => i > 0 && distanceToEdge(site.point, road[i - 1], point) < .12));
    assert.ok(roadside, site.id + ' is more than 120 metres from its road');
    assert.ok(districts.some(([boundary, ...holes]) => contains(site.point, boundary) &&
      !holes.some(hole => contains(site.point, hole))), site.id + ' lies outside Linfen');
  }
});

test('playback follows elapsed time, advances between whole minutes, and clamps at the end', () => {
  let now = 0;
  let scheduled;
  const states = [];
  const times = [];
  const { create, formatClock } = load('playback-clock.js', 'minutePlayback', {
    performance: { now: () => now },
    requestAnimationFrame: callback => { scheduled = callback; return 1; },
    cancelAnimationFrame: () => { scheduled = undefined; },
  });
  const playback = create({ onTime: time => times.push(time), onState: value => states.push(value) });
  const advance = milliseconds => { now += milliseconds; scheduled(now); };
  playback.play(480, 490);
  advance(250);
  advance(1250);
  assert.equal(times[0], 480.25);
  assert.equal(times[1], 481.5);
  assert.equal(formatClock(times[1]), '08:01');
  advance(10000);
  assert.equal(times.at(-1), 490);
  assert.deepEqual(states, [true, false]);
  assert.equal(playback.playing, false);
});
