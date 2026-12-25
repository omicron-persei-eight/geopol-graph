/* global d3 */
// Force-directed graph of stories. One line per linked pair:
//  - colour: warm = intensifies, cool = dampens, grey dashed = affinity only
//  - width: strongest of |influence A→B|, |influence B→A|, affinity
//  - arrowheads: direction(s) of influence

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const EPS = 0.02;

export function createGraph(svgEl, { onNodeClick, onEdgeClick, onBackgroundClick }) {
  const svg = d3.select(svgEl);
  const color = d3.scaleOrdinal(d3.schemeTableau10);

  const defs = svg.append('defs');
  for (const [id, cls] of [['arrow-pos', 'pos'], ['arrow-neg', 'neg']]) {
    defs
      .append('marker')
      .attr('id', id)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 9)
      .attr('markerUnits', 'userSpaceOnUse')
      .attr('markerWidth', 11)
      .attr('markerHeight', 11)
      .attr('orient', 'auto-start-reverse')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('class', `marker ${cls}`);
  }

  const root = svg.append('g');
  const linkG = root.append('g').attr('class', 'links');
  const hitG = root.append('g').attr('class', 'link-hits');
  const nodeG = root.append('g').attr('class', 'nodes');

  const zoom = d3.zoom().scaleExtent([0.2, 4]).on('zoom', (e) => root.attr('transform', e.transform));
  svg.call(zoom).on('dblclick.zoom', null);
  svg.on('click', (e) => {
    if (e.target === svgEl) onBackgroundClick?.();
  });

  const sim = d3
    .forceSimulation()
    .force('link', d3.forceLink().id((d) => d.id).distance((d) => 230 - 90 * d.strength).strength((d) => 0.15 + 0.5 * d.strength))
    .force('charge', d3.forceManyBody().strength(-750))
    .force('collide', d3.forceCollide().radius((d) => d.r + 45))
    .force('x', d3.forceX().strength(0.05))
    .force('y', d3.forceY().strength(0.05))
    .on('tick', ticked);

  const nodeMap = new Map();
  let nodes = [];
  let links = [];
  let selection = { node: null, edge: null };
  let highlight = null; // Map id -> score (ripple)

  function resize() {
    const { width, height } = svgEl.getBoundingClientRect();
    svg.attr('viewBox', [-width / 2, -height / 2, width, height]);
  }
  new ResizeObserver(resize).observe(svgEl);
  resize();

  function update({ stories, edges, centrality }) {
    const maxC = Math.max(1, ...Object.values(centrality));
    nodes = stories.map((s) => {
      const prev = nodeMap.get(s.id);
      const n = prev ?? { id: s.id, x: (Math.random() - 0.5) * 300, y: (Math.random() - 0.5) * 300 };
      n.story = s;
      n.r = 9 + 15 * Math.sqrt((centrality[s.id] ?? 0) / maxC);
      return n;
    });
    nodeMap.clear();
    nodes.forEach((n) => nodeMap.set(n.id, n));

    links = edges.map((e) => {
      const dom = Math.abs(e.influenceAB) >= Math.abs(e.influenceBA) ? e.influenceAB : e.influenceBA;
      const hasInf = Math.abs(e.influenceAB) > EPS || Math.abs(e.influenceBA) > EPS;
      return { ...e, key: pairKey(e.source, e.target), kind: !hasInf ? 'aff' : dom >= 0 ? 'pos' : 'neg' };
    });

    linkG
      .selectAll('line')
      .data(links, (d) => d.key)
      .join('line')
      .attr('class', (d) => `link ${d.kind}`)
      .attr('stroke-width', (d) => 1.2 + 5 * d.strength)
      .attr('marker-end', (d) => (Math.abs(d.influenceAB) > EPS ? `url(#arrow-${d.influenceAB > 0 ? 'pos' : 'neg'})` : null))
      .attr('marker-start', (d) => (Math.abs(d.influenceBA) > EPS ? `url(#arrow-${d.influenceBA > 0 ? 'pos' : 'neg'})` : null));

    // wide invisible lines make edges easy to click
    hitG
      .selectAll('line')
      .data(links, (d) => d.key)
      .join('line')
      .attr('class', 'link-hit')
      .on('click', (e, d) => {
        e.stopPropagation();
        onEdgeClick?.(d.source.id ?? d.source, d.target.id ?? d.target);
      })
      .on('mouseenter', (e, d) => d3.select(e.currentTarget).attr('data-hover', 1).call(() => tooltip(d)))
      .on('mouseleave', (e) => d3.select(e.currentTarget).attr('data-hover', null).call(() => tooltip(null)));

    const g = nodeG
      .selectAll('g.node')
      .data(nodes, (d) => d.id)
      .join((enter) => {
        const ng = enter.append('g').attr('class', 'node');
        ng.append('circle');
        ng.append('text').attr('class', 'label').attr('dy', '0.32em');
        ng.call(
          d3
            .drag()
            .on('start', (e, d) => {
              if (!e.active) sim.alphaTarget(0.2).restart();
              d.fx = d.x;
              d.fy = d.y;
            })
            .on('drag', (e, d) => {
              d.fx = e.x;
              d.fy = e.y;
            })
            .on('end', (e, d) => {
              if (!e.active) sim.alphaTarget(0);
              if (!e.sourceEvent.shiftKey) {
                d.fx = null;
                d.fy = null;
              }
            }),
        );
        ng.on('click', (e, d) => {
          e.stopPropagation();
          onNodeClick?.(d.id, e);
        });
        return ng;
      });

    g.select('circle')
      .attr('r', (d) => d.r)
      .attr('fill', (d) => color(d.story.region || 'none'));
    g.select('text')
      .attr('x', (d) => d.r + 6)
      .text((d) => (d.story.title.length > 42 ? `${d.story.title.slice(0, 40)}…` : d.story.title));
    g.selectAll('title').remove();
    g.append('title').text((d) => `${d.story.title}${d.story.region ? `\n${d.story.region}` : ''}`);

    sim.nodes(nodes);
    sim.force('link').links(links);
    sim.alpha(0.5).restart();
    applyClasses();
    renderLegend(stories);
  }

  function ticked() {
    const trim = (d) => {
      const s = d.source;
      const t = d.target;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      return { x1: s.x + ux * (s.r + 3), y1: s.y + uy * (s.r + 3), x2: t.x - ux * (t.r + 3), y2: t.y - uy * (t.r + 3) };
    };
    for (const sel of [linkG.selectAll('line'), hitG.selectAll('line')]) {
      sel.each(function (d) {
        const p = trim(d);
        this.setAttribute('x1', p.x1);
        this.setAttribute('y1', p.y1);
        this.setAttribute('x2', p.x2);
        this.setAttribute('y2', p.y2);
      });
    }
    nodeG.selectAll('g.node').attr('transform', (d) => `translate(${d.x},${d.y})`);
  }

  function applyClasses() {
    const { node, edge } = selection;
    const focus = new Set();
    if (node) {
      focus.add(node);
      for (const l of links) {
        const s = l.source.id ?? l.source;
        const t = l.target.id ?? l.target;
        if (s === node) focus.add(t);
        if (t === node) focus.add(s);
      }
    }
    if (edge) edge.split('|').forEach((id) => focus.add(id));
    const dim = focus.size > 0;

    nodeG
      .selectAll('g.node')
      .classed('selected', (d) => d.id === node || (edge && edge.split('|').includes(d.id)))
      .classed('dim', (d) => dim && !focus.has(d.id) && !(highlight && highlight.has(d.id)))
      .classed('ripple-pos', (d) => (highlight?.get(d.id) ?? 0) > 0.01)
      .classed('ripple-neg', (d) => (highlight?.get(d.id) ?? 0) < -0.01);

    linkG
      .selectAll('line')
      .classed('selected', (d) => d.key === edge)
      .classed('dim', (d) => {
        if (!dim) return false;
        if (edge) return d.key !== edge;
        const s = d.source.id ?? d.source;
        const t = d.target.id ?? d.target;
        return s !== node && t !== node;
      });
  }

  const tip = d3.select(svgEl.parentElement).append('div').attr('class', 'graph-tip').style('display', 'none');
  svg.on('mousemove.tip', (e) => {
    const [x, y] = d3.pointer(e, svgEl.parentElement);
    tip.style('left', `${x + 14}px`).style('top', `${y + 14}px`);
  });
  function tooltip(d) {
    if (!d) return tip.style('display', 'none');
    const a = d.source.story?.title ?? '';
    const b = d.target.story?.title ?? '';
    tip
      .style('display', 'block')
      .html(
        `<b>${esc(a)}</b> ↔ <b>${esc(b)}</b><br>A→B ${fmt(d.influenceAB)} · B→A ${fmt(d.influenceBA)} · affinity ${d.affinity.toFixed(2)}${d.note ? `<br><i>${esc(d.note)}</i>` : ''}<br><span class="muted">click to inspect / Ask AI</span>`,
      );
  }

  const legend = d3.select(svgEl.parentElement).append('div').attr('class', 'graph-legend');
  function renderLegend(stories) {
    const regions = [...new Set(stories.map((s) => s.region || 'none'))];
    legend.html(
      `<div class="legend-row"><span class="sw line pos"></span>intensifies <span class="sw line neg"></span>dampens <span class="sw line aff"></span>affinity only</div>` +
        `<div class="legend-row">${regions.map((r) => `<span class="sw dot" style="background:${color(r)}"></span>${esc(r)}`).join(' ')}</div>`,
    );
  }

  return {
    update,
    select(sel) {
      selection = { node: sel.node ?? null, edge: sel.edge ?? null };
      if (!sel.node) highlight = null;
      applyClasses();
    },
    setRipple(list) {
      highlight = list ? new Map(list.map((r) => [r.id, r.score])) : null;
      applyClasses();
    },
    fit() {
      if (!nodes.length) return;
      const xs = nodes.map((n) => n.x);
      const ys = nodes.map((n) => n.y);
      const { width, height } = svgEl.getBoundingClientRect();
      const w = Math.max(...xs) - Math.min(...xs) + 200;
      const hgt = Math.max(...ys) - Math.min(...ys) + 120;
      const k = Math.min(2, 0.95 / Math.max(w / width, hgt / height));
      const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
      const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
      svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity.scale(k).translate(-cx, -cy));
    },
  };
}

const fmt = (v) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2));
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
