// Adapted from Forest-Wood/DesktopPlay (796ebd379ec4618477e8c384dac54b6dc0c24c3c), MIT. See notices.
(() => {
function remainingLabel(value) {
  return Number.isFinite(value) ? `${Number(Math.max(0, Math.min(100, value)).toFixed(1))}%` : '未知';
}

function windowLabel(minutes) {
  if (minutes === 300) return '5 小时';
  if (minutes === 10080) return '每周';
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return '额度窗口';
  return minutes % 1440 === 0 ? `${minutes / 1440} 天` : minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}

function resetCountdown(value, now = Date.now()) {
  const target = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(target)) return '重置时间未知';
  if (target <= now) return '已到重置时间 · 待刷新';
  const minutes = Math.ceil((target - now) / 60000);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), rest = minutes % 60;
  return `${[days ? `${days}天` : '', hours ? `${hours}小时` : '', rest || (!days && !hours) ? `${rest}分钟` : ''].filter(Boolean).join(' ')}后重置`;
}

globalThis.DesktopPlayQuota = Object.freeze({remainingLabel, windowLabel, resetCountdown});
})();
