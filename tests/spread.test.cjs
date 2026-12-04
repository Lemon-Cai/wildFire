// 在无浏览器环境下验证蔓延求解与时间边界。小网格和固定输入便于从公式核对到达时间。
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// 测试直接使用页面部署的 Wasm 二进制，通过与页面相同的内存绑定调用求解器。
const read = (name, encoding) => fs.readFileSync(path.join(__dirname, '..', name), encoding);
const binary = read('wasm/spread.wasm');
const wasmModule = new WebAssembly.Module(binary);
const modelCode = read('spread-wasm.js', 'utf8') + '\nspreadWasm.bind(wasmModule);\n' + read('spread.js', 'utf8');
const { createLandscape, compileWeather, solveArrival, weatherAt, areaAt, project, changeWind, withPerimeter,
  withBarriers, localTime, withObservation, scoreObservation } = vm.runInNewContext(
  modelCode + '\nspreadModel;',
  { wasmModule, crypto: webcrypto, terrainSource: { world: { width: 1200, height: 680 } } },
);

const calm = { direction: 0, speed: 0, humidity: 35, temp: 24 };
// 为传播测试生成默认平地和均匀燃料，个别情形再覆盖需要验证的参数。
function grid(width, height, options = {}) {
  return createLandscape({
    width, height, metersPerCell: 14,
    elevations: Array(width * height).fill(0),
    fuels: Array(width * height).fill(1),
    ...options,
  });
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `Expected ${expected}; got ${actual}`);
}

test('the offline preview embeds the deployed Wasm binary byte for byte', () => {
  const encoded = vm.runInNewContext(read('wasm/spread-file.js', 'utf8') + '\nfirelineSpreadWasmBase64;');
  assert.deepEqual(Buffer.from(encoded, 'base64'), binary);
});

test('level ground uses the true orthogonal and diagonal distances', () => {
  const arrival = solveArrival(grid(3, 3), [4], compileWeather(calm));
  near(arrival[1], 10);
  near(arrival[3], 10);
  near(arrival[0], 10 * Math.SQRT2);
  near(arrival[8], 10 * Math.SQRT2);
});

test('wind uses km/h converted to m/s and map bearings clockwise from north', () => {
  const field = grid(3, 3);
  const east = solveArrival(field, [4], compileWeather({ ...calm, speed: 36, direction: 90 }));
  near(east[5], 10 / Math.exp(.1783 * 10));
  near(east[3], 10 * Math.exp(.1783 * 10));
  const north = solveArrival(field, [4], compileWeather({ ...calm, speed: 36, direction: 0 }));
  assert.ok(north[1] < north[7]);
  near(north[1], east[5]);
});

test('signed grades and both ends of the fuel edge affect travel time', () => {
  const hillside = grid(2, 1, { elevations: [0, 7] });
  const phases = compileWeather(calm);
  const gradeFactor = Math.exp(3.533 * .5 ** 1.2);
  near(solveArrival(hillside, [0], phases)[1], 10 / gradeFactor);
  near(solveArrival(hillside, [1], phases)[0], 10 * gradeFactor);
  const mixed = grid(2, 1, { fuels: [1, .5] });
  near(solveArrival(mixed, [0], phases)[1], 15);
});

test('a different spread rate can use the same arrival solver', () => {
  const landscape = grid(2, 1, { fuels: [1, 2], rateOfSpread: fuel => fuel * 2 });
  near(solveArrival(landscape, [0], compileWeather(calm))[1], 5.25);
});

test('nonburnable seeds, diagonal corners and riverbanks cannot transmit surface spread', () => {
  const phases = compileWeather(calm);
  const wall = grid(2, 2, { fuels: [1, 0, 0, 1] });
  assert.equal(solveArrival(wall, [0], phases)[3], Infinity);
  const invalid = grid(2, 2, { elevations: [0, NaN, NaN, 0] });
  assert.equal(solveArrival(invalid, [0], phases)[3], Infinity);
  const oppositeBanks = grid(2, 1, { riverBanks: [-4, 4] });
  assert.equal(solveArrival(oppositeBanks, [0], phases)[1], Infinity);
  const water = grid(2, 1, { fuels: [0, 1] });
  const arrival = solveArrival(water, [0], phases);
  assert.equal(arrival[0], 0);
  assert.equal(arrival[1], Infinity);
});

// 分别验证水域绕行、隔离带阻断和标注时刻之前的到达结果。
test('mapped isolation lines and water close spread edges at their recorded time', () => {
  const phases = compileWeather(calm);
  const line = { type: 'break', points: [[21, 0], [21, 42]], minute: 495 };
  const landscape = grid(5, 3);
  const apply = (marks, seed = 5) => {
    const model = withBarriers({ landscape }, marks, 480, 5, 3, 14);
    return solveArrival(landscape, [seed], phases, 1, Infinity, model.edgeClosures);
  };
  const before = apply([]);
  const after = apply([line]);
  near(after[6], before[6]);
  assert.equal(after[7], Infinity);
  assert.equal(after[12], Infinity);
  near(apply([{ ...line, minute: 515 }])[7], before[7]);
  const water = { type: 'water', points: [[35, 21]], radius: 8, minute: 480 };
  assert.equal(apply([water])[7], Infinity);
  assert.ok(Number.isFinite(apply([{ ...water, radius: 2 }])[9]));
  assert.equal(apply([{ ...water, radius: 2 }])[7], Infinity);
});

// 同一次边传播跨过风况切换时，应使用两段天气所完成的传播量。
test('the edge keeps its progress when the wind changes in transit', () => {
  const weather = compileWeather({ ...calm, changes: [{ minute: 4, direction: 90, speed: 36 }] });
  const actual = solveArrival(grid(2, 1), [0], weather)[1];
  near(actual, 4 + 6 / Math.exp(.1783 * 10));
  assert.equal(weatherAt(weather, 3.999).speed, 0);
  assert.equal(weatherAt(weather, 4).direction, 90);
  assert.throws(() => compileWeather({ ...calm, changes: [{ minute: 4 }, { minute: 2 }] }), { name: 'RangeError' });
});

test('manual wind changes preserve past arrivals and replace the rest of the weather timeline', () => {
  const weather = { ...calm, changes: [{ minute: 12, speed: 18, direction: 90 }, { minute: 50, speed: 0 }] };
  const before = compileWeather(weather);
  const after = compileWeather(changeWind(weather, 15, { speed: 48, direction: 270 }));
  const strip = grid(7, 1);
  const original = solveArrival(strip, [3], before);
  const revised = solveArrival(strip, [3], after);
  for (let i = 0; i < original.length; i += 1) {
    if (original[i] <= 15) near(revised[i], original[i]);
  }
  assert.ok(revised[0] < original[0]);
  assert.ok(revised[6] > original[6]);
  assert.equal(weatherAt(after, 14.99).direction, 90);
  assert.equal(weatherAt(after, 50).direction, 270);
  assert.equal(weatherAt(compileWeather(changeWind(weather, 0, { speed: 0, direction: 0 })), 60).speed, 0);
});

test('a wet scenario slows spread, histograms exclude seeds and horizons are exact', () => {
  const strip = grid(3, 1);
  const dry = solveArrival(strip, [0, 0], compileWeather(calm), 1, 10);
  assert.equal(dry[2], Infinity);
  assert.equal(areaAt(dry, 0, 2), 0);
  assert.equal(areaAt(dry, 9.99, 2), 0);
  assert.equal(areaAt(dry, 10, 2), 2);
  const humid = solveArrival(strip, [0], compileWeather({ ...calm, humidity: 80 }));
  assert.ok(humid[1] > dry[1]);
});

test('the five-scenario envelope and region ETA use their earliest arrivals', () => {
  const forecast = project({
    landscape: grid(3, 1), seeds: [0], calibration: { rateScale: 1 }, regionCells: [[0], [2], []],
  }, { ...calm, direction: 90, changes: [{ minute: 4, speed: 36 }] });
  assert.equal(forecast.arrivals.length, 5);
  forecast.earliest.forEach((time, cell) => assert.equal(time, Math.min(...forecast.arrivals.map(field => field[cell]))));
  assert.equal(forecast.zones[0].earliest, 0);
  assert.equal(forecast.zones[1].nominal, forecast.arrivals[0][2]);
  assert.equal(forecast.zones[1].earliest, forecast.earliest[2]);
  assert.equal(forecast.zones[2].earliest, Infinity);
});

test('an earlier perimeter reseeds the same landscape and projects beyond the default six-hour window', () => {
  const model = { landscape: grid(4, 1, { metersPerCell: 196 }), seeds: [2], calibration: { rateScale: 1 }, regionCells: [[3]] };
  const perimeter = { east: 8, south: 8 };
  const context = {
    save() {},
    resetTransform() {},
    restore() {},
    isPointInPath(path, x, y) { return x < path.east && y < path.south; },
  };
  const early = withPerimeter(model, context, perimeter);
  assert.equal(early.landscape, model.landscape);
  assert.deepEqual(model.seeds, [2]);
  assert.deepEqual([...early.seeds], [0]);
  assert.equal(project(early, calm).arrivals[0][3], Infinity);
  const morning = project(early, calm, 14 * 60);
  near(morning.arrivals[0][3], 420);
  assert.equal(localTime(morning.zones[0].nominal, 8 * 60), '15:00');
});

test('observed fire areas accumulate and validation excludes already confirmed cells', () => {
  const model = { landscape: grid(150, 85), seeds: [0], calibration: { rateScale: 2 } };
  const context = {
    save() {},
    resetTransform() {},
    restore() {},
    isPointInPath(path, x, y, fillRule) {
      return fillRule === 'evenodd' && y === 4 && x >= path[0] && x <= path[1];
    },
  };
  const first = withObservation(model, context, [[12, 20]]);
  assert.deepEqual([...first.seeds], [1, 2]);
  assert.equal(first.calibration.rateScale, 1);
  const later = withObservation(first, context, [[20, 28], [44, 44]]);
  assert.deepEqual([...later.seeds], [1, 2, 3, 5]);
  assert.deepEqual([...first.seeds], [1, 2]);
  const score = scoreObservation([0, 0, 0, 9, 10, 12], later.seeds, 10);
  assert.equal(score.predictedCount, 2);
  assert.equal(score.observedCount, 2);
  assert.equal(score.iou, 1 / 3);
  assert.throws(() => withObservation(first, context, [[1, 2]]), /未覆盖传播格心/);
});
