// 将火线、地形影像和设备状态组合为演练无人机画面，供单机及多画面监看。
const operationsCamera = (() => {
  'use strict';

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  // 一次创建离屏画布，多路画面共享底图和同一时间轴的火场内容。
  function create(terrain, regionalMap) {
    const scene = document.createElement('canvas');
    scene.width = terrain.width;
    scene.height = terrain.height;
    const context = scene.getContext('2d');
    let sensorMode;
    let customFront;

    // 按可见光、热成像或灰阶模式处理底图颜色。热成像底色来自演练栅格。
    function paintBase(output, image, x, y, width, height) {
      output.save();
      if (sensorMode !== 'terrain') {
        output.filter = sensorMode === 'thermal' ? 'grayscale(1) brightness(.48)' : 'grayscale(1) brightness(.69)';
      }
      output.drawImage(image, x, y, width, height);
      output.restore();
    }

    // 将观测或推演火场画入指定画布，各传感器模式使用相应颜色和光晕。
    function paintFront(output, perimeter, projection) {
      const thermal = sensorMode === 'thermal';
      const visible = sensorMode === 'terrain';
      output.save();
      output.fillStyle = visible ? '#773c2d89' : thermal ? '#c33d16b0' : '#dededed0';
      output.strokeStyle = visible ? '#ff9a65' : thermal ? '#ffebac' : '#fff';
      output.shadowColor = visible ? '#fa653480' : '#ffdc98bb';
      output.shadowBlur = visible ? 3 : 10;
      output.lineWidth = visible ? 4 : 7;
      if (projection) {
        output.fill(projection.interior);
        output.stroke(projection.border);
      }
      if (perimeter) {
        output.fill(perimeter);
        output.stroke(perimeter);
      }
      output.restore();
    }

    // 刷新局部画布和模拟处置标记。自定义火场的火线保留单独的平面偏移，供各路取景使用。
    function drawScene(mode, perimeter, projection, operations, offset) {
      sensorMode = mode;
      customFront = offset && projection ? { offset, projection } : null;
      context.clearRect(0, 0, scene.width, scene.height);
      paintBase(context, terrain, 0, 0, scene.width, scene.height);
      if (mode === 'thermal') {
        context.fillStyle = '#30155279';
        context.fillRect(0, 0, scene.width, scene.height);
      }
      if (!offset) paintFront(context, perimeter, projection);
      context.save();
      context.strokeStyle = mode === 'terrain' ? '#b4edefbf' : '#c9fbffb0';
      context.lineWidth = 4;
      for (const { point, heading } of operations) {
        const azimuth = heading * Math.PI / 180;
        context.beginPath();
        context.moveTo(...point);
        context.lineTo(point[0] + Math.sin(azimuth) * 24, point[1] - Math.cos(azimuth) * 24);
        context.stroke();
      }
      context.restore();
    }

    // 按无人机高度、位置和航段状态确定取景窗。局部画布外补用区域影像。
    function drawFeed(output, state) {
      const { width, height } = output.canvas;
      const transit = state.speed > 0;
      const target = transit ? state.point : state.flight.target;
      const focus = transit ? target : target.map((value, i) => value * .68 + state.point[i] * .32);
      const span = clamp(260 + state.lift * .58, 315, 560);
      const rise = span * height / width;
      const left = focus[0] - span / 2;
      const top = focus[1] - rise / 2;
      const local = left >= 0 && top >= 0 && left + span <= scene.width && top + rise <= scene.height;
      const cropped = local || !regionalMap;
      const west = cropped ? clamp(left, 0, scene.width - span) : left;
      const north = cropped ? clamp(top, 0, scene.height - rise) : top;
      const dx = width / span;
      const dy = height / rise;
      output.save();
      output.setTransform(dx, 0, 0, dy, -west * dx, -north * dy);
      if (!cropped) {
        paintBase(output, regionalMap.image, regionalMap.x, regionalMap.y, regionalMap.width, regionalMap.height);
        if (sensorMode === 'thermal') {
          output.fillStyle = '#30155279';
          output.fillRect(left, top, span, rise);
        }
      }
      output.drawImage(scene, 0, 0);
      if (customFront) {
        output.translate(...customFront.offset);
        paintFront(output, null, customFront.projection);
      }
      output.restore();
    }

    return { drawScene, drawFeed };
  }

  return { create };
})();
