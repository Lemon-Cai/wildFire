// 各演练页面共享的连续分钟时钟，可暂停、变速及从指定时刻继续。
const minutePlayback = (() => {
  'use strict';

  // 界面显示整数分钟，内部时钟仍保留小数用于连续渲染。
  function formatClock(minutes) {
    const minute = Math.floor(minutes);
    return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  }

  // 每个播放器只维护一个动画帧句柄，并通知调用者当前时刻与播放状态。
  function create({ onTime, onState = () => {}, minutesPerSecond = 1 }) {
    let frame = null;

    // 取消下一次动画帧，按需通知界面已暂停。
    function pause() {
      if (frame === null) return;
      cancelAnimationFrame(frame);
      frame = null;
      onState(false);
    }

    // 按实际经过的毫秒换算演练分钟，帧率变化时仍保持相同播放速率。
    function play(start, end, speed = 1) {
      if (frame !== null) cancelAnimationFrame(frame);
      const nextRate = minutesPerSecond * speed / 1000;
      const anchor = performance.now();
      const step = now => {
        const current = Math.min(end, start + Math.max(0, now - anchor) * nextRate);
        onTime(current);
        if (frame === null) return;
        if (current >= end) pause();
        else frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
      onState(true);
    }

    return { play, pause, get playing() { return frame !== null; } };
  }

  // 指针拖动可定位到小数分钟，键盘方向键按整分钟移动。
  function bindSlider(slider, seek) {
    slider.addEventListener('input', () => seek(Number(slider.value)));
    slider.addEventListener('keydown', event => {
      const delta = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
      if (delta === undefined) return;
      event.preventDefault();
      seek(Math.round(Number(slider.value)) + delta);
    });
  }

  return { create, bindSlider, formatClock };
})();
