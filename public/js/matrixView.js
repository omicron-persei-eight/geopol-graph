import { esc } from './graph.js';

// Renders the two matrices as heatmaps. Row = "from", column = "to".
// Clicking a cell opens that pair in the link editor.

const short = (t, n = 22) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

function divergingColor(v) {
  // −1 dampens (--neg) … 0 transparent … +1 escalates (--pos); theme colours come from CSS variables
  const pct = Math.round(Math.min(1, Math.abs(v)) * 100);
  return `color-mix(in srgb, var(${v >= 0 ? '--pos' : '--neg'}) ${pct}%, transparent)`;
}
const seqColor = (v) => `color-mix(in srgb, var(--aff-strong) ${Math.round(Math.min(1, v) * 100)}%, transparent)`;

function table(title, subtitle, stories, matrix, colorFn, symmetric) {
  const head = stories
    .map((s, j) => `<th class="col" title="${esc(s.title)}"><div><span>${j + 1}. ${esc(short(s.title))}</span></div></th>`)
    .join('');
  const rows = stories
    .map((s, i) => {
      const cells = stories
        .map((t, j) => {
          if (i === j) return '<td class="diag"></td>';
          if (symmetric && j < i) return '<td class="mirror"></td>';
          const v = matrix[i][j];
          const label = Math.abs(v) < 0.005 ? '' : v.toFixed(1);
          return `<td data-a="${esc(s.id)}" data-b="${esc(t.id)}" style="background:${colorFn(v)}" title="${esc(s.title)} → ${esc(t.title)}: ${v.toFixed(2)}">${label}</td>`;
        })
        .join('');
      return `<tr><th class="row" title="${esc(s.title)}">${i + 1}. ${esc(short(s.title, 30))}</th>${cells}</tr>`;
    })
    .join('');
  return `<section class="matrix-block"><h3>${title}</h3><p class="muted">${subtitle}</p>
    <div class="matrix-scroll"><table class="matrix"><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function renderMatrices(el, graph, onCellClick) {
  const { stories, matrices } = graph;
  if (!stories.length) {
    el.innerHTML = '<p class="muted pad">No stories yet.</p>';
    return;
  }
  el.innerHTML =
    table('Influence matrix (directed)', 'Row story → column story. Red = intensifies, blue = dampens. Range −1…+1.', stories, matrices.influence, divergingColor, false) +
    table('Affinity matrix (symmetric)', 'Thematic entanglement, 0…1. Upper triangle shown.', stories, matrices.affinity, seqColor, true);
  el.querySelectorAll('td[data-a]').forEach((td) => td.addEventListener('click', () => onCellClick(td.dataset.a, td.dataset.b)));
}
