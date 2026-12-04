// 绑定 C++ 求解器。共享线性内存仅在一次调用内有效，返回的结果由 JavaScript 持有。
const spreadWasm = (() => {
  'use strict';

  const directions = 8;
  const pageBytes = 65_536;
  let wasm;
  let freeOffset;
  let customRate;
  let loading;

  function bind(module) {
    const imports = {
      env: { custom_rate(fuel, grade) {
        const result = customRate(fuel, grade);
        return Number.isFinite(result) ? result : NaN;
      } },
      // WASI SDK 使用浏览器的随机数初始化运行时栈保护。
      wasi_snapshot_preview1: { random_get(offset, length) {
        crypto.getRandomValues(new Uint8Array(wasm.memory.buffer, offset, length));
        return 0;
      } },
    };
    wasm = new WebAssembly.Instance(module, imports).exports;
    wasm._initialize();
    freeOffset = wasm.__heap_base.value;
  }

  // HTTP 模式直接读取二进制。file:// 模式使用构建时由同一二进制生成的脚本。
  async function bytes() {
    if (location.protocol !== 'file:') {
      const response = await fetch('wasm/spread.wasm?v=1');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    }
    const script = document.createElement('script');
    script.src = 'wasm/spread-file.js?v=1';
    try {
      await new Promise((resolve, reject) => {
        script.onload = resolve;
        script.onerror = () => reject(new Error('Unable to read local Wasm bytes'));
        document.head.append(script);
      });
      return Uint8Array.from(atob(globalThis.firelineSpreadWasmBase64), char => char.charCodeAt(0));
    } finally {
      script.remove();
      delete globalThis.firelineSpreadWasmBase64;
    }
  }

  function load() {
    return loading ??= (async () => {
      try {
        bind(await WebAssembly.compile(await bytes()));
        return true;
      } catch (error) {
        console.error('Unable to initialize the fire spread engine:', error);
        const message = document.getElementById('scene-loader') ?? document.createElement('p');
        message.setAttribute('role', 'alert');
        message.textContent = '火势求解模块加载失败，请确认 Wasm 文件可访问后刷新页面。';
        if (!message.isConnected) document.querySelector('main').prepend(message);
        return false;
      }
    })();
  }

  // 浮点和堆记录都按 8 字节对齐。内存扩容会替换 ArrayBuffer，因此使用指针传递并在读取结果时重取视图。
  function workspace(layout, run) {
    if (!wasm) throw new Error('The fire spread engine is not initialized');
    const base = freeOffset;
    let end = base;
    const offsets = layout.map(([Type, length]) => {
      const offset = Math.ceil(end / 8) * 8;
      end = offset + length * Type.BYTES_PER_ELEMENT;
      return offset;
    });
    const extra = end - wasm.memory.buffer.byteLength;
    if (extra > 0) wasm.memory.grow(Math.ceil(extra / pageBytes));
    freeOffset = end;
    try {
      layout.forEach(([Type, length, values], index) => {
        if (values) new Type(wasm.memory.buffer, offsets[index], length).set(values);
      });
      return run(offsets);
    } finally {
      freeOffset = base;
    }
  }

  function copy(Type, offset, length) {
    return new Type(wasm.memory.buffer, offset, length).slice();
  }

  function numericGrid(values) {
    return ArrayBuffer.isView(values) ? values : Float64Array.from(values, value => Number.isFinite(value) ? value : NaN);
  }

  function buildLandscape({ width, height, metersPerCell, elevations, fuels, riverBanks, rateOfSpread }) {
    const size = width * height;
    const edges = size * directions;
    const layout = [
      [Float64Array, size, numericGrid(elevations)], [Float64Array, size, numericGrid(fuels)],
      [Float64Array, riverBanks ? size : 0, riverBanks],
      [Int32Array, edges], [Float64Array, edges],
    ];
    return workspace(layout, ([heights, fuel, banks, targets, times]) => {
      const previous = customRate;
      customRate = rateOfSpread;
      try {
        wasm.build_landscape(width, height, metersPerCell, heights, fuel, riverBanks ? banks : 0,
          Number(rateOfSpread !== undefined), targets, times);
        return { size, targets: copy(Int32Array, targets, edges), edgeTimes: copy(Float64Array, times, edges) };
      } finally {
        customRate = previous;
      }
    });
  }

  // 一次传入地形、天气和种子，执行单情景或五情景推演。附加行保存逐格最早到达时间。
  function solve({ size, targets, edgeTimes }, seeds, phases, rateScale, cutoff, edgeClosures, scenarioCount) {
    const edges = size * directions;
    if (targets.length !== edges || edgeTimes.length !== edges || (edgeClosures && edgeClosures.length !== edges)) {
      throw new RangeError('Invalid spread edge buffers');
    }
    const weather = phases.flatMap(phase => [phase.until, phase.direction, phase.speed, phase.humidity, phase.temp]);
    const rowCount = scenarioCount === 1 ? 1 : scenarioCount + 1;
    const layout = [
      [Int32Array, edges, targets], [Float64Array, edges, edgeTimes],
      [Int32Array, seeds.length, seeds], [Float64Array, weather.length, weather],
      [Float64Array, edgeClosures ? edges : 0, edgeClosures], [Float64Array, size * rowCount],
      // 每个天气段的结束分钟及八个方向系数，每个候选堆记录占两个双精度数的空间。
      [Float64Array, phases.length * (1 + directions)], [Float64Array, 2 * (edges + seeds.length)],
    ];
    return workspace(layout, ([graph, times, initial, phaseData, closures, result, factors, queue]) => {
      wasm.solve_spread(size, graph, times, initial, seeds.length, phaseData, phases.length, rateScale, cutoff,
        edgeClosures ? closures : 0, scenarioCount, result, factors, queue);
      return Array.from({ length: rowCount }, (_, i) => copy(Float64Array, result + i * size * 8, size));
    });
  }

  return { bind, load, buildLandscape, solve };
})();
