// 示例事件的小时观测、关注区以及供连续回放使用的火场边界。
const fireData = (() => {
  'use strict';

  // 固定观测样本记录每小时的面积、风和边界形态参数，其他视图共享同一示例。
  const snapshots = [
    { area: 42, direction: '东', wind: 10, zones: 0, angle: -.08 },
    { area: 106, direction: '东', wind: 12, zones: 0, angle: -.15 },
    { area: 184, direction: '东', wind: 13, zones: 0, angle: -.17 },
    { area: 298, direction: '东北偏东', wind: 17, zones: 1, angle: -.34 },
    { area: 462, direction: '东北偏东', wind: 18, zones: 1, angle: -.38 },
    { area: 640, direction: '东北', wind: 21, zones: 2, angle: -.55 },
    { area: 864, direction: '东北', wind: 22, zones: 2, angle: -.59 },
    { area: 1084, direction: '东北', wind: 23, zones: 2, angle: -.61 },
    { area: 1284, direction: '东北', wind: 24, zones: 3, angle: -.63 },
    { area: 1448, direction: '北', wind: 21, zones: 3, angle: -1.31 },
    { area: 1562, direction: '北', wind: 18, zones: 3, angle: -1.44 },
    { area: 1610, direction: '东北', wind: 14, zones: 3, angle: -.66 },
    { area: 1628, direction: '东北', wind: 11, zones: 3, angle: -.57 },
  ];

  // 以平面坐标保存演练关注区轮廓，供渲染与触及时间计算。
  const regions = [
    { name: '北部林区', x: 604, y: 168, points: [[490, 215], [504, 156], [534, 141], [565, 105], [637, 119], [662, 164], [649, 204], [675, 221], [657, 259], [599, 248], [559, 259]] },
    { name: '石桥村', x: 904, y: 207, points: [[824, 179], [873, 154], [925, 159], [972, 194], [978, 235], [930, 264], [893, 249], [852, 268], [832, 235]] },
    { name: '青溪镇', x: 890, y: 416, points: [[810, 394], [828, 371], [874, 363], [906, 367], [925, 392], [966, 408], [986, 447], [956, 479], [912, 473], [884, 452], [840, 454], [806, 429]] },
  ];

  // 把点序列闭合为画布路径，供填充、描边和格心判定使用。
  function polygon(points) {
    const path = new Path2D();
    points.forEach(([x, y], i) => i === 0 ? path.moveTo(x, y) : path.lineTo(x, y));
    path.closePath();
    return path;
  }

  // 在相邻小时观测之间插值连续数值，并保留当前观测的离散字段。
  function sampleAt(minutes) {
    const time = Math.max(0, Math.min(snapshots.length - 1, minutes / 60));
    const frame = Math.floor(time);
    const current = snapshots[frame];
    const next = snapshots[Math.min(frame + 1, snapshots.length - 1)];
    const mix = key => current[key] + (next[key] - current[key]) * (time - frame);
    return { ...current, frame, area: mix('area'), wind: mix('wind'), angle: mix('angle') };
  }

  // 预先生成可复用的火场边缘采样角和扰动，避免播放时随机闪动。
  const outlineFactors = Array.from({ length: 112 }, (_, i) => {
    const angle = i * 2 * Math.PI / 112;
    const texture = 1 + .10 * Math.sin(5 * angle + .45) + .08 * Math.cos(9 * angle + .35)
      + .043 * Math.sin(17 * angle + .20) + .027 * Math.cos(33 * angle + .55)
      + .026 * Math.sin(51 * angle + .2);
    return [227 * Math.cos(angle) * texture, 112 * Math.sin(angle) * texture, Math.max(0, -Math.sin(angle))];
  });

  // 把火场面积换算为线性尺度，再用时间插值后的位移和旋转更新轮廓。
  function perimeterPointsAt(minutes) {
    const progress = Math.sqrt(sampleAt(minutes).area / 1284);
    const turn = Math.max(0, Math.min(snapshots.length - 1, minutes / 60) - 8);
    return outlineFactors.map(([u, v, north]) => {
      return [
        464 + progress * (122 + .88 * u + .47 * v),
        397 + progress * (-70 - .43 * u + .9 * v) - turn * north * 6,
      ];
    });
  }

  const perimeterAt = minutes => polygon(perimeterPointsAt(minutes));
  const perimeter = index => perimeterAt(index * 60);

  // 这些手绘线稿用于合成底图的道路及巡查轨迹场景。
  const mainRoad = new Path2D('M -15 562 L 62 544 Q 87 532 109 527 L 150 505 180 498 232 459 272 454 295 433 337 428 360 402 381 402 420 376 449 384 481 372 513 387 536 378 559 394 590 390 609 411 643 410 668 426 703 419 744 435 790 425 821 437 851 423 886 427 926 414 961 423 983 415 1035 448 1100 441 1142 476 1208 459');
  const ridgeRoad = new Path2D('M 293 432 L 330 375 329 339 353 302 342 271 367 246 398 237 418 210 459 200 476 178 528 169 551 148 591 152 632 132 675 140 708 118 749 126 766 111 807 128 854 109 916 124 948 101 981 105 1001 86 1060 89 1093 67 1150 73 1210 47');
  const eastRoad = new Path2D('M 1011 -10 L 991 47 972 84 981 110 952 144 962 166 931 184 921 226 890 254 886 275 866 303 893 336 882 368 887 428 870 450 892 480 875 515 897 553 888 586 913 627 899 690');
  const trail = new Path2D('M 444 383 L 415 343 430 314 415 273 440 258 471 264 486 244 514 250 552 223 570 232 594 208 622 202 647 178 M 667 427 L 654 464 677 494 641 519 645 559 611 584 620 623 604 681');

  return { snapshots, regions, polygon, perimeter, perimeterAt, perimeterPointsAt, sampleAt, mainRoad, ridgeRoad, eastRoad, trail };
})();
