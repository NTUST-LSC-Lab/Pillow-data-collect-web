// Only style plots mounted in the workspace. Detached PNG export charts keep their own options.
(() => {
    if (typeof Chart !== 'function') return;
    const selector = '#pressureChart, .pressure-chart-wrap canvas';
    const channels = ['monitor', 'neck', 'head'];
    const theme = getComputedStyle(document.documentElement);
    const color = name => theme.getPropertyValue('--' + name).trim();

    Chart.register({
        id: 'ipillowPressureTheme',
        beforeUpdate(plot) {
            if (!plot.canvas.matches(selector)) return;
            // EXP01 copies the visible canvas to white paper. Use mid-tone labels in both modes.
            const paper = plot.canvas.id === 'pressureRunChart';
            const label = color(paper ? 'print-label' : 'secondary');
            plot.data.datasets.forEach((series, i) => {
                const stroke = color(channels[i]);
                series.borderColor = series.backgroundColor = stroke;
                series.pointBorderColor = series.pointBackgroundColor = stroke;
                series.borderWidth = 1.8;
            });
            const { plugins, scales } = plot.options;
            plugins.legend.labels.color = plugins.title.color = label;
            plugins.legend.labels.usePointStyle = true;
            plugins.legend.labels.pointStyle = 'line';
            for (const axis of Object.values(scales)) {
                axis.ticks.color = axis.title.color = label;
                axis.grid.color = axis.border.color = color(paper ? 'print-grid' : 'border');
            }
            const wrap = plot.canvas.closest('.pressure-chart-wrap');
            if (wrap) {
                const empty = !plot.data.datasets.some(series => series.data.length);
                wrap.classList.toggle('is-empty', empty);
                if (empty) wrap.dataset.caption = plugins.title.text || '本輪尚無壓力資料';
            }
        }
    });

    new MutationObserver(() => {
        for (const canvas of document.querySelectorAll(selector)) Chart.getChart(canvas)?.update('none');
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
})();
