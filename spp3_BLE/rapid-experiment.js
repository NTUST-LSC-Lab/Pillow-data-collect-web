// EXP03 and EXP05 share the five-scan protocol, never the pending request or device cache.
function createRapidDevice(options, invalidatePreparation) {
    const now = () => performance.now();
    const height = options.heightControl;
    const send = options.sendRapidCommand, query = options.sendRapidQuery;
    const connected = () => Boolean(options.getSystemState().connected);
    let pending = null, lastPoll = -Infinity;
    let firmwareProfile = '', firmwareAnchors = {};
    const profileKey = c => JSON.stringify([c.subject, c.record?.profile || options.getUserProfile()]);
    function request(command, accept, timeout = 15000, poll) {
        if (pending) return Promise.reject(new Error('上一個裝置操作尚未完成'));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (pending?.id) options.sendExperimentCommand(`EXP02,STOP,${pending.id}`);
                invalidatePreparation(false);
                fail(pending?.id ? '等待裝置回覆逾時，已送出停止指令；請確認裝置狀態後重新抽乾。' : '等待裝置回覆逾時，請重新確認連線與裝置狀態。');
            }, timeout);
            pending = { accept, resolve, reject, timer, poll, family: command.split(',')[0], id: command.startsWith('EXP02,') ? command.split(',')[2] : null };
            try { if (command.startsWith('EXP02,')) options.sendExperimentCommand(command); else if (/^ANCHOR,GET,/.test(command)) query(command); else send(command); } catch (e) { fail(e.message); }
        });
    }
    function fail(text) {
        if (!pending) return;
        const p = pending; pending = null; clearTimeout(p.timer); p.reject(new Error(text));
    }
    async function syncFirmwareProfile(cal) {
        const p = options.getUserProfile();
        const pk = JSON.stringify([cal.subject, p]);
        if (firmwareProfile !== pk) {
            await request(`USER,${p.gender === 'male' ? 1 : 0},${p.age_years},${Math.trunc(p.body_height_cm)},${Math.trunc(p.body_weight_kg)}`, a => a[0] === 'USER' && a[1] === 'OK');
            firmwareProfile = pk; firmwareAnchors = {};
        }
    }
    async function captureFirmwareAnchor(cal, report) {
        invalidatePreparation(true);
        await syncFirmwareProfile(cal);
        const target = cal.pose === '1' ? 'BSHS' : 'BLHL';
        const expected = { ...height.getState() }, profile = firmwareProfile;
        delete firmwareAnchors[target];
        let started = false, done = false, quality = null, receivedAt = null, progress = '';
        try {
            await request('FEATURE,POSE,ON', a => a[0] === 'FEATURE' && a[1] === 'STATUS' &&
                ['POSE', 'PRED', 'LEGACY'].every((name, i) => a.indexOf(name) >= 0 && a[a.indexOf(name) + 1] === (i === 0 ? '1' : '0')));
            report('正在收取按鈕後五筆有效新讀值並計算平均，請保持姿勢並自然呼吸。');
            const anchor = await request(`ANCHOR,START,${target},5`, (a, receipt) => {
                if (a.join(',') === `ANCHOR,OK,START,${target}`) throw new Error('目前韌體不支援五筆校正，請使用與實驗01相同的五筆校正版韌體。');
                if (a.join(',') === `ANCHOR,OK,START,${target},5`) started = true;
                if (started && a.length === 11 && a.slice(0, 4).join(',') === `ANCHOR,PROGRESS,V1,${target}` &&
                    a[5] === '5' && ['WAIT_SETTLE', 'COLLECTING', 'DONE', 'TIMEOUT'].includes(a[6]) &&
                    [4, 7, 8, 9, 10].every(i => /^\d+$/.test(a[i]) && Number.isSafeInteger(Number(a[i]))) &&
                    Number(a[4]) <= 5 && a.slice(8).every(n => Number(n) <= Number(a[7]))) {
                    progress = `已收到 ${a[4]}/5 筆；掃描 ${a[7]} 次，讀取失敗：Monitor ${a[8]}、Neck ${a[9]}、Head ${a[10]} 次。`;
                    report(progress + ' 請保持姿勢。');
                }
                if (started && a.join(',') === `ANCHOR,STATUS,TIMEOUT,${target}`) throw new Error(`裝置校正逾時（20 秒）。${progress} 未保存新的校正基準。`);
                if (started && !done && a.join(',') === `ANCHOR,STATUS,DONE,${target}`) {
                    done = true; query(`ANCHOR,GET,${target}`);
                }
                if (done && a[0] === 'ANCHOR' && a[1] === 'QUALITY' && a[2] === target) {
                    if (a.length !== 5 || a[3] !== '5' || !['STABLE', 'HIGH_VARIATION'].includes(a[4])) throw new Error('裝置未確認五筆校正資料，請重新校正。');
                    quality = a[4];
                }
                if (!done || a[0] !== 'ANCHOR' || a[1] !== 'OK' || a[2] !== target) return false;
                if (!quality || a.length !== 8 || !a.slice(3).every(v => v !== '' && Number.isFinite(Number(v))) ||
                    a.slice(3, 6).some(v => Number(v) <= 0) ||
                    Number(a[6]) !== expected.head || Number(a[7]) !== expected.neck) throw new Error('裝置校正基準的壓力或高度不符，請重新校正。');
                receivedAt = receipt?.timestamp_iso || new Date().toISOString();
                return true;
            }, 90000, () => query('ANCHOR,STATUS'));
            await height.prepare();
            const state = height.getState();
            if (!connected() || !state.ready || state.head !== expected.head || state.neck !== expected.neck) throw new Error('校正期間裝置高度或連線狀態已變更，請重新校正。');
            if (firmwareProfile !== profile || profileKey(cal) !== profile) throw new Error('受測者資料已變更，請關閉並重新開啟校正。');
            firmwareAnchors[target] = anchor.slice(3).join(',');
            return { head: state.head, neck: state.neck, sampleCount: 5, quality,
                pressure: { monitor_adc: Number(anchor[3]), neck_adc: Number(anchor[4]), head_adc: Number(anchor[5]), timestamp_iso: receivedAt } };
        } catch (error) {
            cal.after = Infinity;
            report(error.message + ' 正在取消擷取並重新確認裝置狀態。');
            try {
                if (!connected()) throw new Error('BLE 已斷線，請重新連線並開啟校正。');
                await request('ANCHOR,CANCEL', a => a.join(',') === 'ANCHOR,OK,CANCEL');
                await height.prepare();
                cal.after = now();
            } catch (recovery) { throw new Error(`${error.message} 恢復失敗：${recovery.message}`); }
            throw new Error(error.message + ' 已重新確認裝置狀態；請等待新壓力，重新勾選後再校正。');
        }
    }

    function receive(line, a, receipt) {
        if (pending) {
            if (a[1] === 'ERR' && a[0] === pending.family && (!pending.id || a[2] === pending.id || a.length === 3)) fail(a[0] === 'EXP02' && a[2] === 'BAD_COMMAND' ? '目前韌體不支援分段抽乾流程，請使用 spp3_BLE_v4_model 配對韌體；準備測試仍保持停用。' : `裝置回覆：${line}`);
            else {
                try { if (pending.accept(a, receipt)) { const p = pending; pending = null; clearTimeout(p.timer); p.resolve(a); } }
                catch (e) { fail(e.message); }
            }
        }
    }
    function checkProfile(c) {
        if (firmwareProfile !== profileKey(c) || !firmwareAnchors.BSHS || !firmwareAnchors.BLHL) throw new Error('分類校正不屬於目前受試者，請重新校正兩個姿勢。');
    }
    async function verifyAnchors() {
        for (const target of ['BSHS', 'BLHL']) {
            const a = await request(`ANCHOR,GET,${target}`, a => a[0] === 'ANCHOR' && a[1] === 'OK' && a[2] === target && a.length === 8);
            if (a.slice(3).join(',') !== firmwareAnchors[target]) throw new Error('韌體校正基準已變更，請重新校正。');
        }
    }
    async function drain(id) {
        let ack = false;
        await request(`EXP02,DRAIN,${id}`, a => {
            if (a.join(',') === `EXP02,ACK,${id},DRAIN`) ack = true;
            return ack && a.join(',') === `EXP02,DRAINED,${id}`;
        }, 660000, () => query(`EXP02,STATUS,${id}`));
    }
    async function fill(id, dryId, anchor, poseName) {
        let ack = false;
        await request(`EXP02,START,${id},HEIGHT_DRY,${anchor.head.toFixed(1)},${anchor.neck.toFixed(1)},${dryId}`, a => {
            if (a.join(',') === `EXP02,ACK,${id},HEIGHT_DRY`) ack = true;
            if (!(ack && a[0] === 'EXP02' && a[1] === 'DONE' && a[2] === id && a.length === 7)) return false;
            if (Number(a[5]) !== anchor.head || Number(a[6]) !== anchor.neck) throw new Error(`裝置完成高度與${poseName}校正高度不符`);
            return true;
        }, 660000, () => query(`EXP02,STATUS,${id}`));
        await height.prepare();
    }
    return {
        request, fail, receive, syncFirmwareProfile, captureFirmwareAnchor,
        checkProfile, verifyAnchors, drain, fill,
        get pending() { return pending; },
        get anchors() { return firmwareAnchors; },
        reset() { firmwareProfile = ''; firmwareAnchors = {}; },
        stopHeight() {
            if (pending?.family === 'EXP02' && pending.id) options.sendExperimentCommand(`EXP02,STOP,${pending.id}`);
        },
        tick() {
            if (pending?.poll && now() - lastPoll > 1000) { lastPoll = now(); pending.poll(); }
        }
    };
}

// EXP03 uses the existing calibration view and queued firmware protocol.
// Raw pressure/classification receipts remain separate; formal rows identify held predictions.
function createRapidExperiment(root, options) {
    const now = () => performance.now();
    const height = options.heightControl;
    const send = options.sendRapidCommand;
    const query = options.sendRapidQuery;
    let calibration, busy = false, preparedKey = '', overviewKey = '';
    let drained = null;
    let pose = '1', current = null;
    let latest = null, message = '請先完成兩姿勢校正，並截圖儲存校正總覽。';
    let chart = null, lastModelSession = null, viewedRunId = '';
    const runs = [];
    const connected = () => Boolean(options.getSystemState().connected);
    const view = document.getElementById('comfortExperimentTemplate').content.firstElementChild.cloneNode(true);
    // Keep the calibration DOM, fields, suggestion and adjustments identical to EXP02.
    view.querySelectorAll(':scope > section')[2].hidden = true;
    view.querySelectorAll(':scope > section')[1].append(view.querySelector('#comfortStatus'));
    view.classList.add('rapid-calibration');
    view.querySelector(':scope > section').classList.add('rapid-subject');
    const setup = document.createElement('details'); setup.className = 'rapid-setup'; setup.open = true;
    const setupSummary = document.createElement('summary'); setupSummary.textContent = '受測者與校正';
    setup.append(setupSummary, view);
    const section = document.createElement('section'); section.className = 'comfort-section rapid-test';
    section.innerHTML = `
        <div class="rapid-heading">
          <div><h4>20 筆雙模型姿勢辨識</h4><p data-rapid="fixed" class="pressure-run-summary">固定高度：尚未準備</p></div>
          <div class="rapid-clock"><strong data-rapid="elapsed">00.0</strong><span>秒（含等待）</span></div>
        </div>
        <div class="comfort-buttons rapid-height-actions">
          <button type="button" data-rapid="reset" hidden>重新建立此受試者校正</button>
          <button type="button" class="primary" data-rapid="drain" disabled>受試者已離枕，抽乾並恢復開機高度</button>
          <button type="button" data-rapid="abort" hidden>停止抽乾／充氣</button>
          <button type="button" class="primary" data-rapid="prepare" disabled>套用姿勢一高度，準備測試</button>
        </div>
        <div class="rapid-pose-row">
          <div class="comfort-buttons" role="group" aria-label="本輪睡姿">
            <button type="button" data-rapid-pose="1" aria-pressed="true">姿勢一 · 仰躺</button>
            <button type="button" data-rapid-pose="5" aria-pressed="false">姿勢五 · 正側躺</button>
          </div>
          <p data-rapid="progress">姿勢一：未完成 · 姿勢五：未完成</p>
        </div>
        <label><input type="checkbox" data-rapid="empty"> 已確認受試者離枕，準備以選定姿勢重新躺下</label>
        <p class="pressure-field-hint">先確認即時壓力持續更新。頭部接觸枕頭時按開始，收滿20筆無歷史可用分類（含沿用）後停止；開頭無結果會延長等待。請維持指定姿勢並自然呼吸。</p>
        <div class="comfort-buttons rapid-actions">
          <button type="button" class="primary" data-rapid="start" disabled>開始記錄 20 筆</button>
          <button type="button" data-rapid="stop" hidden>提前結束</button>
          <button type="button" class="primary" data-rapid="finish" hidden>完成本輪</button>
          <button type="button" data-rapid="retry" disabled>重新測試本輪</button>
          <button type="button" data-rapid="export" disabled>儲存CSV、結果總覽與壓力曲線</button>
        </div>
        <p data-rapid="status" role="status" aria-live="polite"></p>
        <div class="rapid-timing"><div class="rapid-checkpoints" data-rapid="checkpoints"></div></div>
        <p data-rapid="live" class="pressure-field-hint">等待壓力與分類資料</p>
        <div data-rapid="model-live" class="pressure-field-hint">等待模型結果</div>
        <p data-rapid="quality" class="pressure-field-hint"></p>
        <details class="rapid-disclosure" data-rapid-disclosure="records"><summary>壓力曲線、逐秒結果與各輪比較</summary>
          <div class="rapid-detail-body">
            <label class="rapid-run-picker">查看輪次 <select data-rapid="view-run" aria-label="查看記錄輪次"></select></label>
            <div class="pressure-chart-wrap"><canvas data-rapid="chart" aria-label="含等待時間的 Monitor、Neck、Head ADC 曲線"></canvas></div>
            <h4 class="rapid-seconds-title">正式第1～20筆分類結果（每秒一筆）</h4>
            <div class="comfort-trial-table rapid-seconds-table"><table><thead><tr><th>正式筆／實際秒</th><th>無歷史</th><th>Group1機率</th><th>Group2機率</th><th>有歷史</th><th>Group1機率</th><th>Group2機率</th></tr></thead><tbody data-rapid="seconds"></tbody></table></div>
            <p class="pressure-field-hint">Group1＝姿勢1、2；Group2＝姿勢3、4、5。第一筆有效無歷史結果所在秒起，每秒記錄一筆；無效或缺訊息沿用同輪、同分類工作該模型最近有效結果，計入可用筆數。沿用會標記來源，並非新推論；有歷史暖機保留，不等待有歷史滿20筆。原始事件CSV保存等待、暖機與無效資料。實際睡姿由操作者選擇，模型不細分五種姿勢。</p>
            <h4>各輪正式第3、5、10、15、20筆比較（含沿用）</h4>
            <div class="comfort-trial-table"><table><thead><tr><th>實際睡姿／輪次／模型</th><th>第3筆</th><th>第5筆</th><th>第10筆</th><th>第15筆</th><th>第20筆</th><th>狀態</th></tr></thead><tbody data-rapid="results"></tbody></table></div>
          </div>
        </details>
        <details class="rapid-disclosure"><summary>操作與儲存說明</summary>
          <div class="rapid-detail-body">
            <p class="pressure-field-hint"><strong>開始前必須完成同一位受測者的姿勢一、姿勢五校正，並等待裝置確認兩組分類校正基準。</strong>無歷史與有歷史模型都需要這兩組基準；缺少任一組時無法開始測試。換人須重新校正。</p>
            <p class="pressure-field-hint">兩種睡姿皆固定使用姿勢一校正高度。先儲存校正總覽，再請受試者離枕。裝置會逐顆抽乾氣囊，再充氣恢復開機高度；完成後才能套用姿勢一高度。全程請保持離枕。</p>
            <p class="pressure-field-hint">本輪結束後可按「重新測試本輪」，保留原資料並選回同一姿勢。請先離枕、重新勾選確認，再於躺下時按「開始記錄20筆」。重測另增輪次，不覆蓋原輪，也不重新充放氣。</p>
            <p class="pressure-field-hint">依姿勢一／姿勢五分別儲存CSV、結果總覽及每輪壓力曲線；檔名不含時間戳記。再次儲存會先確認更新同名檔，重測另增輪次，輪次編號沿用本頁整體順序。壓力與分類保留各自時間；離開或重新整理前請先儲存。不同實驗批次請選不同資料夾。</p>
          </div>
        </details>`;
    const records = section.querySelector('[data-rapid-disclosure="records"]');
    records.classList.add('rapid-records');
    root.append(setup, section, records);
    const n = id => root.querySelector(`[data-rapid="${id}"]`);
    const info = () => calibration?.getCalibration();
    const key = () => { const c = info(); return c?.valid ? JSON.stringify([c.subject, c.record.profile, c.record.anchors]) : ''; };
    const active = () => Boolean(current?.recording || current?.awaitingConfirmation);
    const locked = () => busy || active();
    const cell = (run, second, kind) => rapidRowModelValues(rapidSecondRows(run)[second - 1], kind)[0];
    const pressureFresh = () => latest && Number.isFinite(latest.receivedMonotonicMs) && now() >= latest.receivedMonotonicMs && now() - latest.receivedMonotonicMs < 3000;
    const viewedRun = () => subjectRuns().find(r => r.id === viewedRunId) || subjectRuns().at(-1);
    const device = createRapidDevice(options, capturing => {
        if (capturing) preparedKey = overviewKey = '';
        drained = null;
    });
    const { request, fail, syncFirmwareProfile, captureFirmwareAnchor } = device;
    calibration = createComfortExperiment(view, {
        ...options, calibrationOnly: true, experimentId: '03', folderId: 'ipillow-experiment-03',
        calibrationDescription: '校正值為按下「校正完成」後，ESP32 收取五筆有效新讀值的模型平均；卡片、總覽與模型使用相同基準。時間為基準讀回時間。',
        isLocked: locked, beforeCalibrationPrepare: syncFirmwareProfile, beforeCalibrationSave: captureFirmwareAnchor,
        onCalibrationChanged: () => { overviewKey = preparedKey = ''; drained = null; n('empty').checked = false; },
        onCalibrationOverviewSaved: () => { overviewKey = key(); preparedKey = ''; drained = null; n('empty').checked = false; message = '校正總覽已儲存。請受試者離枕，再按「受試者已離枕，抽乾並恢復開機高度」。'; },
        onChange: () => { if (calibration) render(); }
    });
    async function operate(work) {
        busy = true; render();
        try { await work(); }
        catch (e) { preparedKey = ''; message = e.message; }
        finally { busy = false; calibration.refresh(); }
    }
    const fixedReady = () => {
        const c = info(), state = height.getState();
        return Boolean(preparedKey && preparedKey === key() && c?.valid && connected() && !options.getSystemState().autoHeightPossible && state.ready &&
            state.head === c.record.anchors['1'].head && state.neck === c.record.anchors['1'].neck);
    };
    const canRetry = () => Boolean(current && current.subject === info()?.subject && !current.recording &&
        !busy && !device.pending && !calibration.isBusy() && fixedReady());
    n('reset').addEventListener('click', () => {
        if (locked()) return;
        drained = null; preparedKey = overviewKey = ''; device.reset();
        calibration.resetCalibration(); message = '請以更新後的個人資料重新完成兩姿勢校正。'; render();
    });
    n('drain').addEventListener('click', () => {
        if (locked() || !connected() || !key() || overviewKey !== key()) return;
        operate(async () => {
            const k = key(), id = 'D03' + Date.now().toString(36).toUpperCase();
            drained = null; preparedKey = ''; n('empty').checked = false;
            message = '正在逐顆抽乾氣囊並充氣恢復開機高度，請受試者保持離枕；等待裝置完成回報。';
            render();
            await device.drain(id);
            if (key() !== k || !connected()) throw new Error('受試者或校正資料已變更，請重新儲存總覽並抽乾。');
            drained = { key: k, id };
            message = '已恢復開機高度。請保持離枕，可以按「套用姿勢一高度，準備測試」。';
        });
    });
    n('abort').addEventListener('click', () => {
        device.stopHeight();
    });
    n('prepare').addEventListener('click', () => {
        if (locked() || !key() || overviewKey !== key() || drained?.key !== key()) return;
        operate(async () => {
            const c = info(), k = key();
            device.checkProfile(c);
            message = '確認分類基準，套用姿勢一高度，等待裝置到位…';
            await device.verifyAnchors();
            const anchor = c.record.anchors['1'], dryId = drained.id;
            drained = null; // A failed/interrupted fill must start with a new drain.
            const id = 'F03' + Date.now().toString(36).toUpperCase();
            await device.fill(id, dryId, anchor, '姿勢一');
            if (key() !== k) throw new Error('受試者或校正資料已改變，請重新儲存校正總覽');
            preparedKey = k; n('empty').checked = false;
            message = '姿勢一高度已到位。請選睡姿並勾選離枕確認，再請受試者躺下，操作者按開始記錄。';
        });
    });
    section.querySelectorAll('[data-rapid-pose]').forEach(button => button.addEventListener('click', () => {
        if (locked()) return;
        pose = button.dataset.rapidPose; current = null; n('empty').checked = false; render();
    }));
    n('empty').addEventListener('change', render);
    n('view-run').addEventListener('change', () => { viewedRunId = n('view-run').value; render(); });
    n('start').addEventListener('click', async () => {
        if (locked() || !fixedReady() || !n('empty').checked) return;
        if (!pressureFresh()) { message = '尚未收到近期壓力，請確認三顆ADC持續更新後再開始。'; render(); return; }
        const c = info(), startedAt = new Date().toISOString();
        const run = current = { subject: c.subject, profile: { ...c.record.profile }, calibration: JSON.parse(JSON.stringify(c.record.anchors)),
            firmwareCalibration: Object.fromEntries(Object.entries(device.anchors).map(([name, value]) => [name, value.split(',').map(Number)])),
            dataOrigin: options.simulated ? 'SIMULATED' : 'DEVICE', pose, head: height.getState().head, neck: height.getState().neck,
            id: startedAt + '-' + (runs.length + 1), startedAt, start: now(), recording: true, awaitingConfirmation: false,
            events: [], duration_ms: 0, status: '記錄中', classificationStarted: false, session: null, lastSequence: null, blockedSession: lastModelSession };
        runs.push(run); viewedRunId = run.id; n('empty').checked = false;
        message = '正在啟動新的分類工作；等待第一筆有效無歷史結果，再累積20筆可用分類。'; render();
        try {
            // STOP is acknowledged before START so an already-running session cannot leak its history into this round.
            await request('CLASSIFY,STOP', a => a.join(',') === 'CLASSIFY,OK,STOP');
            if (!run.recording) return;
            await request('CLASSIFY,START', a => a.join(',') === 'CLASSIFY,OK,START');
            if (!run.recording) return;
            run.classificationStarted = true; run.startAckElapsedMs = now() - run.start;
            query('CLASSIFY,GET'); message = '記錄中，請維持指定睡姿並自然呼吸。'; render();
        } catch (e) {
            if (run.recording) { message = e.message; stop('分類啟動失敗'); }
        }
    });
    function stop(status) {
        if (!current?.recording) return;
        current.duration_ms = Math.min(rapidEndMs(current), now() - current.start);
        current.recording = false; current.awaitingConfirmation = true; current.status = status;
        fail('本輪已停止'); send('CLASSIFY,STOP'); render();
    }
    n('stop').addEventListener('click', () => { message = '已保留部分資料，本輪未滿20筆可用分類。'; stop('提前結束'); });
    n('finish').addEventListener('click', () => {
        if (!current?.awaitingConfirmation) return;
        current.awaitingConfirmation = false;
        message = '本輪已確認。請先離枕，再選另一個姿勢或重新測試。'; calibration.refresh();
    });
    n('retry').addEventListener('click', () => {
        if (!canRetry()) return;
        pose = current.pose;
        current.awaitingConfirmation = false;
        current = null;
        n('empty').checked = false;
        message = `已準備重測姿勢${pose === '1' ? '一' : '五'}，原輪資料保留。請先離枕並重新勾選確認，再於躺下時按「開始記錄20筆」；將新增一輪。`;
        calibration.refresh();
    });
    const comparison = (records) => ({ title: `${options.simulated ? '模擬資料｜' : ''}${info().subject}｜姿勢${records[0].pose === '1' ? '一' : '五'}｜實驗03雙模型20筆結果（含沿用）`,
        details: [comfortProfileText(info().record?.profile), '從第一筆有效無歷史結果所在秒起累積20筆；開頭等待另計，原始事件保留。',
            'Group1＝姿勢1、2；Group2＝姿勢3、4、5。缺值／無效沿用同輪前值，有歷史暖機不補。',
            '可用＝新結果＋沿用，沿用並非新推論；請依CSV來源欄位區分。',
            ...records.map(r => { const q = rapidCompleteness(r); return `輪次${subjectRuns().indexOf(r) + 1}：實際${(r.duration_ms / 1000).toFixed(1)}秒；開頭等待${rapidFormalStart(r) === null ? '尚無首筆' : rapidFormalStart(r) / 1000 + '秒'}；無歷史新${q.staticFresh}＋沿用${q.staticHeld}；有歷史新${q.historyFresh}＋沿用${q.historyHeld}。`; })],
        sections: [{ title: '本姿勢測試輪次', headers: ['姿勢／輪次／模型', '第3筆', '第5筆', '第10筆', '第15筆', '第20筆', '狀態'], widths: [185, 130, 130, 130, 130, 130, 180],
            rows: records.flatMap(r => ['staticModel', 'historyModel'].map(kind => [`姿勢${r.pose}／${subjectRuns().indexOf(r) + 1}／${kind === 'staticModel' ? '無歷史' : '有歷史'}`,
                ...RAPID_CHECKPOINTS.map(second => cell(r, second, kind)), r.status])) }] });
    function subjectRuns() { return runs.filter(r => r.subject === info()?.subject); }
    n('export').addEventListener('click', async () => {
        if (locked() || !info()?.folder) return;
        busy = true; render();
        try {
            const c = info(), records = subjectRuns(), batches = rapidExportBatches(records, c.subject);
            if (!batches.length) { message = '尚無測試資料可儲存。'; return; }
            const permission = { mode: 'readwrite' };
            if (await c.folder.queryPermission(permission) !== 'granted' && await c.folder.requestPermission(permission) !== 'granted') {
                throw new Error('未取得寫入權限，請重新選擇儲存資料夾');
            }
            const existing = [];
            for (const batch of batches) for (const name of batch.names) {
                try { await c.folder.getFileHandle(name); existing.push(name); }
                catch (e) { if (e.name !== 'NotFoundError') throw e; }
            }
            if (existing.length && !window.confirm(`以下同名檔案將更新為本頁資料，是否覆蓋？不同實驗批次請取消並另選資料夾。\n${existing.join('\n')}`)) {
                message = '已取消儲存，原檔與本頁資料保留。'; return;
            }
            const files = [];
            for (const batch of batches) {
                const csv = rapidCsvFiles(batch.entries.map(e => e.run));
                files.push([batch.names[0], csv.seconds], [batch.names[1], csv.events],
                    [batch.names[2], buildComfortImage(comparison(batch.entries.map(e => e.run)))]);
                for (let i = 0; i < batch.entries.length; i++) {
                    const e = batch.entries[i];
                    files.push([batch.names[i + 3], await rapidPressurePng(e.run, e.index)]);
                }
            }
            for (const [name, content] of files) await writeRapidFile(c.folder, name, content);
            message = `已依${batches.length}種姿勢儲存${batches.length * 2}份CSV、${batches.length}份結果總覽SVG及${records.length}張壓力曲線PNG。`;
        } catch (e) { message = `儲存未完成：${e.message}。本頁資料仍保留，可重試；請勿只依部分檔案判定已全部儲存。`; }
        finally { busy = false; render(); }
    });
    function render() {
        if (current?.recording) current.duration_ms = Math.min(now() - current.start, rapidEndMs(current));
        const c = info(), ready = fixedReady(), k = key();
        n('reset').hidden = !c?.record || c.valid; n('reset').disabled = locked();
        n('drain').disabled = locked() || !connected() || !k || overviewKey !== k;
        n('prepare').disabled = locked() || !connected() || !k || overviewKey !== k || drained?.key !== k;
        n('abort').hidden = !busy || device.pending?.family !== 'EXP02';
        n('fixed').textContent = c?.valid ? `固定高度：姿勢一　Head ${c.record.anchors['1'].head} cm／Neck ${c.record.anchors['1'].neck} cm · ${ready ? '已到位' : '尚未準備或待確認'}` : '固定高度：尚未準備';
        n('start').disabled = locked() || !ready || !n('empty').checked || !pressureFresh();
        n('retry').disabled = !canRetry();
        n('empty').disabled = locked() || !ready;
        section.querySelectorAll('[data-rapid-pose]').forEach(b => { b.disabled = locked(); b.setAttribute('aria-pressed', String(b.dataset.rapidPose === pose)); });
        n('stop').hidden = !current?.recording;
        n('finish').hidden = !current?.awaitingConfirmation;
        n('export').disabled = locked() || !c?.folder || !subjectRuns().length;
        n('status').textContent = message;
        const elapsed = current ? (current.duration_ms || 0) / 1000 : 0;
        n('elapsed').textContent = elapsed.toFixed(1).padStart(4, '0');
        const usable = current ? rapidCompleteness(current).staticValid : 0;
        n('checkpoints').replaceChildren(...RAPID_CHECKPOINTS.map(s => { const span = document.createElement('span'); span.textContent = `第 ${s} 筆 ${usable >= s ? '✓' : '○'}`; return span; }));
        n('progress').textContent = ['1','5'].map(p => `姿勢${p}：${subjectRuns().filter(r => r.pose === p && r.status === '20筆完成' && !r.awaitingConfirmation).length} 輪完成`).join(' · ');
        const body = n('results'); body.replaceChildren();
        subjectRuns().forEach((r, i) => ['staticModel', 'historyModel'].forEach(kind => {
            const tr = document.createElement('tr');
            [`姿勢${r.pose}／${i + 1}／${kind === 'staticModel' ? '無歷史' : '有歷史'}`, ...RAPID_CHECKPOINTS.map(second => cell(r, second, kind)), r.status]
                .forEach(value => { const td = document.createElement('td'); td.textContent = value; tr.append(td); }); body.append(tr);
        }));
        const viewing = viewedRun();
        n('view-run').replaceChildren(...subjectRuns().map((r, i) => { const option = document.createElement('option'); option.value = r.id; option.textContent = `第${i + 1}輪・姿勢${r.pose}・${r.status}`; return option; }));
        n('view-run').value = viewing?.id || ''; n('view-run').disabled = active() || busy;
        n('live').textContent = pressureFresh() ? `Monitor ${latest.monitor_adc}　Neck ${latest.neck_adc}　Head ${latest.head_adc} ADC` : '等待新的壓力資料';
        const secondsBody = n('seconds'); secondsBody.replaceChildren();
        if (viewing) {
            const passed = viewing.recording ? now() - viewing.start : viewing.duration_ms;
            for (const row of rapidSecondRows(viewing)) {
                const missing = viewing.recording && !row.complete ? '等待中' : row.status === 'NOT_RECORDED' ? '未記錄' : '缺資料';
                const tr = document.createElement('tr'); tr.dataset.second = String(row.second);
                [`${row.second}／${row.actualSecond ?? '—'}`, ...rapidRowModelValues(row, 'staticModel', missing), ...rapidRowModelValues(row, 'historyModel', missing)]
                    .forEach(value => { const td = document.createElement('td'); td.textContent = value; tr.append(td); }); secondsBody.append(tr);
            }
            const q = rapidCompleteness(viewing);
            const start = rapidFormalStart(viewing);
            n('quality').textContent = `${start === null ? (viewing.recording ? '等待第一筆有效無歷史結果；時間持續延長' : '本輪結束前未取得有效無歷史結果') : `開頭等待 ${start / 1000} 秒`}。無歷史可用 ${q.staticValid}/20 筆（新 ${q.staticFresh}＋沿用 ${q.staticHeld}）；有歷史可用 ${q.historyValid} 筆（新 ${q.historyFresh}＋沿用 ${q.historyHeld}，暖機不計）。`;
            const last = rapidSecondRows(viewing).filter(r => r.actualSecond !== null && (r.actualSecond - 1) * 1000 < passed).at(-1);
            const comparison = n('model-live');
            if (last && connected() && ready) {
                if (!comparison.childElementCount) {
                    comparison.innerHTML = ['無歷史', '有歷史'].map(name =>
                        `<div>${name} · <b></b><div class="model-confidence"></div></div>`).join('');
                }
                ['staticModel', 'historyModel'].forEach((kind, i) => {
                    const column = comparison.children[i];
                    column.querySelector('b').textContent = rapidRowModelValues(last, kind)[0];
                    renderModelConfidence(column.querySelector('.model-confidence'), last[kind].model, last[kind].status === 'HELD');
                });
            } else comparison.textContent = '等待第一筆有效無歷史結果';
        } else { n('quality').textContent = ''; n('model-live').textContent = '等待模型結果'; }
        if (root.isConnected && typeof Chart === 'function') {
            chart ||= new Chart(n('chart'), { type: 'line', data: { datasets: [] }, options: rapidChartOptions() });
            chart.data.datasets = rapidPressureDatasets(viewing);
            chart.options.scales.x.max = rapidChartOptions(viewing).scales.x.max; chart.update('none');
        }
        options.onChange?.();
    }
    function receiveLine(line, receipt = null) {
        const a = line.split(',').map(s => s.trim());
        device.receive(line, a, receipt);
        if (a[0] !== 'CLASSIFY' || a[1] !== 'DATA' || !receipt || !Number.isFinite(receipt.receivedMonotonicMs)) return;
        const result = parseDualPoseResult(line);
        if (!result) return;
        if (!current?.recording) { lastModelSession = result.session; return; }
        if (!current.classificationStarted || result.session === current.blockedSession) return;
        const elapsed_ms = receipt.receivedMonotonicMs - current.start;
        if (elapsed_ms <= 0 || elapsed_ms > rapidEndMs(current)) return;
        if (current.session !== null && result.session !== current.session) {
            const difference = (result.session - current.session) >>> 0;
            if (difference > 0 && difference < 0x80000000) { message = '分類工作已變更，本輪停止，請重新開始。'; stop('分類工作變更'); }
            return;
        }
        if (current.lastSequence !== null) {
            const difference = (result.sequence - current.lastSequence) >>> 0;
            if (difference === 0 || difference >= 0x80000000) return;
        }
        current.session = lastModelSession = result.session; current.lastSequence = result.sequence;
        current.events.push({ type: 'classification', elapsed_ms, received_at: receipt.timestamp_iso, result });
        render();
    }

    setInterval(() => {
        if (!root.isConnected) return;
        if (locked() || preparedKey) height.tick();
        device.tick();
        if (current?.recording) {
            if (!fixedReady()) { message = '裝置高度、控制狀態或受試者資料變更，本輪已中止。'; stop('狀態變更中止'); }
            else {
                current.duration_ms = Math.min(now() - current.start, rapidEndMs(current));
                if (rapidCompleteness(current).staticValid >= 20) { message = '無歷史20筆可用分類已完成（含沿用），請按「完成本輪」並儲存。'; stop('20筆完成'); }
            }
        }
        calibration.refresh();
    }, 250);
    return {
        refresh: () => calibration.refresh(), isBusy: () => locked() || calibration.isBusy(), isRunning: () => Boolean(current?.recording),
        ownsClassification: () => locked() || calibration.isBusy(),
        // Another experiment has replaced the device's USER/anchors. Keep the recorded runs.
        invalidateDeviceCalibration() {
            device.reset();
            preparedKey = overviewKey = '';
            drained = null;
            n('empty').checked = false;
            if (info()?.record) message = '裝置校正已變更，請重新校正兩姿勢。';
        },
        getUiState: () => ({ status: current?.recording ? 'running' : 'idle', statusText: current?.recording ? '累積20筆可用分類中' : preparedKey ? '已準備測試' : '待準備', hint: '校正 → 儲存總覽 → 離枕、抽乾並恢復開機高度 → 套用姿勢一高度 → 勾選確認 → 躺下記錄20筆（開頭等待會延長）。' }),
        receivePressure: sample => {
            if (![sample.monitor_adc, sample.neck_adc, sample.head_adc, sample.receivedMonotonicMs].every(Number.isFinite)) return;
            calibration.receivePressure(sample); latest = sample;
            if (current?.recording) { const t = sample.receivedMonotonicMs - current.start; if (t >= 0 && t <= rapidEndMs(current)) current.events.push({ ...sample, type: 'pressure', elapsed_ms: t, received_at: sample.timestamp_iso }); }
        }, receiveLine,
        onDisconnected: () => { drained = null; preparedKey = ''; device.reset(); fail('BLE 已斷線'); if (current?.recording) stop('BLE 斷線中止'); calibration.onDisconnected(); message = '上次連線已中斷。請確認 BLE 連線，重新校正並儲存總覽。'; },
        needsLeaveProtection: () => runs.length > 0 || calibration.needsLeaveProtection()
    };
}
