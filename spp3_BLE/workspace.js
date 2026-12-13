// Presentation only. The existing accordion handlers own their open state and storage.
(() => {
    const root = document.documentElement;
    const themeKey = 'experiment05.mode';
    const themes = document.querySelectorAll('#title [data-theme]');
    const preference = matchMedia('(prefers-color-scheme: dark)');
    let mode;
    try { mode = localStorage.getItem(themeKey); } catch { /* Preferences are optional. */ }

    function refreshTheme() {
        const dark = mode === 'dark' || (mode !== 'light' && preference.matches);
        root.dataset.mode = dark ? 'dark' : 'light';
        for (const button of themes) {
            button.setAttribute('aria-pressed', String(button.dataset.theme === root.dataset.mode));
        }
        document.dispatchEvent(new Event('ipillow-appearance'));
    }
    document.addEventListener('ipillow-theme', event => {
        if (!['light', 'dark'].includes(event.detail)) return;
        mode = event.detail;
        try { localStorage.setItem(themeKey, mode); } catch { /* Use the current session. */ }
        refreshTheme();
    });
    for (const button of themes) button.addEventListener('click', () => {
        document.dispatchEvent(new CustomEvent('ipillow-theme', { detail: button.dataset.theme }));
    });
    preference.addEventListener('change', refreshTheme);
    refreshTheme();

    // Fullscreen uses the original document, so forms, dialogs and live charts stay mounted.
    const hub = document.getElementById('experimentHub');
    const enter = document.getElementById('expandExperiment');
    const leave = document.getElementById('exitExperiment');
    const layout = document.getElementById('appLayout');
    const left = layout.querySelector('.left-panel');
    const guide = document.getElementById('experimentGuide');
    function setupGuide() {
        const active = ['01', '02', '03', '04'].includes(hub.dataset.experiment);
        const inFocus = root.classList.contains('experiment-focus');
        const missing = missingProfileFields();
        let text = '';
        if (active && !serial_ready) text = inFocus ? '請返回主頁連接 BLE。' : '請先在「裝置」連接 BLE。';
        else if (active && missing.length) text = (inFocus ? '請返回主頁' : '請到「使用者」') + '填寫' + missing.join('、') + '。';
        if (text !== guide.textContent) guide.textContent = text;
        guide.hidden = !text;
    }
    new MutationObserver(setupGuide).observe(hub, { attributes: true, attributeFilter: ['data-experiment'] });
    new MutationObserver(setupGuide).observe(document.getElementById('bleStatus'), { attributes: true, attributeFilter: ['data-state'] });
    document.getElementById('userForm').addEventListener('input', () => {
        document.getElementById('userFeedback').textContent = '';
        setupGuide();
    });
    setupGuide();

    function focusExperiment(active) {
        root.classList.toggle('experiment-focus', active);
        leave.hidden = !active;
        setupGuide();
        requestAnimationFrame(() => {
            if (active && chartSidebarExpanded && isDesktopTwoPanelLayout()) {
                applyAppLayoutWidth(Math.max(left.clientWidth, layout.clientWidth - 390), false);
            } else syncAppLayoutWidth();
            hub.scrollIntoView({ block: 'start' });
            (active ? leave : enter).focus({ preventScroll: true });
            refreshVisibleCharts();
        });
    }
    enter.addEventListener('click', async () => {
        if (enter.hidden) return;
        if (document.fullscreenEnabled) {
            try { await root.requestFullscreen(); } catch { /* Use the same layout in the current window. */ }
        }
        focusExperiment(true);
    });
    leave.addEventListener('click', async () => {
        if (document.fullscreenElement === root) await document.exitFullscreen();
        else focusExperiment(false);
    });
    document.addEventListener('fullscreenchange', () => {
        if (root.classList.contains('experiment-focus') && document.fullscreenElement !== root) focusExperiment(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !document.fullscreenElement && root.classList.contains('experiment-focus')
            && !document.querySelector('dialog[open]')) focusExperiment(false);
    });

    for (const modal of document.querySelectorAll('.modal')) {
        const feedback = modal.querySelector('.local-feedback');
        modal.addEventListener('click', () => { feedback.textContent = ''; }, true);
        new MutationObserver(() => {
            if (modal.style.display === 'none') feedback.textContent = '';
        }).observe(modal, { attributes: true, attributeFilter: ['style'] });
    }

    const links = document.querySelectorAll('#title nav a');
    function markSection(current) {
        for (const link of links) {
            if (link === current) link.setAttribute('aria-current', 'location');
            else link.removeAttribute('aria-current');
        }
    }
    function followScroll() {
        const top = layout.getBoundingClientRect().top + 48;
        const visible = Array.from(links).filter(link => document.querySelector(link.hash).getBoundingClientRect().top <= top);
        if (visible.length) markSection(visible.at(-1));
    }
    left.addEventListener('scroll', followScroll, { passive: true });
    layout.addEventListener('scroll', followScroll, { passive: true });
    markSection(links[0]);
    for (const link of links) {
        link.addEventListener('click', event => {
            event.preventDefault();
            markSection(link);
            const section = document.querySelector(link.hash);
            section.querySelector('.accordion-toggle[aria-expanded="false"]')?.click();
            const heading = section.querySelector('h2');
            heading.tabIndex = -1;
            heading.focus({ preventScroll: true });
            section.scrollIntoView({ block: 'start' });
        });
    }
})();
