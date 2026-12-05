/*
 * Thin Chart.js wrapper: consistent theme, crosshair, vertical event markers
 * and HTML legends. All series share one x grid (years) so the tooltip can
 * list every series at the hovered point.
 */
(function () {
  'use strict';

  const instances = {};

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function theme() {
    return {
      ink: css('--ink'), ink2: css('--ink-2'), ink3: css('--ink-3'),
      surface: css('--surface'), grid: css('--grid'), axis: css('--axis'),
      font: css('--font') || 'system-ui',
    };
  }
  function alpha(color, a) {
    const c = color.startsWith('--') ? css(color) : color;
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(c);
    if (!m) return c;
    return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
  }
  function color(c) { return c && c.startsWith('--') ? css(c) : c; }

  // Vertical hairline that follows the hovered x.
  const crosshair = {
    id: 'crosshair',
    afterDatasetsDraw(chart) {
      const active = chart.tooltip && chart.tooltip.getActiveElements();
      if (!active || !active.length) return;
      const x = active[0].element.x;
      const { ctx, chartArea } = chart;
      ctx.save();
      ctx.strokeStyle = theme().axis;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.restore();
    },
  };

  // Labelled vertical markers (interest-free point, rate changes, payoff...).
  const markers = {
    id: 'markers',
    afterDatasetsDraw(chart, _args, opts) {
      const items = (opts && opts.items) || [];
      if (!items.length) return;
      const { ctx, chartArea, scales } = chart;
      const t = theme();
      const placed = [];
      items.forEach((m) => {
        const px = scales.x.getPixelForValue(m.x);
        if (px < chartArea.left - 1 || px > chartArea.right + 1) return;
        ctx.save();
        ctx.strokeStyle = color(m.color) || t.ink3;
        ctx.lineWidth = 1;
        ctx.setLineDash(m.dash || [3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, chartArea.top);
        ctx.lineTo(px, chartArea.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        if (m.label) {
          ctx.font = `600 11px ${t.font}`;
          const w = ctx.measureText(m.label).width;
          const right = px + 4 + w < chartArea.right;
          const lx = right ? px + 4 : px - 4 - w;
          // stack labels that would overlap
          let ly = chartArea.top + 11;
          while (placed.some(p => Math.abs(p.y - ly) < 13 && lx < p.x + p.w + 4 && lx + w + 4 > p.x)) ly += 14;
          placed.push({ x: lx, y: ly, w });
          ctx.fillStyle = t.surface;
          ctx.globalAlpha = 0.85;
          ctx.fillRect(lx - 2, ly - 10, w + 4, 13);
          ctx.globalAlpha = 1;
          ctx.fillStyle = t.ink2;
          ctx.fillText(m.label, lx, ly);
        }
        ctx.restore();
      });
    },
  };

  function fmtCompact(v) {
    const a = Math.abs(v);
    const sign = v < 0 ? '−' : '';
    if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
    if (a >= 1e4) return `${sign}${Math.round(a / 1e3)}K`;
    if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(1)}K`;
    return `${sign}${Math.round(a)}`;
  }

  function renderLegend(id, items) {
    const el = document.getElementById(id);
    if (!el) return;
    el.replaceChildren();
    items.forEach((it) => {
      const li = document.createElement('li');
      const key = document.createElement('span');
      key.className = it.box ? 'key-box' : 'key-line' + (it.dash ? ' dashed' : '');
      key.style.setProperty('--c', color(it.color));
      li.append(key, document.createTextNode(it.label));
      el.append(li);
    });
  }

  function baseOptions(cfg) {
    const t = theme();
    const yFmt = cfg.yFormat || fmtCompact;
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      normalized: true,
      interaction: { mode: 'index', intersect: false, axis: 'x' },
      layout: { padding: { top: 4, right: 6 } },
      plugins: {
        legend: { display: false },
        markers: { items: cfg.markers || [] },
        tooltip: {
          backgroundColor: t.surface,
          titleColor: t.ink2,
          bodyColor: t.ink,
          borderColor: t.axis,
          borderWidth: 1,
          padding: 10,
          cornerRadius: 10,
          boxWidth: 12,
          boxHeight: 3,
          boxPadding: 4,
          usePointStyle: false,
          titleFont: { family: t.font, size: 12, weight: '600' },
          bodyFont: { family: t.font, size: 13, weight: '600' },
          filter: (item) => !item.dataset.noTooltip,
          callbacks: {
            title: (items) => items.length && cfg.xLabel ? cfg.xLabel(items[0].parsed.x) : '',
            label: (item) => ` ${(cfg.tipFormat || yFmt)(item.parsed.y)}  ${item.dataset.label}`,
            labelColor: (item) => ({ borderColor: 'transparent', backgroundColor: item.dataset.keyColor, borderRadius: 2 }),
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          // round long ranges up to a multiple of 5 so the last tick doesn't collide with 'Yr 25'
          max: cfg.xMax > 10 ? Math.ceil(cfg.xMax / 5) * 5 : cfg.xMax,
          grid: { display: false },
          border: { color: t.axis },
          ticks: {
            color: t.ink3, font: { family: t.font, size: 11 }, maxRotation: 0, autoSkipPadding: 12,
            stepSize: cfg.xStep || undefined,
            callback: cfg.xTick || ((v) => (Number.isInteger(v) ? `Yr ${v}` : '')),
          },
        },
        y: {
          stacked: !!cfg.stacked,
          min: cfg.yMin === undefined ? 0 : (cfg.yMin === null ? undefined : cfg.yMin),
          suggestedMax: cfg.ySuggestedMax,
          grid: { color: t.grid, drawTicks: false },
          border: { display: false },
          ticks: { color: t.ink3, font: { family: t.font, size: 11 }, padding: 6, maxTicksLimit: 6, callback: yFmt },
        },
      },
    };
  }

  /**
   * series: [{label, data:[{x,y}], color, width?, dash?, fill?: 'origin'|'-1'|false, fillAlpha?,
   *           stack?, stepped?, legend?: false, box?}]
   */
  function line(id, cfg) {
    const canvas = document.getElementById(id);
    if (!canvas || !window.Chart) return;
    const t = theme();
    const datasets = cfg.series.map((s) => {
      const c = color(s.color);
      return {
        label: s.label,
        data: s.data,
        borderColor: s.edgeColor ? color(s.edgeColor) : c,
        keyColor: c,
        backgroundColor: s.fill ? alpha(c, s.fillAlpha != null ? s.fillAlpha : 0.1) : c,
        borderWidth: s.width != null ? s.width : 2,
        borderDash: s.dash || [],
        fill: s.fill || false,
        stack: s.stack || s.label,
        stepped: s.stepped || false,
        pointRadius: 0,
        pointHoverRadius: s.width === 0 ? 0 : 4,
        pointHoverBorderWidth: 2,
        pointHoverBorderColor: t.surface,
        pointHoverBackgroundColor: c,
        tension: 0,
        borderJoinStyle: 'round',
        borderCapStyle: 'round',
        noTooltip: s.noTooltip,
        order: s.order || 0,
      };
    });
    const options = baseOptions(cfg);
    destroy(id);
    instances[id] = new Chart(canvas, { type: 'line', data: { datasets }, options, plugins: [crosshair, markers] });
    if (cfg.legendId) {
      renderLegend(cfg.legendId, cfg.series.filter(s => s.legend !== false).map(s => ({
        label: s.label, color: s.color, dash: s.dash && s.dash.length, box: s.box,
      })));
    }
  }

  /** Column chart on a category axis. series: [{label, data:number[], color}] */
  function bars(id, cfg) {
    const canvas = document.getElementById(id);
    if (!canvas || !window.Chart) return;
    const t = theme();
    const options = baseOptions(cfg);
    options.scales.x = {
      type: 'category',
      stacked: !!cfg.stacked,
      grid: { display: false },
      border: { color: t.axis },
      ticks: { color: t.ink3, font: { family: t.font, size: 11 }, maxRotation: 0, autoSkipPadding: 10 },
    };
    options.plugins.tooltip.callbacks.title = (items) => (items.length ? cfg.xLabel(items[0].label) : '');
    options.plugins.crosshair = false;
    const datasets = cfg.series.map((s, i) => {
      const c = color(s.color);
      return {
        label: s.label,
        data: s.data,
        backgroundColor: c,
        keyColor: c,
        hoverBackgroundColor: alpha(c, 0.8),
        borderColor: t.surface,
        borderWidth: { top: i === cfg.series.length - 1 ? 0 : 2, left: 0, right: 0, bottom: 0 },
        borderSkipped: false,
        borderRadius: i === cfg.series.length - 1 ? { topLeft: 4, topRight: 4 } : 0,
        maxBarThickness: 24,
        categoryPercentage: 0.8,
        barPercentage: 0.9,
      };
    });
    destroy(id);
    instances[id] = new Chart(canvas, { type: 'bar', data: { labels: cfg.labels, datasets }, options });
    if (cfg.legendId) renderLegend(cfg.legendId, cfg.series.map(s => ({ label: s.label, color: s.color, box: true })));
  }

  function destroy(id) {
    if (instances[id]) { instances[id].destroy(); delete instances[id]; }
  }

  window.Charts = { line, bars, destroy, renderLegend, fmtCompact, css, alpha };
})();
