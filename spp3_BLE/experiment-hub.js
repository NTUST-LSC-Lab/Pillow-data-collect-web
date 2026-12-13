// Owns only the experiment panel; BLE, charts and system workflow stay in app.js.
function createExperimentHub(root, options = {}) {
    const selectionStorageKey = 'experimentHub.v4.currentExperiment';
    const pressureConfig = options.pressureConfig;
    const pressureId = pressureConfig?.experimentId;
    const comfortId = options.comfortConfig?.experimentId;
    const experimentRegistry = Array.from({ length: 9 }, (_, index) => {
        const id = String(index + 1).padStart(2, '0');
        return { id, title: id === '05' ? '頻繁翻身與穩定判定' : id === '04' ? '兩組高度躺枕／離枕偵測' : id === '03' ? '躺下後的快速姿勢辨識' : id === pressureId ? pressureConfig.title : id === comfortId ? options.comfortConfig.title : `Experiment ${id}` };
    });
    const experimentStates = new Map(experimentRegistry.map(experiment => [
        experiment.id, { status: '尚未開始' }
    ]));
    let currentExperiment = experimentRegistry[0].id;
    let initialized = false;
    let nodes;
    let pressureExperiment = null;
    let pressureView = null;
    let comfortExperiment = null;
    let comfortView = null;
    let rapidExperiment = null, rapidView = null;
    let turningExperiment = null, turningView = null;
    let occupancyExperiment = null, occupancyView = null;

    function setText(node, text) {
        if (node.textContent !== text) node.textContent = text;
    }

    function updateControls(uiState) {
        const selected = currentExperiment === pressureId && pressureExperiment;
        const comfortSelected = currentExperiment === comfortId && comfortExperiment;
        const rapidSelected = currentExperiment === '03' && rapidExperiment;
        const occupancySelected = currentExperiment === '04' && occupancyExperiment;
        const turningSelected = currentExperiment === '05' && turningExperiment;
        const state = turningSelected ? turningExperiment.getUiState() : occupancySelected ? occupancyExperiment.getUiState() : rapidSelected ? rapidExperiment.getUiState() : selected ? uiState || pressureExperiment.getUiState() : comfortSelected ? comfortExperiment.getUiState() : null;
        const running = pressureExperiment?.isBusy() || comfortExperiment?.isBusy() || rapidExperiment?.isBusy() || occupancyExperiment?.isBusy() || turningExperiment?.isBusy() || false;
        const index = experimentRegistry.findIndex(experiment => experiment.id === currentExperiment);
        nodes.prev.disabled = running || index === 0;
        nodes.next.disabled = running || index === experimentRegistry.length - 1;
        nodes.select.disabled = running;
        setText(nodes.status, state?.statusText || '尚未開始');
        nodes.status.className = `pill ${state?.status === 'completed' || state?.running ? 'pill-ok' : state?.status === 'interrupted' || state?.status === 'ended_early' ? 'pill-error' : 'pill-pending'}`;
        setText(nodes.start, selected ? '開始記錄' : '開始實驗');
        setText(nodes.finish, selected ? '提前結束' : '結束實驗');
        nodes.start.disabled = !state || state.startDisabled;
        nodes.finish.disabled = !state || state.finishDisabled;
        nodes.start.hidden = Boolean(comfortSelected || rapidSelected || occupancySelected || turningSelected);
        nodes.finish.hidden = Boolean(comfortSelected || rapidSelected || occupancySelected || turningSelected);
        nodes.export.hidden = !selected;
        nodes.export.disabled = !state || state.exportDisabled;
        nodes.retry.hidden = !selected;
        nodes.retry.disabled = !selected || !state || state.retryDisabled;
        setText(nodes.export, '儲存本輪 CSV＋線圖');
        setText(nodes.hint, state?.hint || '實驗流程尚未設定，暫時無法開始或結束實驗。');
    }

    function readSavedSelection() {
        try {
            const saved = localStorage.getItem(selectionStorageKey);
            return experimentRegistry.some(experiment => experiment.id === saved)
                ? saved : experimentRegistry[0].id;
        } catch (error) {
            return experimentRegistry[0].id;
        }
    }

    function saveSelection() {
        try {
            localStorage.setItem(selectionStorageKey, currentExperiment);
        } catch (error) {
            // Selection still works when browser storage is unavailable.
        }
    }

    function renderExperiment() {
        const index = experimentRegistry.findIndex(experiment => experiment.id === currentExperiment);
        const experiment = experimentRegistry[index];
        const state = experimentStates.get(currentExperiment);

        setText(nodes.counter, `實驗 ${experiment.id} / 09`);
        setText(nodes.title, experiment.title);
        nodes.select.value = experiment.id;
        root.dataset.experiment = experiment.id;
        const expand = root.querySelector('#expandExperiment');
        if (expand) expand.hidden = !['01', '02', '03', '04'].includes(experiment.id);
        nodes.status.textContent = state.status;
        nodes.prev.disabled = index === 0;
        nodes.next.disabled = index === experimentRegistry.length - 1;

        if (currentExperiment === pressureId && pressureExperiment) {
            // Detach/reattach the same view: drafts, run samples and its Chart survive navigation.
            nodes.view.replaceChildren(pressureView);
            pressureExperiment.refresh();
        } else if (currentExperiment === comfortId && comfortExperiment) {
            nodes.view.replaceChildren(comfortView);
            comfortExperiment.refresh();
        } else if (currentExperiment === '03' && rapidExperiment) {
            nodes.view.replaceChildren(rapidView);
            rapidExperiment.refresh();
        } else if (currentExperiment === '04' && occupancyExperiment) {
            nodes.view.replaceChildren(occupancyView);
            occupancyExperiment.refresh();
        } else if (currentExperiment === '05' && typeof createTurningExperiment === 'function') {
            if (!turningExperiment) {
                turningView = document.createElement('div');
                turningExperiment = createTurningExperiment(turningView, {
                    ...options, getUserProfile: options.getComfortProfile,
                    onChange: () => { if (currentExperiment === '05') updateControls(); }
                });
            }
            nodes.view.replaceChildren(turningView);
            turningExperiment.refresh();
        } else {
            const placeholder = document.createElement('p');
            placeholder.className = 'experiment-placeholder';
            placeholder.textContent = `${experiment.title} 的操作內容尚未設定。`;
            nodes.view.replaceChildren(placeholder);
        }
        updateControls();
    }

    function selectExperiment(id) {
        if (pressureExperiment?.isBusy() || comfortExperiment?.isBusy() || rapidExperiment?.isBusy() || occupancyExperiment?.isBusy() || turningExperiment?.isBusy()) {
            nodes.select.value = currentExperiment;
            return;
        }
        if (!experimentRegistry.some(experiment => experiment.id === id)) {
            return;
        }
        if (currentExperiment === '05' && id !== '05') turningExperiment?.deactivate();
        currentExperiment = id;
        renderExperiment();
        saveSelection();
    }

    function init() {
        if (!root || initialized) {
            return;
        }
        nodes = {
            prev: root.querySelector('#experimentPrev'),
            next: root.querySelector('#experimentNext'),
            counter: root.querySelector('#experimentCounter'),
            title: root.querySelector('#experimentTitle'),
            select: root.querySelector('#experimentSelect'),
            status: root.querySelector('#experimentStatus'),
            view: root.querySelector('#experimentView'),
            hint: root.querySelector('#experimentHint'),
            start: root.querySelector('#experimentStart'),
            finish: root.querySelector('#experimentFinish'),
            retry: root.querySelector('#experimentRetry'),
            export: root.querySelector('#experimentExport')
        };
        if (Object.values(nodes).some(node => !node)) {
            return;
        }

        const experimentOptions = experimentRegistry.map(experiment => {
            const option = document.createElement('option');
            option.value = experiment.id;
            option.textContent = experiment.id === pressureId || experiment.id === comfortId || ['03', '04', '05'].includes(experiment.id)
                ? `Experiment ${experiment.id}：${experiment.title}` : `${experiment.title}：尚未設定`;
            return option;
        });
        nodes.select.replaceChildren(...experimentOptions);
        nodes.prev.addEventListener('click', () => {
            const index = experimentRegistry.findIndex(experiment => experiment.id === currentExperiment);
            if (index > 0) selectExperiment(experimentRegistry[index - 1].id);
        });
        nodes.next.addEventListener('click', () => {
            const index = experimentRegistry.findIndex(experiment => experiment.id === currentExperiment);
            if (index < experimentRegistry.length - 1) selectExperiment(experimentRegistry[index + 1].id);
        });
        nodes.select.addEventListener('change', () => selectExperiment(nodes.select.value));
        if (pressureConfig && experimentRegistry.some(experiment => experiment.id === pressureId)) {
            const template = document.getElementById('pressureExperimentTemplate');
            pressureView = template.content.firstElementChild.cloneNode(true);
            pressureExperiment = createPressureCollectionExperiment(pressureView, {
                gapTimeoutMs: pressureConfig.gapTimeoutMs, conditions: pressureConfig.conditions,
                sendClassificationCommand: options.sendRapidCommand,
                sendExperimentCommand: options.sendExperimentCommand,
                sendCalibrationQuery: options.sendRapidQuery,
                setClassificationEnabled: options.setClassificationEnabled,
                getClassificationStatus: options.getClassificationStatus,
                getSystemState: options.getSystemState,
                heightControl: options.heightControl,
                getUserProfile: options.getUserProfile,
                getCalibrationProfile: options.getComfortProfile,
                getPose5Suggestion: options.getPose5Suggestion,
                onChange: state => { if (currentExperiment === pressureId) updateControls(state); }
            });
        }
        if (comfortId && typeof createComfortExperiment === 'function') {
            comfortView = document.getElementById('comfortExperimentTemplate').content.firstElementChild.cloneNode(true);
            comfortExperiment = createComfortExperiment(comfortView, {
                heightControl: options.heightControl, getSystemState: options.getSystemState,
                getUserProfile: options.getComfortProfile, getPose5Suggestion: options.getPose5Suggestion,
                sendExperimentCommand: options.sendExperimentCommand,
                onChange: () => { if (currentExperiment === comfortId) updateControls(); }
            });
        }
        if (typeof createRapidExperiment === 'function') {
        rapidView = document.createElement('div');
        rapidExperiment = createRapidExperiment(rapidView, {
            ...options, getUserProfile: options.getComfortProfile,
            onChange: () => { if (currentExperiment === '03') updateControls(); }
        });
        }
        if (typeof createOccupancyExperiment === 'function') {
            occupancyView = document.createElement('div');
            occupancyExperiment = createOccupancyExperiment(occupancyView, {
                ...options, getUserProfile: options.getComfortProfile,
                onChange: () => { if (currentExperiment === '04') updateControls(); }
            });
        }
        nodes.start.addEventListener('click', () => {
            if (currentExperiment === pressureId) pressureExperiment?.start();
        });
        nodes.finish.addEventListener('click', () => {
            if (currentExperiment === pressureId) pressureExperiment?.endEarly();
        });
        nodes.export.addEventListener('click', () => {
            if (currentExperiment === pressureId) pressureExperiment?.exportCsv();
        });
        nodes.retry.addEventListener('click', () => {
            if (currentExperiment === pressureId) pressureExperiment?.retryCurrent();
        });
        window.addEventListener('beforeunload', event => {
            if (pressureExperiment?.needsLeaveProtection() || comfortExperiment?.needsLeaveProtection() || rapidExperiment?.needsLeaveProtection() || occupancyExperiment?.needsLeaveProtection() || turningExperiment?.needsLeaveProtection()) {
                event.preventDefault();
                event.returnValue = '';
            }
        });

        initialized = true;
        selectExperiment(readSavedSelection());
    }

    return {
        init,
        isRunning: () => pressureExperiment?.isRunning() || rapidExperiment?.isRunning() || occupancyExperiment?.isRunning() || turningExperiment?.isRunning() || false,
        isSynchronizedRecording: () => pressureExperiment?.isRunning() || false,
        isComfortHolding: () => pressureExperiment?.isHeightSwitching() || comfortExperiment?.isHolding() || rapidExperiment?.isBusy() || occupancyExperiment?.isBusy() || turningExperiment?.isBusy() || false,
        receivePressure: sample => {
            pressureExperiment?.receivePressure(sample);
            comfortExperiment?.receivePressure(sample);
            rapidExperiment?.receivePressure(sample);
            occupancyExperiment?.receivePressure(sample);
            if (currentExperiment === '05') turningExperiment?.receivePressure(sample);
        },
        receiveInvalidPressure: sample => occupancyExperiment?.receivePressure(sample),
        receiveLine: (line, receipt) => {
            pressureExperiment?.receiveLine(line, receipt);
            comfortExperiment?.receiveLine(line);
            rapidExperiment?.receiveLine(line, receipt);
            occupancyExperiment?.receiveLine(line);
            if (!receipt) return;
            // Firmware has only one user. Never treat another experiment's anchors as ours.
            const replaced = /^(USER,OK|ANCHOR,OK,(START|CLEAR))(,|$)/.test(line);
            if (currentExperiment === '05' && replaced) rapidExperiment?.invalidateDeviceCalibration();
            if (currentExperiment === '05' || replaced) turningExperiment?.receiveLine(line, receipt);
        },
        onDisconnected: () => {
            pressureExperiment?.onDisconnected();
            comfortExperiment?.onDisconnected();
            rapidExperiment?.onDisconnected();
            occupancyExperiment?.onDisconnected();
            turningExperiment?.onDisconnected();
        }
    };
}
