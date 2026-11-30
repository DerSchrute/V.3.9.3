/* AQUACAST adaptive chart controller: Chart.js online, local canvas offline. */
(function () {
  'use strict';
  const native = window.AQUACAST_NATIVE_CHARTS;
  const CDN = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js';
  const instances = {};
  const latest = {};

  let active = 'offline';
  let loading = null;
  const status = () => document.getElementById('chartModeStatus');
  function updateStatus(message) {
    const el = status();
    if (el) el.textContent = message || ('Charts: ' + (active === 'online' ? 'Online · Chart.js' : 'Offline · Canvas'));
  }
  function destroy(id) {
    if (instances[id]) { instances[id].destroy(); delete instances[id]; }
  }
  function destroyAll() { Object.keys(instances).forEach(destroy); }
  function loadChartJs() {
    if (window.Chart) return Promise.resolve(true);
    if (loading) return loading;
    loading = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = CDN;
      script.async = true;
      let settled = false;
      const finish = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ok) script.remove();
        resolve(ok && !!window.Chart);
      };
      const timer = setTimeout(() => finish(false), 3500);
      script.onload = () => finish(true);
      script.onerror = () => finish(false);
      document.head.appendChild(script);
    }).finally(() => { loading = null; });
    return loading;
  }
  function drawNative() {
    destroyAll();
    active = 'offline';
    if (latest.dashboard) native.renderDashboard(...latest.dashboard);
    if (latest.forecast) native.renderFutureForecast(...latest.forecast);
    updateStatus();
  }
  function drawOnline() {
    if (!window.Chart) return drawNative();
    active = 'online';
    const isDark = document.documentElement.dataset.theme === 'dark';
    const gridColor = isDark ? '#26384a' : '#edf0f3';
    const tickColor = isDark ? '#94a3b8' : '#718092';
    const pointBg = isDark ? '#141f2c' : '#ffffff';
    const teal = isDark ? '#2dd4bf' : '#2a8585';
    const tealFill = isDark ? 'rgba(45, 212, 191, 0.14)' : 'rgba(42, 133, 133, 0.10)';
    const blue = isDark ? '#60a5fa' : '#7c91b8';
    const specs = [
      ['consumptionChart', latest.dashboard, teal, false, 'Recorded sample'],
      ['forecastChart', latest.forecast, blue, true, 'Illustrative future forecast']
    ];
    specs.forEach(([id, values, color, dashed, label]) => {
      destroy(id);
      if (!values) return;
      const canvas = document.getElementById(id);
      if (!canvas || !canvas.getBoundingClientRect().width) return;
      const axis = window.AQUACAST_CHART_SCALE(values[1]);
      const options = {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: true,
            usePointStyle: true,
            backgroundColor: isDark ? '#0f172a' : '#1e293b',
            titleColor: '#f8fafc',
            bodyColor: '#e2e8f0',
            borderColor: isDark ? '#334155' : '#0f172a',
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            boxPadding: 5,
            callbacks: {
              labelColor: () => ({
                borderColor: color,
                backgroundColor: color,
                borderWidth: 0,
                borderRadius: 4
              }),
              label: (ctx) => {
                const val = Number(ctx.parsed.y).toLocaleString('en-PH', { maximumFractionDigits: 1 });
                return ` ${ctx.dataset.label}: ${val} m³`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { autoSkip: true, maxTicksLimit: 7, color: tickColor }
          },
          y: {
            min: axis.min,
            max: axis.max,
            grid: { color: gridColor },
            ticks: { stepSize: axis.step, precision: 2, color: tickColor }
          }
        }
      };
      instances[id] = new window.Chart(canvas, {
        type: 'line',
        data: {
          labels: values[0],
          datasets: [{
            label,
            data: values[1],
            borderColor: color,
            backgroundColor: tealFill,
            fill: !dashed,
            tension: 0,
            borderWidth: 2.5,
            pointRadius: 3.5,
            pointHoverRadius: 5.5,
            pointBackgroundColor: pointBg,
            pointBorderColor: color,
            pointBorderWidth: 2,
            borderDash: dashed ? [6, 4] : []
          }]
        },
        options
      });
    });
    updateStatus();
  }
  let version = 0;
  async function selectMode() {
    const request = ++version;

    updateStatus('Charts: Checking online renderer…');
    const available = await loadChartJs();
    if (request !== version) return;
    if (available) drawOnline();
    else {
      drawNative();
      updateStatus('Charts: Offline fallback');
    }
  }
  function renderCurrent() {
    if (active === 'online') drawOnline();
    else drawNative();
  }
  window.AQUACAST_CHARTS = {
    renderDashboard(labels,values) { latest.dashboard=[labels.slice(),values.slice()]; renderCurrent(); },
    renderFutureForecast(labels,values) { latest.forecast=[labels.slice(),values.slice()]; renderCurrent(); },

    redraw:renderCurrent
  };
  window.addEventListener('online', selectMode);
  window.addEventListener('offline', () => { version++; drawNative(); });
  window.addEventListener('resize', () => requestAnimationFrame(renderCurrent));
  window.addEventListener('aquacast:theme', () => requestAnimationFrame(renderCurrent));
  document.addEventListener('DOMContentLoaded', () => {
    selectMode();
  });
})();
