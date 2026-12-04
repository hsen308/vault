class Chart {
  constructor(target, config) {
    this.canvas = target.canvas || target;
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.context = this.canvas.getContext('2d');
    this.config = config;
    this.hover = null;
    this.resize = new ResizeObserver(() => this.draw());
    this.resize.observe(this.canvas);
    this.onMove = event => {
      const rect = this.canvas.getBoundingClientRect();
      this.hover = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      this.draw();
    };
    this.onLeave = () => { this.hover = null; this.draw(); };
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerdown', this.onMove);
    this.canvas.addEventListener('pointerleave', this.onLeave);
    this.draw();
  }

  destroy() {
    this.resize.disconnect();
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerdown', this.onMove);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  draw() {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (width < 30 || height < 30) return;

    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;

    const ctx = this.context;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    const index = this.config.type === 'bar'
      ? this.drawBars(width, height)
      : this.drawRing(width, height);
    if (index >= 0) this.drawTooltip(index, width, height);
  }

  drawBars(width, height) {
    const ctx = this.context;
    const { labels, datasets: [series] } = this.config.data;
    const ticks = this.config.options.scales.y.ticks.callback;
    const maximum = Math.max(0, ...series.data);
    const steps = 4;
    const tickValues = Array.from({ length: steps + 1 }, (_, i) => ticks(maximum * i / steps));
    const left = Math.max(...tickValues.map(value => ctx.measureText(value).width)) + 8;
    const top = 8;
    const bottom = height - 20;
    const plotWidth = Math.max(1, width - left - 4);
    const plotHeight = bottom - top;
    const gap = plotWidth / labels.length;
    const barWidth = Math.min(series.barThickness || 16, gap * 0.75);
    const stride = Math.max(1, Math.ceil(32 / gap));
    ctx.textAlign = 'right';
    for (let i = 0; i <= steps; i++) {
      if (!maximum && i > 0) break;
      const y = bottom - plotHeight * i / steps;
      ctx.fillStyle = '#c3cce6';
      ctx.fillText(tickValues[i], left - 5, y);
      ctx.fillStyle = '#344263';
      ctx.fillRect(left, y, plotWidth, 1);
    }
    ctx.textAlign = 'center';
    for (const [index, value] of series.data.entries()) {
      const x = left + gap * (index + 0.5);
      const barHeight = maximum ? plotHeight * value / maximum : 0;
      const radius = Math.min(3, barHeight / 2, barWidth / 2);
      ctx.fillStyle = series.backgroundColor;
      ctx.beginPath();
      ctx.roundRect(x - barWidth / 2, bottom - barHeight, barWidth, barHeight, radius);
      ctx.fill();
      if (index % stride === 0) {
        ctx.fillStyle = '#c3cce6';
        ctx.fillText(labels[index], x, height - 8, Math.max(gap, 25));
      }
    }
    const point = this.hover;
    if (!point || point.x < left || point.x >= left + plotWidth || point.y > bottom) return -1;
    return Math.floor((point.x - left) / gap);
  }

  drawRing(width, height) {
    const ctx = this.context;
    const { labels, datasets: [series] } = this.config.data;
    const options = this.config.options;
    const legend = options.plugins.legend?.position === 'right';
    const legendWidth = legend ? Math.min(118, width / 2) : 0;
    const x = (width - legendWidth) / 2;
    const y = height / 2;
    const outer = Math.min(x, y) - 4;
    const inner = outer * (parseInt(options.cutout, 10) / 100);
    const turn = Math.PI * 2;
    const total = series.data.reduce((sum, value) => sum + value, 0);
    const point = this.hover;
    const distance = point && Math.hypot(point.x - x, point.y - y);
    const angle = point && ((Math.atan2(point.y - y, point.x - x) + Math.PI / 2 + turn) % turn);
    let offset = 0;
    let hit = -1;

    for (const [index, value] of series.data.entries()) {
      const next = offset + turn * value / total;
      ctx.strokeStyle = series.backgroundColor[index];
      ctx.lineWidth = outer - inner;
      ctx.beginPath();
      ctx.arc(x, y, (outer + inner) / 2, offset - Math.PI / 2, next - Math.PI / 2);
      ctx.stroke();

      if (point && distance >= inner && distance <= outer && angle >= offset && angle < next) hit = index;
      if (legend) {
        const legendX = width - legendWidth;
        const legendY = y + (index - (labels.length - 1) / 2) * 17;
        ctx.fillStyle = series.backgroundColor[index];
        ctx.fillRect(legendX, legendY - 4, 8, 8);
        ctx.textAlign = 'left';
        ctx.fillStyle = '#c3cce6';
        ctx.fillText(labels[index], legendX + 14, legendY, legendWidth - 15);
        if (point && point.x >= legendX && Math.abs(point.y - legendY) <= 8.5) hit = index;
      }
      offset = next;
    }
    return hit;
  }

  drawTooltip(index, width, height) {
    const ctx = this.context;
    const { labels, datasets: [series] } = this.config.data;
    const tooltip = this.config.options.plugins.tooltip;
    if (tooltip.enabled === false) return;
    const item = { label: labels[index], raw: series.data[index], dataIndex: index };
    const body = tooltip.callbacks.label(item);
    const lines = this.config.type === 'bar'
      ? [tooltip.callbacks.title?.([item]) ?? item.label, body]
      : [body];
    const boxWidth = Math.min(width, Math.max(...lines.map(line => ctx.measureText(line).width)) + 16);
    const boxHeight = lines.length * 16 + 8;
    const x = Math.max(0, Math.min(this.hover.x + 8, width - boxWidth));
    const y = Math.max(0, Math.min(this.hover.y - boxHeight, height - boxHeight));

    ctx.fillStyle = '#101832';
    ctx.beginPath();
    ctx.roundRect(x, y, boxWidth, boxHeight, 5);
    ctx.fill();
    ctx.strokeStyle = '#6575a7';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f7f7ff';
    ctx.textAlign = 'left';
    lines.forEach((line, row) => ctx.fillText(line, x + 8, y + 12 + row * 16, boxWidth - 16));
  }
}
