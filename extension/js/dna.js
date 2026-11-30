/* 留白区的双螺旋。两条纸带在共同的中心交点合拢并翻面。 */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const STRAND_OFFSET = 76;
  const STRAND_HALF_WIDTH = 16.5;
  const PAIR_HEIGHT = 26;
  const PAIR_SPACING = 75;
  const TOP_OUTER_ROW = 257;
  const BOTTOM_OUTER_ROW = 246;
  /* 从上到下固定各断口的位置，正值使左截较长。 */
  const PAIR_SPLIT_OFFSETS = [0.4, 1, -0.8, 1, -0.9, 0.5];
  const DESIGN_HEIGHT = 560;

  function addSvg(parent, tag, attrs = {}) {
    const element = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
    parent.appendChild(element);
    return element;
  }

  function addMask(defs, id) {
    const el = addSvg(defs, 'mask', {
      id, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse'
    });
    const base = addSvg(el, 'rect', { fill: '#fff' });
    return { el, base };
  }

  function pathCoords(points) {
    return points.map(({ x, y }) => x.toFixed(3) + ' ' + y.toFixed(3)).join('L');
  }

  function closedStrip([left, right]) {
    return 'M' + pathCoords(left) + 'L' + pathCoords([...right].reverse()) + 'Z';
  }

  function atHeight(point, y, slopeX) {
    return { x: point.x + (y - point.y) * slopeX, y };
  }

  function ribbon(side, top, bottom, scaleX, scaleY, halfWidth) {
    const slopeX = scaleX / scaleY;
    const horizontalFold = side > 0;
    const halfHeight = Math.min(-top, bottom);
    const axisOffset = 2 * STRAND_OFFSET * scaleY;
    /* 横向压缩时仍给最外侧的边留一段斜直线接入上下边界。 */
    const rimOffset = Math.min(halfWidth * Math.hypot(1, slopeX) / slopeX,
      halfHeight - axisOffset - halfWidth);
    /* 下层在交点处向左下穿过，上半向右鼓出、下半向左回弯。折痕切线与
       45° 直段的交点决定控制点的位置，两侧的开放端仍落在原来的直线上。 */
    const foldSlope = horizontalFold ? 0 : -0.74;
    const outerOffset = axisOffset + rimOffset;
    const innerOffset = axisOffset - rimOffset;
    const room = horizontalFold ? halfHeight : halfHeight - outerOffset / (1 - foldSlope);
    const depth = Math.min(axisOffset, room - halfWidth / 2);

    function edge(offset, foldHandle, diagonalHandle) {
      const half = [];
      const corner = offset / (1 - foldSlope);
      /* 在折痕切线和斜直线之间画四次贝塞尔。首三个控制点在切线上，末三个在
         斜线上，两端的曲率都自然归零。外缘沿切线走得更远，内缘先转向。 */
      const steps = 48;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        const b1 = 4 * u ** 3 * t;
        const b2 = 6 * u * u * t * t;
        const b3 = 4 * u * t ** 3;
        const b4 = t ** 4;
        const foldTravel = corner * (foldHandle * b1 + b2 + b3 + b4);
        const diagonalTravel = depth * (diagonalHandle * b3 + b4);
        const along = foldTravel + diagonalTravel;
        const across = foldSlope * foldTravel + diagonalTravel;
        half.push(horizontalFold ? { x: slopeX * along, y: across } : { x: slopeX * across, y: along });
      }
      const start = { x: slopeX * (top - side * offset), y: top };
      const end = { x: slopeX * (bottom + side * offset), y: bottom };
      const upper = half.map(({ x, y }) => ({ x: -x, y: -y })).reverse();
      return [start, ...upper, { x: 0, y: 0 }, ...half, end];
    }

    const edges = horizontalFold
      ? [edge(innerOffset, 0.38, 0.60), edge(outerOffset, 0.70, 0.16)]
      : [edge(outerOffset, 0.73, 0.21), edge(innerOffset, 0.92, 0.93)];
    return { edges, outline: 'M' + edges.map(pathCoords).join('M') };
  }

  function edgeXAtHeight(edge, y) {
    const i = edge.findIndex(point => point.y >= y);
    if (i === 0 && edge[0].y === y) return edge[0].x;
    if (i < 1) return NaN;
    const a = edge[i - 1];
    const b = edge[i];
    return a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
  }

  /* 半径为 distance 的圆沿轮廓移动。取它在高度 y 向指定侧伸得最远的点，
     同时记下圆心。在线段端点自然得到圆弧，在直段上得到平行线。 */
  function offsetContact(edge, y, side, distance) {
    const low = y - distance - 1e-8;
    const high = y + distance + 1e-8;
    let best = null;
    for (let i = 1; i < edge.length; i++) {
      const a = edge[i - 1];
      const b = edge[i];
      if (a.y > high) break;
      if (b.y < low) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const footY = Math.max(a.y, Math.min(b.y, y + side * distance * dx / Math.hypot(dx, dy)));
      const footX = a.x + (footY - a.y) * dx / dy;
      const x = footX + side * Math.sqrt(Math.max(0, distance ** 2 - (y - footY) ** 2));
      if (!best || side * (x - best.x) > 0) best = { x, footX, footY };
    }
    return best;
  }

  /* 给相连的孔倒圆角。把两边各多外扩一个圆角半径，其交点就是与原孔缘
     同时相切的圆心。端面很短时，切点会从水平边自然移到键的斜面或圆角。 */
  function roundJunction(edge, faceY, side, vertical, clearance, radius, roomY, cut) {
    const boundary = faceY + vertical * clearance;
    const rim = offsetContact(edge, boundary, side, clearance);
    const normalY = (boundary - rim.footY) / clearance;
    const r = Math.min(radius, roomY / Math.max(1, 1 - vertical * normalY));
    if (r <= 0) return '';
    const distance = clearance + r;
    let y = boundary + vertical * r;
    let rail = offsetContact(edge, y, side, distance);
    let face = { footX: rail.x, footY: faceY };
    const tip = cut?.[vertical < 0 ? 0 : 1];
    if (tip && side * (rail.x - tip.x) > 0) {
      const opposite = cut[vertical < 0 ? 1 : 0].y - vertical * distance;
      /* 沿键端从外到内找第一次相交。完全藏在带孔内的端面没有转角。 */
      const exposed = h => side * (offsetContact(cut, h, side, distance).x -
        offsetContact(edge, h, side, distance).x) >= 0;
      const start = y;
      let outside = start;
      let inside;
      for (let i = 1; i <= 12; i++) {
        const h = start + (opposite - start) * i / 12;
        if (exposed(h)) { inside = h; break; }
        outside = h;
      }
      if (inside === undefined) return '';
      while (Math.abs(inside - outside) > 0.001) {
        const mid = (inside + outside) / 2;
        if (exposed(mid)) inside = mid;
        else outside = mid;
      }
      y = inside;
      rail = offsetContact(edge, y, side, distance);
      face = offsetContact(cut, y, side, distance);
    }
    const tangent = p => ({
      x: rail.x + (p.footX - rail.x) * r / distance,
      y: y + (p.footY - y) * r / distance
    });
    const a = tangent(face);
    const b = tangent(rail);
    const sweep = (a.x - rail.x) * (b.y - y) > (a.y - y) * (b.x - rail.x) ? 1 : 0;
    /* 闭合边经过纸带与键的连接处，隐藏在既有的孔内。 */
    return `M ${a.x} ${a.y} A ${r} ${r} 0 0 ${sweep} ${b.x} ${b.y}
      L ${rail.footX} ${rail.footY} L ${edgeXAtHeight(edge, faceY)} ${faceY} L ${face.footX} ${face.footY} Z`;
  }

  function roundedApertureJoins(far, outlines, rows, halfKey, top, bottom, clearance, gap) {
    const [outer, inner] = far.edges;
    const halfHole = halfKey + clearance;
    const firstGap = rows[0] - halfHole - top;
    const corners = [
      roundJunction(inner, top - clearance, -1, 1, clearance, gap, firstGap / 2),
      roundJunction(outer, top - clearance, 1, 1, clearance, gap, (bottom - top) / 4)
    ];
    rows.forEach((center, i) => {
      const side = center < 0 ? -1 : 1;
      for (const vertical of [-1, 1]) {
        const y = center + vertical * halfHole;
        const neighbor = rows[i + vertical];
        const nextEdge = neighbor === undefined ? (vertical < 0 ? top : bottom) : neighbor - vertical * halfHole;
        corners.push(roundJunction(inner, center + vertical * halfKey, side, vertical, clearance, gap,
          Math.abs(nextEdge - y) / 2, outlines[i].backCut));
      }
    });
    return corners.join('');
  }

  function ribbonSection({ edges }, top, bottom) {
    /* 两条带边的顶点高度各不相同。沿全部顶点高度取中点，键端便能逐段贴着中线。 */
    const heights = new Set([top, bottom]);
    for (const edge of edges) {
      for (const { y } of edge) {
        if (y > top && y < bottom) heights.add(y);
      }
    }
    return [...heights].sort((a, b) => a - b).map(y => {
      const a = edgeXAtHeight(edges[0], y);
      const b = edgeXAtHeight(edges[1], y);
      return { x: (a + b) / 2, y, rightRim: Math.max(a, b) };
    });
  }

  function layoutPairRows(height, scaleY, gap, strokeWidth, endStrokeY) {
    const clearance = gap + strokeWidth / 2;
    /* 两个孔各外扩 clearance，剩下的板材也要有一个标准间距。
       键自身两道 1px 描边之间同样要留足净宽。 */
    const minRowGap = 2 * clearance + gap;
    const minKeyHeight = gap + strokeWidth;
    /* 交点处的下层带边会被上层遮住，最近的键与露出的带尖之间也要留白。 */
    const centerMargin = (clearance + gap) + clearance;
    const topLimit = height / 2 - gap - endStrokeY - clearance;
    const bottomLimit = topLimit - gap;
    const span = bottomLimit - centerMargin;
    const keyHeight = Math.min(Math.max(PAIR_HEIGHT * scaleY, minKeyHeight), (span - 2 * minRowGap) / 3);
    if (keyHeight < minKeyHeight) return null;

    const halfKey = keyHeight / 2;
    const pitch = Math.min(Math.max(PAIR_SPACING * scaleY, keyHeight + minRowGap), (span - keyHeight) / 2);
    const minOuter = centerMargin + halfKey + 2 * pitch;
    const top = Math.min(topLimit - halfKey, Math.max(minOuter, TOP_OUTER_ROW * scaleY));
    const bottom = Math.min(bottomLimit - halfKey, Math.max(minOuter, BOTTOM_OUTER_ROW * scaleY));
    return { halfKey, rows: [-top, -top + pitch, -top + 2 * pitch, bottom - 2 * pitch, bottom - pitch, bottom] };
  }

  function pairPaths(splitOffset, left, right, y, dy, slopeX, clearance, strokeWidth) {
    const top = y - dy;
    const bottom = y + dy;
    const leftRoot = ribbonSection(left, top, bottom);
    const rightRoot = ribbonSection(right, top, bottom);
    /* 水平量换成斜切边的法向间距，孔缘位于两截之间。 */
    const slant = Math.hypot(1, slopeX);
    const inset = clearance * slant;
    const leftLimit = Math.max(...leftRoot.map(p => p.rightRim - (p.y - y) * slopeX)) + inset;
    const rightLimit = Math.min(...rightRoot.map(p => p.x - (p.y - y) * slopeX)) - inset;
    const mid = (leftRoot[0].rightRim + leftRoot.at(-1).rightRim + rightRoot[0].x + rightRoot.at(-1).x) / 4;
    /* 最短的一截也要在带边与斜切描边之间容得下一个标准间距。 */
    const minPiece = (clearance + strokeWidth / 2) * slant;
    const travel = Math.min((rightLimit - leftLimit) * 0.20, mid - leftLimit - minPiece, rightLimit - mid - minPiece);
    if (!(travel >= strokeWidth / 2)) return null;
    const split = mid + splitOffset * travel;
    const cutEdge = offset => [top, bottom].map(rowY => ({ x: split + (rowY - y) * slopeX + offset, y: rowY }));
    const leftCut = cutEdge(-inset);
    const rightCut = cutEdge(inset);
    return { left: closedStrip([leftCut, leftRoot]), right: closedStrip([rightRoot, rightCut]),
      backCut: y < 0 ? rightCut : leftCut };
  }

  function create(defs, setMaskBounds) {
    const lower = document.getElementById('dna-lower');
    const upper = document.getElementById('dna-upper');
    const back = addSvg(lower, 'g');
    const front = addSvg(upper, 'g');
    /* 键已有各自的斜切留白，后退蒙版只裁剪下层纸带。 */
    const backPairs = addSvg(back, 'g');
    const backLines = addSvg(back, 'g', { mask: 'url(#dna-back-retreat)' });
    const frontPairs = addSvg(front, 'g');

    const aperture = addSvg(defs, 'g', { id: 'dna-aperture', mask: 'url(#dna-occlusion)' });
    const occlusion = addMask(defs, 'dna-occlusion');
    const frontShape = addSvg(defs, 'g', { id: 'dna-front-shape' });
    const cover = { href: '#dna-front-shape', fill: '#000', stroke: '#000', 'stroke-linejoin': 'round' };
    const boardCover = addSvg(occlusion.el, 'use', cover);

    const cutout = { 'vector-effect': 'non-scaling-stroke' };
    const pairs = PAIR_SPLIT_OFFSETS.map((splitOffset, i) => {
      const frontInside = i >= 3;
      return {
        frontInside, splitOffset,
        backLine: addSvg(backPairs, 'path', frontInside ? { mask: 'url(#dna-back-pair-ends)' } : {}),
        frontLine: addSvg(frontPairs, 'path', frontInside ? {} : { mask: 'url(#dna-front-pair-ends)' }),
        backShape: addSvg(aperture, 'path', cutout),
        frontShape: addSvg(frontShape, 'path')
      };
    });
    const backStrand = addSvg(backLines, 'path', { mask: 'url(#dna-back-inserts)' });
    const frontStrand = addSvg(front, 'path', { mask: 'url(#dna-front-inserts)' });
    const backBand = addSvg(defs, 'path', { id: 'dna-back-band' });
    const backOpening = addSvg(aperture, 'path', cutout);
    const joins = addSvg(aperture, 'path', { ...cutout, 'stroke-width': 'var(--dna-join-stroke, 0px)' });
    const frontBand = addSvg(frontShape, 'path', { id: 'dna-front-band' });
    const backEnds = addMask(defs, 'dna-back-pair-ends');
    const frontEnds = addMask(defs, 'dna-front-pair-ends');
    addSvg(backEnds.el, 'use', { href: '#dna-back-band', fill: '#000' });
    addSvg(frontEnds.el, 'use', { href: '#dna-front-band', fill: '#000' });
    const backInserts = addMask(defs, 'dna-back-inserts');
    const frontInserts = addMask(defs, 'dna-front-inserts');
    const backSlots = addSvg(backInserts.el, 'path', { fill: '#000' });
    const frontSlots = addSvg(frontInserts.el, 'path', { fill: '#000' });
    const retreat = addMask(defs, 'dna-back-retreat');
    const lineCover = addSvg(retreat.el, 'use', cover);

    function layout(width, height, gap, strokeWidth) {
      const halfStroke = strokeWidth / 2;
      const clearance = gap + halfStroke;
      const scaleY = (height - 4 * gap) / DESIGN_HEIGHT;
      const halfWidth = STRAND_HALF_WIDTH * scaleY;
      if (scaleY <= 0) return null;

      /* 正常窗口沿 45° 排布，极窄窗口只收横向尺寸以保留四个接点。 */
      const axisWidth = height + 4 * STRAND_OFFSET * scaleY + 2 * gap;
      const slopeX = Math.min(1, (width - 2 * (halfWidth * Math.SQRT2 + clearance)) / axisWidth);
      const scaleX = scaleY * slopeX;
      const halfSpread = 2 * STRAND_OFFSET * scaleX / Math.hypot(slopeX, 1);
      if (halfSpread < halfWidth + 2 * gap + strokeWidth) return null;

      /* 开放笔画的平头与水平线有夹角，按笔画外沿预留竖向间距。 */
      const endStrokeY = halfStroke * slopeX / Math.hypot(slopeX, 1);
      const rowLayout = layoutPairRows(height, scaleY, gap, strokeWidth, endStrokeY);
      if (!rowLayout) return null;
      const top = -height / 2;
      const bottom = height / 2;
      const near = ribbon(1, top + gap + endStrokeY, bottom + halfStroke, scaleX, scaleY, halfWidth);
      const farEnd = bottom - 2 * gap;
      const far = ribbon(-1, top - clearance, farEnd - endStrokeY, scaleX, scaleY, halfWidth);
      const outlines = pairs.map((pair, i) => {
        const [left, right] = pair.frontInside ? [far, near] : [near, far];
        return pairPaths(pair.splitOffset, left, right, rowLayout.rows[i], rowLayout.halfKey, slopeX, clearance, strokeWidth);
      });
      if (outlines.some(outline => !outline)) return null;
      frontStrand.setAttribute('d', near.outline);
      backStrand.setAttribute('d', far.outline);
      frontBand.setAttribute('d', closedStrip(near.edges));
      /* 向下膨胀 clearance 后，孔的下缘恰好在快捷方式边框上方一个间距。 */
      for (const edge of far.edges) {
        const last = edge.length - 1;
        edge[last] = atHeight(edge[last], farEnd - halfStroke, slopeX);
      }
      backBand.setAttribute('d', closedStrip(far.edges));
      /* 折痕两侧分别闭合孔形。外扩后的圆头与上层相距一个标准间距。 */
      const tip = 2 * clearance;
      const lobes = [-1, 1].map(side => far.edges.map(edge => {
        const end = { x: edgeXAtHeight(edge, side * tip), y: side * tip };
        return side < 0 ? [...edge.filter(p => p.y < end.y), end] : [end, ...edge.filter(p => p.y > end.y)];
      }));
      backOpening.setAttribute('d', lobes.map(closedStrip).join(''));
      joins.setAttribute('d', roundedApertureJoins(far, outlines, rowLayout.rows, rowLayout.halfKey,
        top, farEnd + gap, clearance, gap));

      const backCuts = [];
      const frontCuts = [];
      for (const [i, pair] of pairs.entries()) {
        const { left, right } = outlines[i];
        const [farPair, nearPair] = pair.frontInside ? [left, right] : [right, left];
        pair.backLine.setAttribute('d', farPair);
        pair.frontLine.setAttribute('d', nearPair);
        pair.backShape.setAttribute('d', farPair);
        pair.frontShape.setAttribute('d', nearPair);
        /* 内侧的键压住经过插口的那条带边，端面仍停在带宽中央。 */
        if (pair.frontInside) frontCuts.push(nearPair);
        else backCuts.push(farPair);
      }
      backSlots.setAttribute('d', backCuts.join(''));
      frontSlots.setAttribute('d', frontCuts.join(''));

      boardCover.setAttribute('stroke-width', 2 * clearance);
      lineCover.setAttribute('stroke-width', 2 * (clearance + gap));
      const opening = aperture.getBBox();
      const silhouette = frontShape.getBBox();
      const padding = clearance + gap + strokeWidth;
      const x = Math.min(opening.x, silhouette.x) - padding;
      const y = Math.min(opening.y, silhouette.y) - padding;
      const right = Math.max(opening.x + opening.width, silhouette.x + silhouette.width) + padding;
      const end = Math.max(opening.y + opening.height, silhouette.y + silhouette.height) + padding;
      for (const mask of [retreat, backEnds, frontEnds, backInserts, frontInserts]) {
        setMaskBounds(mask, x, y, right - x, end - y);
      }
      return {
        opening, clearance,
        terminalJoin: far.edges.map(edge => edge[0].x),
        shortcutsJoin: near.edges.map(edge => edge.at(-1).x)
      };
    }

    return { lower, upper, back, front, occlusion, layout };
  }

  window.EHP.dna = { create };
})();
