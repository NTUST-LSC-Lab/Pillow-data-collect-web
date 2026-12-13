// Standalone experiment 05 simulator. No device or BLE commands.
(() => {
    const root = document.getElementById('turnlab');
    const el = (id) => root.querySelector('#ip-' + id);
    const buttons = (selector) => Array.from(root.querySelectorAll(selector));
    const label = (p) => (p === '1' ? '姿勢一' : '姿勢五');
    const pad = (x) => String(x).padStart(2, '0');
    const time = (ms) => pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60);
    const sec = (ms) => (ms / 1000).toFixed(2) + ' 秒';
    const titles = ['11', '55', '15', '51'];
    const textPair = (p) => label(p[0]) + ' → ' + label(p[1]);
    const headers = [
        'elapsed_time_s',
        'record_type',
        'actual_pose',
        'monitor_adc',
        'neck_adc',
        'head_adc',
        'monitor_kpa',
        'neck_kpa',
        'head_kpa',
        'prediction_no_history',
        'prediction_with_history'
    ];
    const eventNames = {
        開始記錄: 'recording_start',
        壓力: 'pressure',
        等待分類: 'classification_waiting',
        收到分類: 'classification',
        兩模型沿用: 'carried_forward_both',
        無歷史模型沿用: 'carried_forward_no_history',
        有歷史模型沿用: 'carried_forward_with_history',
        開始翻身: 'turning_start',
        重新躺穩: 'turning_end',
        結束本輪: 'recording_end',
        中止本輪: 'recording_abort'
    };
    const groupText = (group) => (group === 'G1' ? '1' : group === 'G2' ? '2' : '');
    const fileFor = (height, pair, attempt) =>
        'HeightPose' +
        height +
        '_StartPose' +
        pair[0] +
        '_EndPose' +
        pair[1] +
        '_Attempt' +
        pad(attempt) +
        '.csv';
    const folder = (batch) => 'Experiment05 / Subject' + user.slice(1) + ' / Calibration' + pad(batch);
    const factors = [
        [0.000007976305, -12.414949423913],
        [0.000004506, -8.7398532587],
        [0.0000038296, -7.1811602848]
    ];
    const convert = (vals) => vals.map((v, i) => (v * factors[i][0] + factors[i][1]).toFixed(5));
    const nominal = { 1: [1832050, 2124350, 2025650], 5: [2001240, 2314850, 2260510] };
    const defaults = () => ({ 1: { head: 7.5, neck: 10, adc: null }, 5: { head: 12.5, neck: 13, adc: null } });
    const sessions = {};
    const makeSession = () => ({ anchors: null, height: '5', pair: '11', runs: [], batch: '', summaries: [] });
    const initial = makeSession();
    initial.anchors = defaults();
    for (const p of ['1', '5']) initial.anchors[p].adc = nominal[p].slice();
    initial.height = '1';
    initial.batch = 1;
    initial.summaries.push({ batch: initial.batch, anchors: initial.anchors });
    sessions.S01 = initial;
    let user = 'S01',
        session = initial,
        phase = 'ready',
        run = null,
        last = null,
        draft = null,
        capturing = false,
        changing = null;
    let previewStart = performance.now(),
        latest = null,
        cueSent = false,
        audio = null,
        sound = false,
        finishedPreview = false;
    const active = () => ['pre', 'turn', 'post'].includes(phase);
    const busy = () => active() || !!draft || !!changing || capturing || phase === 'failed';
    const elapsed = () => Math.max(0, Math.round((performance.now() - run.zero) * run.speed));
    const byCondition = (h, p) =>
        session.runs.filter((x) => x.h === h && x.pair === p && x.batch === session.batch);
    const complete = (h, p) => byCondition(h, p).some((x) => x.status !== 'ABORT');
    const count = (h) => titles.filter((p) => complete(h, p)).length;
    // Keep selection and calibration interlocks identical to the interactive prototype.
    const pairButtons = el('pairs');
    for (let i = 1; i <= 10; i++) el('user').add(new Option(pad(i), 'S' + pad(i)));
    for (const p of titles) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'pair';
        b.dataset.pair = p;
        const title = document.createElement('span');
        title.textContent = textPair(p);
        b.append(title, document.createElement('em'));
        b.onclick = () => choose(session.height, p);
        pairButtons.append(b);
    }
    function resetPreview() {
        phase = 'ready';
        run = null;
        last = null;
        latest = null;
        previewStart = performance.now();
        finishedPreview = false;
    }
    function choose(h, p) {
        if (busy()) return;
        if (h !== session.height) {
            changing = { h, p };
        } else {
            session.pair = p;
            resetPreview();
        }
        render();
    }
    for (const b of buttons('[data-h]'))
        b.onclick = () => {
            const h = b.dataset.h;
            choose(h, h === session.height ? session.pair : titles.find((p) => !complete(h, p)) || '11');
        };
    el('dismiss').onclick = () => {
        changing = null;
        render();
    };
    el('apply').onclick = () => {
        if (!changing || changing.wait) return;
        changing.wait = true;
        render();
        setTimeout(() => {
            session.height = changing.h;
            session.pair = changing.p;
            changing = null;
            resetPreview();
            render();
        }, 850);
    };
    el('user').onchange = () => {
        user = el('user').value;
        session = sessions[user] ??= makeSession();
        resetPreview();
        el('preview').hidden = true;
        if (!session.anchors) openCalibration();
        else render();
    };
    function openCalibration() {
        if (busy()) return;
        draft = session.anchors ? JSON.parse(JSON.stringify(session.anchors)) : defaults();
        el('anchors').replaceChildren();
        for (const p of ['1', '5']) {
            const panel = document.createElement('div');
            panel.className = 'calblock';
            panel.dataset.cal = p;
            panel.innerHTML =
                '<div class="between"><strong>' +
                label(p) +
                '校正</strong><span class="quiet" data-quality></span></div><div class="row"><label>頭高 <input type="number" step="0.5" min="7" max="16" data-key="head"> cm</label><label>頸高 <input type="number" step="0.5" min="10" max="14" data-key="neck"> cm</label></div><div class="quiet" data-mean></div><label><input type="checkbox">已確認受測者躺穩</label><button type="button" >收取五筆</button>';
            el('anchors').append(panel);
            const check = panel.querySelector('[type=checkbox]');
            check.onchange = calControls;
            for (const field of panel.querySelectorAll('[type=number]')) {
                field.value = draft[p][field.dataset.key].toFixed(1);
                field.oninput = () => {
                    draft[p][field.dataset.key] = field.valueAsNumber;
                    draft[p].adc = null;
                    check.checked = false;
                    calControls();
                };
            }
            panel.querySelector('button').onclick = () => {
                if (capturing || !check.checked) return;
                capturing = true;
                draft[p].adc = null;
                calControls();
                render();
                const totals = [0, 0, 0];
                let steps = 0;
                const interval = setInterval(() => {
                    steps++;
                    totals.forEach((v, i) => {
                        totals[i] += nominal[p][i] + Math.round(600 * Math.sin(steps * 2 + i));
                    });
                    panel.querySelector('[data-quality]').textContent = steps + ' / 5 筆';
                    if (steps === 5) {
                        clearInterval(interval);
                        draft[p].adc = totals.map((v) => v / 5);
                        capturing = false;
                        check.checked = false;
                        calControls();
                        render();
                    }
                }, 240);
            };
        }
        calControls();
        render();
    }
    function calControls() {
        const valid = ['1', '5'].every((p) => draft[p].adc);
        for (const panel of buttons('[data-cal]')) {
            const p = panel.dataset.cal,
                a = draft[p],
                locked = capturing || (p === '5' && !draft['1'].adc);
            for (const field of panel.querySelectorAll('input')) field.disabled = locked;
            const ok = Array.from(panel.querySelectorAll('[type=number]')).every(
                (f) => f.value !== '' && f.validity.valid
            );
            const b = panel.querySelector('button');
            b.disabled = locked || !ok || !panel.querySelector('[type=checkbox]').checked;
            b.textContent = a.adc ? '重新收取五筆' : '收取五筆並校正';
            panel.querySelector('[data-quality]').textContent = a.adc ? '5 / 5 筆 · 穩定' : '待校正';
            panel.querySelector('[data-mean]').textContent = a.adc
                ? '平均 ADC（M / N / H） ' + a.adc.join(' / ')
                : ok
                  ? '等待五筆有效壓力'
                  : '請依 0.5 cm 級距設定高度';
        }
        el('savecal').disabled = !valid || capturing;
        el('cancelcal').disabled = capturing;
        el('calnote').textContent = capturing
            ? '正在收取五筆模擬壓力…'
            : valid
              ? '儲存後以新批次開始，既有檔案保留。'
              : '先校正姿勢一，再校正姿勢五。';
    }
    el('expand').onclick = openCalibration;
    el('cancelcal').onclick = () => {
        draft = null;
        resetPreview();
        render();
    };
    el('savecal').onclick = () => {
        if (!draft?.['1'].adc || !draft['5'].adc || capturing) return;
        session.batch = session.summaries.length + 1;
        session.anchors = draft;
        session.summaries.push({ batch: session.batch, anchors: draft });
        draft = null;
        session.height = '5';
        session.pair = '11';
        resetPreview();
        render();
    };
    function tone() {
        if (!sound || !audio) return;
        try {
            const osc = audio.createOscillator(),
                gain = audio.createGain();
            gain.gain.value = 0.045;
            osc.frequency.value = 730;
            osc.connect(gain);
            gain.connect(audio.destination);
            osc.start();
            osc.stop(audio.currentTime + 0.18);
        } catch {
            sound = false;
            el('sound').textContent = '提示音不可用';
        }
    }
    el('sound').onclick = () => {
        try {
            audio ??= new AudioContext();
            audio.resume().catch(() => {});
            sound = !sound;
            el('sound').setAttribute('aria-pressed', String(sound));
            tone();
        } catch {
            el('sound').textContent = '提示音不可用';
        }
    };
    const deviceTheme = matchMedia('(prefers-color-scheme: dark)');
    let preferredMode = null;
    function applyMode() {
        const mode = preferredMode || (deviceTheme.matches ? 'dark' : 'light');
        root.dataset.mode = mode;
        root.style.colorScheme = mode;
        for (const btn of buttons('button[data-mode]'))
            btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
    }
    // Only the appearance and playback speed survive a reload. Trial data stays in memory.
    const preferenceKey = 'ipillow.preview05.preferences';
    function remember() {
        try {
            localStorage.setItem(
                preferenceKey,
                JSON.stringify({ mode: preferredMode, speed: el('speed').value })
            );
        } catch {
            /* Browsers may disable storage on file URLs. */
        }
    }
    function restore() {
        try {
            const { mode, speed } = JSON.parse(localStorage.getItem(preferenceKey)) || {};
            if (['light', 'dark'].includes(mode)) preferredMode = mode;
            if (['1', '10'].includes(speed)) el('speed').value = speed;
        } catch {
            /* Use the system appearance. */
        }
        applyMode();
    }
    for (const btn of buttons('button[data-mode]'))
        btn.onclick = () => {
            preferredMode = btn.dataset.mode;
            applyMode();
            remember();
        };
    deviceTheme.addEventListener('change', applyMode);
    restore();
    el('speed').onchange = () => {
        if (phase === 'ready') {
            resetPreview();
            render();
        }
        remember();
    };
    // Sensor readings and model predictions are synthetic. Do not import this file from the BLE page.
    function targetAt(stage) {
        if (stage === 'turn') return '';
        return session.pair[stage === 'post' ? 1 : 0];
    }
    function readings(stage, ms) {
        const t = ms / 1000;
        return nominal[stage === 'turn' ? '1' : targetAt(stage)].map((base, i) => {
            const swing = stage === 'turn' ? 103000 + 145000 * Math.sin(t * 2.55 + i * 0.92) : 0;
            return Math.round(base + swing + 1570 * Math.sin(t * 1.56 + i) + 530 * Math.sin(t * 3.7 + i));
        });
    }
    function predictions(stage, ms, stageMs, number) {
        const groupTwo = targetAt(stage) === '5';
        const estimate = (history) => {
            if (history && number <= 6) return ['WARMUP', ''];
            const lag =
                stage === 'post' && session.pair[0] !== session.pair[1] && stageMs < (history ? 3600 : 1200);
            const predictsTwo = lag ? !groupTwo : groupTwo;
            const p = (predictsTwo ? 0.92 : 0.08) + 0.037 * Math.sin(ms / 1420 + (history ? 2 : 0));
            return [p >= 0.5 ? 'G2' : 'G1', p.toFixed(5)];
        };
        return [...estimate(false), ...estimate(true)];
    }
    function append(ms, event, actual, pressure = [], classification = []) {
        const row = Array(headers.length).fill('');
        row[0] = (ms / 1000).toFixed(3);
        row[1] = eventNames[event];
        row[2] = actual || '';
        if (pressure.length) row.splice(3, 6, ...pressure, ...convert(pressure));
        if (classification.length) row.splice(9, 2, groupText(classification[0]), groupText(classification[2]));
        run.rows.push(row);
    }
    // Each stable phase has independent waiting and carry-forward state.
    function newStage() {
        run.nextC = run.stage === 'turn' ? Infinity : run.stageZero + 1000;
        run.pred = null;
        run.progress = { count: 0, waiting: 0, carry: [], last: [null, null], sources: [], seconds: 0 };
    }
    function recordSecond(t) {
        const s = run.progress,
            n = ++s.seconds;
        const simulated = predictions(run.stage, t, n * 1000, 7 + n);
        const missing =
            run.example === 'history' || run.example === '2'
                ? n <= 2 || n === 10
                : run.example === '1' && n === 1;
        const inputs = [simulated.slice(0, 2), simulated.slice(2)];
        if (missing) {
            if (run.example !== 'history') inputs[0] = null;
            inputs[1] = null;
        }
        s.sources = inputs.map((value, i) => {
            if (value && ['G1', 'G2'].includes(value[0])) {
                s.last[i] = value;
                return '新結果';
            }
            return s.last[i] ? '沿用' : '等待';
        });
        const waiting = s.sources.includes('等待');
        const held = s.sources.map((v, i) => (v === '沿用' ? i : -1)).filter((i) => i >= 0);
        let kind = waiting ? '等待分類' : '收到分類';
        if (held.length) {
            kind = held.length === 2 ? '兩模型沿用' : held[0] === 0 ? '無歷史模型沿用' : '有歷史模型沿用';
            s.carry.push(n);
        }
        if (waiting) s.waiting++;
        else s.count++;
        run.pred = s.last.flatMap((value) => value || ['', '']);
        append(t, kind, targetAt(run.stage), [], run.pred);
        run.nextC += 1000;
    }
    function sampleUntil(ms) {
        while (run.nextP < ms || run.nextC <= ms) {
            if (run.nextC <= run.nextP) recordSecond(run.nextC);
            else {
                run.values = readings(run.stage, run.nextP);
                append(run.nextP, '壓力', targetAt(run.stage), run.values);
                run.nextP += 500;
            }
        }
    }
    function stageCredit(ms) {
        return run.stage === 'turn' ? Math.floor((ms - run.stageZero) / 1000) : run.progress.count;
    }
    // Only the operator advances phases. The threshold triggers a reminder.
    function start() {
        const h = session.height,
            pair = session.pair,
            now = performance.now(),
            speed = Number(el('speed').value);
        run = {
            h,
            pair,
            batch: session.batch,
            attempt: byCondition(h, pair).length + 1,
            zero: now,
            speed,
            rows: [],
            stage: 'pre',
            stageZero: 0,
            nextP: 0,
            marks: [0],
            values: latest.values,
            credits: [],
            example: el('case').value
        };
        newStage();
        phase = 'pre';
        cueSent = false;
        append(0, '開始記錄', pair[0]);
        sampleUntil(1);
        render();
    }
    function advance() {
        const ms = elapsed();
        sampleUntil(ms);
        run.marks.push(ms);
        run.credits.push(stageCredit(ms));
        phase = phase === 'pre' ? 'turn' : 'post';
        run.stage = phase;
        run.stageZero = ms;
        newStage();
        cueSent = false;
        append(ms, phase === 'turn' ? '開始翻身' : '重新躺穩', targetAt(phase));
        render();
    }
    const settings = { fail: false };
    function finish(aborted) {
        const ms = elapsed();
        sampleUntil(ms);
        run.marks.push(ms);
        run.duration = ms;
        run.credits.push(stageCredit(ms));
        append(ms, aborted ? '中止本輪' : '結束本輪', targetAt(phase));
        run.durations = run.marks.slice(1).map((v, i) => v - run.marks[i]);
        run.status = aborted ? 'ABORT' : run.credits.some((v) => v < 30) ? 'SHORT' : 'DONE';
        run.name = fileFor(run.h, run.pair, run.attempt);
        if (settings.fail) {
            phase = 'failed';
            render();
            return;
        }
        save();
    }
    function save() {
        const newline = String.fromCharCode(13, 10);
        run.csv = [headers, ...run.rows].map((row) => row.join(',')).join(newline) + newline;
        if (!session.runs.includes(run)) session.runs.push(run);
        last = run;
        phase = 'saved';
        finishedPreview = true;
        el('preview').hidden = true;
        render();
    }
    el('main').onclick = () => {
        if (draft || changing || !session.anchors) return;
        if (phase === 'ready') start();
        else if (phase === 'pre' || phase === 'turn') advance();
        else if (phase === 'post') finish(false);
        else if (phase === 'failed') save();
        else if (phase === 'saved') {
            if (last.status === 'ABORT') {
                choose(last.h, last.pair);
                return;
            }
            const h = count(session.height) < 4 ? session.height : session.height === '1' ? '5' : '1';
            choose(h, titles.find((p) => !complete(h, p)) || '11');
        }
    };
    el('side').onclick = () => {
        if (active()) finish(true);
        else if (phase === 'saved') choose(last.h, last.pair);
    };
    const lookup = { DONE: '已暫存', ABORT: '已中止', SHORT: '已暫存 · 有段落未達目標' };
    function downloadCsv(record) {
        const url = URL.createObjectURL(new Blob([record.csv], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = record.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    function archive() {
        const completed = count('1') + count('5');
        el('progress-label').textContent = completed + ' / 8';
        el('progress').value = completed;
        for (const h of ['1', '5']) el('count' + h).textContent = count(h) + ' / 4';
        el('count').textContent = completed + ' / 8 個條件完成　·　' + session.runs.length + ' 份 CSV';
        el('files').replaceChildren();
        el('table').hidden = !session.runs.length;
        for (const r of session.runs.slice().reverse()) {
            const line = el('files').insertRow();
            const file = line.insertCell();
            file.textContent = r.name;
            if (r.batch !== session.batch) {
                const location = document.createElement('small');
                location.textContent = folder(r.batch);
                file.append(location);
            }
            for (let i = 0; i < 3; i++) {
                const cell = line.insertCell();
                cell.dataset.label = ['前段', '翻身', '後段'][i];
                cell.textContent = r.durations[i] == null ? '—' : sec(r.durations[i]);
                if (i !== 1 && r.credits[i] != null) {
                    const counted = document.createElement('small');
                    counted.textContent = '計入 ' + r.credits[i] + ' 秒';
                    cell.append(counted);
                }
            }
            const state = line.insertCell();
            state.className = r.status === 'DONE' ? 'good' : 'short';
            state.textContent = lookup[r.status];
            const controls = document.createElement('div');
            controls.className = 'actions';
            line.insertCell().append(controls);
            const view = document.createElement('button');
            view.type = 'button';
            view.textContent = '查看 CSV';
            view.className = 'link';
            view.onclick = () => {
                const a = session.summaries.find((s) => s.batch === r.batch).anchors[r.h];
                el('preview').hidden = false;
                el('csvname').textContent = r.name + '　' + r.rows.length + ' 列';
                el('csvmeta').textContent =
                    folder(r.batch) +
                    '　頭 ' +
                    a.head.toFixed(1) +
                    ' / 頸 ' +
                    a.neck.toFixed(1) +
                    ' cm　平均 ADC（監測 / 頸 / 頭） ' +
                    a.adc.join(' / ');
                el('text').value = r.csv;
                el('text').scrollTop = 0;
                el('preview').scrollIntoView({ block: 'nearest' });
            };
            const again = document.createElement('button');
            again.type = 'button';
            again.textContent = '重做本輪';
            again.disabled = busy() || r.batch !== session.batch;
            again.onclick = () => {
                choose(r.h, r.pair);
                (changing ? el('apply') : el('main')).focus();
            };
            const download = document.createElement('button');
            download.textContent = '下載';
            download.className = 'link';
            download.setAttribute('aria-label', '下載 ' + r.name);
            download.onclick = () => downloadCsv(r);
            controls.append(view, download, again);
        }
    }
    el('select').onclick = () => {
        el('text').focus();
        el('text').select();
    };
    el('close').onclick = () => {
        el('preview').hidden = true;
    };
    // View updates. The displayed probability is not an additional CSV field.
    function displayModel(id, prob, model) {
        const [result, p] = model || [];
        const reused = active() && run.progress.sources[id === 'static' ? 0 : 1] === '沿用';
        el(id).textContent =
            phase === 'turn'
                ? '暫停分類'
                : !result
                  ? '等待新結果'
                  : result === 'WARMUP'
                    ? '暖機中'
                    : result === 'G1'
                      ? '姿勢 1、2'
                      : '姿勢 3、4、5';
        const meter = el(prob + '-confidence');
        meter.hidden = phase === 'turn' || !['G1', 'G2'].includes(result) || p === '' || !Number.isFinite(Number(p));
        if (!meter.hidden) {
            meter.value = result === 'G2' ? Number(p) : 1 - Number(p);
            meter.dataset.held = String(reused);
        }
        el(prob).textContent = reused
            ? '沿用上秒'
            : phase !== 'turn' && p !== undefined && p !== ''
              ? ((result === 'G2' ? Number(p) : 1 - Number(p)) * 100).toFixed(1) + '%'
              : '';
    }
    function renderTimeInfo() {
        if (phase === 'ready') {
            el('credit').textContent = '分類目標 30 秒';
            el('target').textContent = '計滿提醒，手動換段';
            el('gap').textContent = '雙模型都有結果後開始累計';
        } else if (!active()) {
            el('credit').textContent = '各段計入秒數';
            el('target').textContent = run.credits
                .map((s, i) => ['前段 ', '翻身 ', '後段 '][i] + s + ' 秒')
                .join('　');
            el('gap').textContent = '躺穩時依分類累計，翻身時依實際時間累計。';
        } else if (phase === 'turn') {
            el('credit').textContent = '翻身期間只記壓力';
            el('target').textContent = '第 30 秒提醒';
            el('gap').textContent = '重新躺穩後，從頭累計分類秒數。';
        } else {
            const s = run.progress;
            el('credit').textContent = '分類已計入 ' + s.count + ' 秒 / 目標 30 秒';
            el('target').textContent = s.count ? '第 ' + (30 + s.waiting) + ' 秒提醒' : '等待兩模型都有結果';
            const carry = s.carry.length
                ? '第 ' + s.carry.slice(-3).join('、') + ' 秒沿用上秒結果'
                : '尚未沿用';
            el('gap').textContent = '開頭等待 ' + s.waiting + ' 秒　·　' + carry;
        }
    }
    function tick() {
        if (!session.anchors || draft || changing) return;
        let current = 0,
            total = 0;
        if (active()) {
            total = elapsed();
            sampleUntil(total);
            current = total - run.stageZero;
            latest = run;
            if (!cueSent && stageCredit(total) >= 30) {
                cueSent = true;
                tone();
            }
        } else if (phase === 'ready') {
            const ms = Math.floor(((performance.now() - previewStart) * Number(el('speed').value)) / 500) * 500;
            latest = {
                values: readings('pre', ms),
                pred: predictions('pre', Math.floor(ms / 1000) * 1000, 0, Math.floor(ms / 1000) + 1)
            };
        } else {
            total = run.duration;
            current = total - run.stageZero;
            latest = run;
        }
        const clock = el('clock'),
            credit = active() ? stageCredit(total) : 0;
        renderTimeInfo();
        el('dial').value = Math.min(30, active() ? credit : (run?.credits.at(-1) ?? 0));
        el('clocklabel').textContent = active() || phase === 'ready'
            ? (phase === 'turn' ? '翻身計入時間' : '分類計入時間') : '末段計入時間';
        clock.textContent = time((active() ? credit : (run?.credits.at(-1) ?? 0)) * 1000);
        if (active()) el('credit').textContent = '已經過 ' + time(current) + ' · 目標 30 秒';
        clock.className = 'clock' + (credit >= 30 ? ' good' : credit >= 25 ? ' short' : '');
        el('total').textContent = '本輪共 ' + time(total);
        if (active()) {
            const cue =
                phase === 'pre'
                    ? '請通知受測者開始翻身'
                    : phase === 'turn'
                      ? '請回到' + label(session.pair[1]) + '並躺穩'
                      : '可結束本輪並儲存';
            const intro = phase === 'turn' ? '自然來回翻身' : '維持' + label(targetAt(phase)) + '，自然呼吸';
            const prompt = credit >= 30 ? cue : intro;
            if (el('prompt').textContent !== prompt) el('prompt').textContent = prompt;
            el('note').textContent =
                credit >= 30
                    ? '已達目標，等待手動操作'
                    : credit >= 25
                      ? '距提醒還有 ' + (30 - credit) + ' 秒'
                      : '依實際動作手動標記';
        }
        if (finishedPreview || phase === 'failed') {
            ['static', 'history', 'm', 'n', 'h'].forEach((id) => (el(id).textContent = '—'));
            el('sp').textContent = el('hp').textContent = '';
            el('sp-confidence').hidden = el('hp-confidence').hidden = true;
            return;
        }
        displayModel('static', 'sp', latest.pred?.slice(0, 2));
        displayModel('history', 'hp', latest.pred?.slice(2, 4));
        convert(latest.values).forEach(
            (v, i) => (el(['m', 'n', 'h'][i]).textContent = Number(v).toFixed(2) + ' kPa')
        );
    }
    function render() {
        const calibrated = !!session.anchors,
            h = session.height,
            p = session.pair;
        root.dataset.phase = phase;
        el('fail').disabled = phase === 'failed';
        el('nextname').parentElement.hidden = !calibrated || !!draft || phase === 'saved';
        el('user').disabled = busy();
        el('speed').disabled = busy();
        el('case').disabled = busy();
        el('cal').hidden = !draft;
        el('expand').hidden = !!draft;
        el('expand').disabled = busy();
        el('expand').setAttribute('aria-expanded', String(!!draft));
        el('expand').textContent = calibrated ? '查看校正' : '開始校正';
        el('calstate').textContent = draft ? '校正中' : calibrated ? '已校正' : '尚未校正';
        el('calstate').className = 'status' + (draft || !calibrated ? ' warm' : '');
        el('saveplace').textContent = folder(session.batch || 1);
        el('work').hidden = el('config').hidden = !calibrated || !!draft;
        el('unset').hidden = calibrated || !!draft;
        archive();
        if (!calibrated || draft) return;
        el('hcount').textContent = '本高度 ' + count(h) + ' / 4';
        const a = session.anchors[h];
        el('hdetail').textContent = changing?.wait ? '設定中' : '已到位';
        el('headcm').textContent = a.head.toFixed(1) + ' cm';
        el('neckcm').textContent = a.neck.toFixed(1) + ' cm';
        for (const b of buttons('[data-h]')) {
            b.disabled = busy();
            b.setAttribute('aria-pressed', String(b.dataset.h === h));
        }
        el('switch').hidden = !changing;
        if (changing) {
            el('hnote').textContent = changing.wait
                ? '模擬抽乾與核對高度中…'
                : '確認受測者離枕後，切換至' + label(changing.h) + '高度。';
            el('apply').disabled = el('dismiss').disabled = !!changing.wait;
        }
        for (const b of buttons('[data-pair]')) {
            const q = b.dataset.pair,
                done = complete(h, q),
                tag = b.querySelector('em');
            b.setAttribute('aria-pressed', String(q === p));
            b.disabled = busy();
            tag.textContent =
                active() && q === p ? '記錄中' : done ? '已完成' : byCondition(h, q).length ? '待補測' : '待測';
            tag.className = done ? 'good' : byCondition(h, q).length ? 'short' : '';
        }
        const attempt = run?.attempt ?? byCondition(h, p).length + 1;
        el('condition').textContent = textPair(p);
        el('attempt').textContent = '第 ' + attempt + ' 次';
        el('nextname').textContent = fileFor(h, p, attempt);
        el('state').textContent = {
            ready: '準備中',
            pre: '前段穩定',
            turn: '不穩定',
            post: '後段穩定',
            saved: lookup[last?.status],
            failed: '暫存失敗'
        }[phase];
        el('state').className =
            'status' +
            (phase === 'turn' || phase === 'failed' || (last && last.status !== 'DONE') ? ' warm' : '');
        const index = ['pre', 'turn', 'post'].indexOf(phase);
        [...el('stages').children].forEach((step, i) => {
            const past = i < index || (last && i < last.durations.length);
            step.className = i === index ? (i === 1 ? 'live moving' : 'live') : past ? 'past' : '';
            if (i === index) step.setAttribute('aria-current', 'step');
            else step.removeAttribute('aria-current');
        });
        el('on').textContent =
            '開始翻身　' +
            (run?.marks[1] != null && (run.stage === 'turn' || run.stage === 'post') ? sec(run.marks[1]) : '—');
        el('off').textContent = '重新躺穩　' + (run?.stage === 'post' ? sec(run.marks[2]) : '—');
        el('truth').textContent =
            phase === 'turn'
                ? '只記壓力 · 睡姿留空'
                : phase === 'ready'
                  ? '指定起姿　' + label(p[0])
                  : active()
                    ? '人工標記　' + label(targetAt(phase))
                    : '本輪記錄已結束';
        const main = el('main'),
            side = el('side'),
            caption = el('mainlabel');
        main.hidden = false;
        main.disabled = !!changing;
        side.hidden = true;
        side.disabled = false;
        side.className = '';
        if (phase === 'ready') {
            el('prompt').textContent = '請以' + label(p[0]) + '躺穩';
            el('note').textContent = '確認睡姿後，按下開始記錄';
            caption.textContent = '已躺穩，開始記錄';
        } else if (active()) {
            caption.textContent =
                phase === 'pre'
                    ? '標記開始翻身'
                    : phase === 'turn'
                      ? '已躺穩於' + label(p[1])
                      : '結束本輪並儲存';
            side.hidden = false;
            side.textContent = '中止本輪';
            side.className = 'danger';
        } else if (phase === 'failed') {
            el('prompt').textContent = '資料已保留，請重試';
            el('note').textContent = '重試會寫入同一輪';
            caption.textContent = '重試儲存';
        } else {
            el('prompt').textContent = last.status === 'ABORT' ? '已保留資料，請補測' : '本輪已獨立暫存';
            el('note').textContent = last.durations.map((v) => sec(v)).join(' / ');
            if (last.status !== 'ABORT') {
                main.hidden = count('1') + count('5') === 8;
                caption.textContent = count(h) < 4 ? '下一個待測條件' : '切換至另一高度';
                side.hidden = false;
                side.textContent = '重做本輪';
                side.disabled = !!changing;
            } else caption.textContent = '重做本輪';
        }
        tick();
    }
    el('fail').onchange = () => {
        settings.fail = el('fail').checked;
    };
    render();
    setInterval(tick, 125);
})();
