/* AQUACAST Modified Z-Score Residual Anomaly Detector
 * Anchors anomaly screening on walk-forward forecast residuals (e_t = y_t - y_hat_t)
 * normalized by each station's trailing Median Absolute Deviation (MAD).
 * Strictly uses past observations (t' < t) to prevent future data leakage.
 */
(() => {
  'use strict';

  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DEFAULT_THRESHOLD = 3.5;
  const DEFAULT_MIN_TRAIN = 6;
  const DEFAULT_WINDOW = 24;

  function toIsoPeriod(period) {
    const s = String(period || '').trim();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return s;
    const m = s.match(/^([A-Za-z]{3})\s+(\d{4})$/);
    if (!m) return null;
    const idx = MONTH_NAMES.findIndex(x => x.toLowerCase() === m[1].toLowerCase());
    if (idx < 0) return null;
    return `${m[2]}-${String(idx + 1).padStart(2, '0')}`;
  }

  function toDisplayPeriod(iso) {
    const m = String(iso || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
    if (!m) return iso;
    return `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
  }

  function median(values) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function computeScale(values, med, fallbackBasis) {
    if (!values.length) return Math.max(0.5, 0.05 * Math.abs(fallbackBasis || 1));
    const absDevs = values.map(v => Math.abs(v - med));
    const mad = median(absDevs);
    if (mad > 0) return { scale: mad, kind: 'MAD' };
    // Zero-MAD guard: fall back to Mean Absolute Deviation scaled to normal consistency
    const mean = values.reduce((s, v) => s + v, 0) / values.length;
    const meanAD = values.reduce((s, v) => s + Math.abs(v - mean), 0) / values.length;
    if (meanAD > 0) return { scale: 1.2533 * meanAD, kind: 'MeanAD' };
    return { scale: Math.max(0.5, 0.05 * Math.abs(fallbackBasis || 1)), kind: 'Floor' };
  }

  function analyzeStationResiduals(data, options = {}) {
    const threshold = Number.isFinite(options.threshold) ? options.threshold : DEFAULT_THRESHOLD;
    const minTrain = Number.isFinite(options.minTrain) ? options.minTrain : DEFAULT_MIN_TRAIN;
    const windowSize = Number.isFinite(options.windowSize) ? options.windowSize : DEFAULT_WINDOW;
    const evalApi = window.AQUACAST_EVALUATION;
    if (!evalApi || !data || !Array.isArray(data.records)) return new Map();

    const normalized = data.records
      .map(r => ({ station: r.station, period: toIsoPeriod(r.period), consumption: Number(r.consumption) }))
      .filter(r => r.station && r.period && Number.isFinite(r.consumption));

    const evalResults = evalApi.analyze(normalized, minTrain);
    const statsByKey = new Map();

    for (const stResult of evalResults) {
      if (!stResult.best || !Array.isArray(stResult.best.predictions)) continue;
      const preds = stResult.best.predictions;
      const stationRecords = normalized
        .filter(r => r.station === stResult.station)
        .sort((a, b) => a.period.localeCompare(b.period));

      const priorResiduals = [];

      for (let i = 0; i < preds.length; i++) {
        const p = preds[i];
        const actual = p.actual;
        const forecast = p.forecast;
        const residual = actual - forecast;
        const displayPeriod = toDisplayPeriod(p.period);
        const key = `${stResult.station}|${displayPeriod}`;

        let modifiedZ = 0;
        let baselineMed = 0;
        let scale = 0;
        let scaleKind = 'MAD';
        let basis = 'forecast-residual';

        if (priorResiduals.length >= 3) {
          const windowSlice = priorResiduals.slice(-windowSize);
          baselineMed = median(windowSlice);
          const res = computeScale(windowSlice, baselineMed, forecast);
          scale = res.scale;
          scaleKind = res.kind;
          modifiedZ = (0.6745 * (residual - baselineMed)) / scale;
        } else {
          // Cold-start fallback for the first 3 test months using prior raw consumption
          basis = 'cold-start-consumption';
          const priorObs = stationRecords
            .filter(r => r.period < p.period)
            .slice(-windowSize)
            .map(r => r.consumption);
          if (priorObs.length >= 3) {
            baselineMed = median(priorObs);
            const res = computeScale(priorObs, baselineMed, baselineMed);
            scale = res.scale;
            scaleKind = res.kind;
            modifiedZ = (0.6745 * (actual - baselineMed)) / scale;
          }
        }

        const absZ = Math.abs(modifiedZ);
        const flagged = absZ > threshold;
        const direction = modifiedZ > threshold
          ? 'High consumption spike'
          : modifiedZ < -threshold
            ? 'Unusual consumption drop'
            : 'Within normal bounds';

        statsByKey.set(key, {
          station: stResult.station,
          period: displayPeriod,
          isoPeriod: p.period,
          modelName: stResult.best.name,
          observed: actual,
          predicted: forecast,
          residual,
          medianResidual: baselineMed,
          mad: scale,
          scaleKind,
          modifiedZ,
          threshold,
          flagged,
          direction,
          basis
        });

        priorResiduals.push(residual);
      }
    }

    return statsByKey;
  }

  function syncAnomalies(data, options = {}) {
    if (!data || !Array.isArray(data.anomalies)) return { added: 0, totalAnalyzed: 0 };
    const statsByKey = analyzeStationResiduals(data, options);

    // Remove previous auto-detected flags so re-syncing after CSV import/reset stays clean
    data.anomalies = data.anomalies.filter(a => !String(a.id || '').startsWith('AUTO-'));

    // Attach residual stats to existing preloaded or manual flags
    const existingKeys = new Set();
    for (const a of data.anomalies) {
      const key = `${a.station}|${a.period}`;
      existingKeys.add(key);
      const st = statsByKey.get(key);
      if (st) a.residualStats = st;
    }

    let added = 0;
    for (const [key, st] of statsByKey.entries()) {
      if (!st.flagged || existingKeys.has(key)) continue;
      const stationMeta = data.stations.find(x => x.id === st.station);
      const sign = st.residual >= 0 ? '+' : '';
      data.anomalies.push({
        id: `AUTO-${st.station}-${st.isoPeriod}`,
        period: st.period,
        station: st.station,
        value: st.observed,
        reason: `${st.direction} detected by Modified Z-Score on forecast residuals (M = ${st.modifiedZ.toFixed(2)}, residual ${sign}${st.residual.toFixed(1)} m³ vs ${st.modelName}).`,
        status: 'Open',
        region: stationMeta ? stationMeta.province : '',
        residualStats: st
      });
      existingKeys.add(key);
      added++;
    }

    return { added, totalAnalyzed: statsByKey.size };
  }

  function explainRecord(data, stationId, periodLabel) {
    const statsByKey = analyzeStationResiduals(data);
    return statsByKey.get(`${stationId}|${periodLabel}`) || null;
  }

  window.AQUACAST_DETECTOR = {
    DEFAULT_THRESHOLD,
    analyzeStationResiduals,
    syncAnomalies,
    explainRecord
  };
})();
