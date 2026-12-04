// 汇总示例卫星、可见光、红外、气象和地面回报，输出可追溯的热点研判。
const intelSource = (() => {
  'use strict';

  const sources = {
    satellite: { label: '卫星影像', short: '卫星', color: '#9ab9e8' },
    camera: { label: '无人机镜头', short: '无人机', color: '#9ddbcf' },
    thermal: { label: '热读数', short: '热读数', color: '#ffab85' },
    weather: { label: '天气数据', short: '天气', color: '#b4c9eb' },
    report: { label: '现场报告', short: '现场', color: '#e6c48c' },
  };
  const urgency = {
    priority: { label: '优先复核', order: 0 },
    verify: { label: '待确认', order: 1 },
    watch: { label: '持续观察', order: 2 },
  };
  // 复用热成像分析结果，把热点投影到演练地图，并构建统一排序的情报记录。
  function build(terrain) {
    const { width, height, crop, analyze } = thermalSource;
    const thermal = analyze(terrain);
    const { surveyData, thermalPixels } = thermal;
    const toWorld = (x, y) => [crop.x + x / width * crop.width, crop.y + y / height * crop.height];
    const { snapshots } = fireData;
    const texts = {
      'H-01': '背风坡',
      'H-02': '林缘沟谷',
      'H-03': '裸岩坡',
    };
    const pointCatalog = surveyData.at(-1).anomalies.map(item => ({
      id: item.sector.id,
      name: item.sector.name,
      label: texts[item.sector.id],
      position: toWorld(item.x, item.y),
    }));

    // 将各来源的同日钟点换算成分钟，供时间排序和筛选。
    function minuteOf(time) {
      const [hour, minute] = time.split(':').map(Number);
      return hour * 60 + minute;
    }

    // 固定来源记录与模拟红外架次一并按观测时间排序。证据关联以热点 ID 为键。
    const feed = [
      { id: 'R-01', time: '15:35', source: 'report', title: '清水河裸岩坡巡查', origin: '联合巡护组', detail: '裸岩坡向阳，地面巡查在视线可达范围内未见烟迹。', marks: { 'H-03': 'counter' } },
      { id: 'W-01', time: '15:45', source: 'weather', title: '山谷气象站观测', origin: '松岭气象站', detail: '风吹向东北，在较早架次与卫星过境之间提供天气背景。', wind: 22, temp: 23, humidity: 39 },
      { id: 'S-01', time: '16:00', source: 'satellite', title: '卫星过境观测', origin: '模拟卫星场景 S-01', detail: '本次解译边界与北部林区相邻，可用于核对热点相对位置。', frame: 8, marks: { 'H-01': 'context' } },
      { id: 'C-01', time: '16:12', source: 'camera', title: '背风坡可见光镜头', origin: 'FL–07 同架次', detail: '背风坡影像解译到薄烟。石桥沟谷受到林冠遮挡，可见光画面无法判断沟底。', marks: { 'H-01': 'support', 'H-02': 'context' } },
      { id: 'R-02', time: '16:18', source: 'report', title: '北侧巡护组回报', origin: '松岭一队', detail: '在地面观察位置看到背风坡附近断续烟迹，请求进一步复核。', marks: { 'H-01': 'support' } },
      { id: 'W-02', time: '16:26', source: 'weather', title: '山谷气象站更新', origin: '松岭气象站', detail: '东北向气流仍是当前主要天气背景。', wind: snapshots[8].wind, temp: 24, humidity: 35 },
      ...surveyData.flatMap((scan, index) => minuteOf(scan.time) >= minuteOf('15:35') ? [{
        id: 'T-' + (index + 1), time: scan.time, source: 'thermal', title: '红外温度栅格', origin: 'FL–07 同架次',
        detail: '与周边相比的温差由该架次温度栅格计算。', index, readings: scan.anomalies,
      }] : []),
    ].sort((a, b) => minuteOf(a.time) - minuteOf(b.time));
    feed.forEach(record => { record.minute = minuteOf(record.time); });
    const times = [...new Set(feed.map(record => record.time))];
    const latestTime = times.at(-1);
    const enabled = new Set(Object.keys(sources));

    // 按选中的来源和最近一小时筛选信号，提取天气与卫星记录，计算热点优先级。
    function fuse(asOf = latestTime, enabledSources = enabled) {
      const minute = minuteOf(asOf);
      const records = feed.filter(record => enabledSources.has(record.source) && record.minute <= minute && record.minute > minute - 60);
      const last = source => records.findLast(record => record.source === source);
      const thermal = last('thermal');
      const alerts = pointCatalog.flatMap(point => {
        const recent = source => records.findLast(record => record.source === source && record.marks?.[point.id]);
        const reading = thermal?.readings.find(reading => reading.sector.id === point.id);
        const report = recent('report');
        const camera = recent('camera');
        const satellite = recent('satellite');
        const surfaceSignal = report?.marks[point.id];
        // 把同平台的红外和可见光归为一类支持，再与地面报告交叉验证。
        const airborne = camera?.marks[point.id] === 'support' || (reading?.contrast ?? 0) >= 28;
        const platforms = Number(airborne) + Number(surfaceSignal === 'support');
        if (!reading && !platforms) return [];
        const rating = surfaceSignal === 'counter' ? 'watch' :
          (reading?.contrast ?? 0) >= 50 && platforms >= 2 ? 'priority' : platforms > 0 ? 'verify' : 'watch';
        const evidence = [reading && thermal, camera, report, satellite].filter(Boolean);
        return [{ ...point, rating, reading, evidence, platforms, counter: surfaceSignal === 'counter' }];
      });
      alerts.sort((a, b) => urgency[a.rating].order - urgency[b.rating].order || b.platforms - a.platforms ||
        (b.reading?.contrast ?? 0) - (a.reading?.contrast ?? 0));
      return { records, alerts, weather: last('weather'), satellite: last('satellite') };
    }

    return { feed, times, latestTime, pointCatalog, thermalPixels, thermal, fuse };
  }

  return { sources, urgency, build };
})();
