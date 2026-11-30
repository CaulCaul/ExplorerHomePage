/* 保留手绘高亮的 SVG 轮廓与位置计算。配合 hand-drawn-hover.css，
 * 可沿用 holes.js 的悬停调度和 --tile-stroke-start/end 动画进度。
 */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const INK_SIZE = 80;
  const INK_PAD = 16; /* 48px 图标孔在 80×80 的笔迹视口中居中 */
  /* 两段分别裁剪，让交叉的笔锋各自按落笔顺序显现。底部 x=32 到 x=34 共用一段接缝。 */
  const INK_JOIN_LENGTH = 2;
  const INK_SECTIONS = [
    {
      centerline: `M 43.3 5.6
        C 36.5 7.3 24 12.1 18.3 16.7
        C 11.3 22.5 6.3 31.1 5 40.7
        C 3.9 48.7 5.4 57.4 10.2 63
        C 15.1 68.8 23.6 72 32 72 H 34`,
      outline: `M 43.3 5.6
        C 36.3 6.4 23.4 10.8 17.4 15.6
        C 10 21.5 4.7 30.4 3.3 40.5
        C 2.1 48.8 3.6 58 8.9 64.1
        C 14.3 70.5 23.2 74 32 74 H 34 V 70 H 32
        C 24 70 16 67.1 11.5 61.9
        C 7.2 56.8 5.7 48.6 6.7 40.9
        C 7.9 31.8 12.5 23.4 19.2 17.8
        C 24.7 13.2 36.7 8.2 43.3 5.6 Z`
    },
    {
      centerline: `M 32 72 H 34
        C 43.4 72 54.6 70.2 62.7 63.3
        C 69.6 57.4 74.3 48.4 74.8 39
        C 75.2 31.3 72.8 23.3 67.8 17.8
        C 61.7 11.1 51.7 8.1 42.3 8.2
        C 31.6 8.3 21.6 11.2 12.8 16.2`,
      outline: `M 32 74 H 34
        C 43.6 74 55.3 71.9 63.8 64.6
        C 71.1 58.4 75.9 49 76.4 39.1
        C 76.9 31 74.3 22.6 68.9 16.8
        C 62.4 9.6 52 6.6 42.3 6.8
        C 31.4 7 21 10.1 12.8 16.2
        C 22.1 12.3 31.8 9.6 42.3 9.6
        C 51.4 9.6 61 12.6 66.7 18.8
        C 71.3 24 73.6 31.6 73.2 38.9
        C 72.6 47.8 68.2 56.5 61.6 62
        C 53.9 68.5 43.1 70 34 70 H 32 Z`
    }
  ];
  let nextInkId = 0;

  function create(decor) {
    const inkId = ++nextInkId;
    const el = document.createElementNS(NS, 'svg');
    el.setAttribute('class', 'tile-ink');
    el.setAttribute('viewBox', `0 0 ${INK_SIZE} ${INK_SIZE}`);
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = INK_SECTIONS.map(function ({ centerline, outline }, index) {
      const clipId = `tile-ink-clip-${inkId}-${index}`;
      return `<clipPath id="${clipId}"><path d="${outline}"/></clipPath>
        <path class="tile-ink-stroke" d="${centerline}" pathLength="1" fill="none"
          stroke="currentColor" stroke-width="4.4" clip-path="url(#${clipId})"/>`;
    }).join('');
    decor.prepend(el);
    const [first, second] = el.querySelectorAll('.tile-ink-stroke');
    const firstLength = first.getTotalLength();
    const secondLength = second.getTotalLength();
    const totalLength = firstLength + secondLength - INK_JOIN_LENGTH;
    first.style.setProperty('--ink-section-start', '0');
    first.style.setProperty('--ink-section-scale', totalLength / firstLength);
    second.style.setProperty('--ink-section-start', (firstLength - INK_JOIN_LENGTH) / totalLength);
    second.style.setProperty('--ink-section-scale', totalLength / secondLength);
    return el;
  }

  function position(el, hole) {
    const { x, y, w, h } = hole;
    const left = x - INK_PAD;
    const top = y - INK_PAD;
    const width = w + INK_PAD * 2;
    const height = h + INK_PAD * 2;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    el.style.width = width + 'px';
    el.style.height = height + 'px';
    return { left, top, right: left + width, bottom: top + height };
  }

  window.EHP.tileInk = { create, position };
})();
