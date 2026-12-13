// Live EXP05. All writes and queries use the hub's existing queued BLE adapters.
function createTurningExperiment(host, options) {
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.append(document.getElementById('turningExperimentTemplate').content.cloneNode(true));
    const root = shadow.querySelector('.turning-screen');
    const view = document.getElementById('comfortExperimentTemplate').content.firstElementChild.cloneNode(true);
    const field = name => root.querySelector('#comfort' + name);
    const put = (id, value) => {
        const node = el(id);
        if (node.textContent !== value) node.textContent = value;
    };
    const el = (id) => root.querySelector('#ip-' + id);
    const buttons = (selector) => Array.from(root.querySelectorAll(selector));
    const label = (p) => (p === '1' ? '姿勢一' : '姿勢五');
    const pad = (x) => String(x).padStart(2, '0');
    const time = (ms) => pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60);
    const sec = (ms) => (ms / 1000).toFixed(2) + ' 秒';
    const titles = ['11', '55', '15', '51'];
    const textPair = (p) => label(p[0]) + ' → ' + label(p[1]);
    const now = () => performance.now();
    const height = options.heightControl;
    const connected = () => options.getSystemState().connected;
    const fresh = () => latest && connected() && now() - latest.ms < 3000;
    const device = createRapidDevice(options, invalidateHeight);
    let calibration, batch = null, latest = null, prepared = '', dryId = '';
    let chosen = '1', pair = '11', message = '', busy = false, saving = false;
    let live = false, current = null, last = null, unsaved = null, preview = null;
    let session = null, lastSession = null, sequence = null, liveSince = 0;
    let notified = 0, sound = false, audio;
    const archive = [];
    const pressureHistory = [];
    let pressureChart = null, pressureUnit = 'kpa', plotKey = '';
    const locked = () => Boolean(busy || live || current || saving || unsaved);
    const isBusy = () => locked() || calibration.isBusy();
    const info = () => calibration.getCalibration();
    const validBatch = () => batch && batch.subject === info().subject && batch.folder === info().folder && info().valid;
    const activeRuns = () => batch?.runs || [];
    const matches = (h, p) => activeRuns().filter(r => r.height === h && r.pair === p);
    const completed = (h, p) => matches(h, p).some(r => r.saved && !r.aborted);
    const count = h => titles.filter(p => completed(h, p)).length;
    const attempt = () => (matches(chosen, pair).at(-1)?.attempt || 0) + 1;

    function invalidateHeight() {
        prepared = dryId = '';
    }
    function invalidateBatch() {
        invalidateHeight();
        batch = null;
        if (!unsaved) last = null;
        el('cal').hidden = false;
    }
    function fixedReady() {
        if (prepared !== chosen || !validBatch() || !connected() || options.getSystemState().autoHeightPossible) return false;
        const state = height.getState(), anchor = info().record.anchors[chosen];
        return state.ready && state.head === anchor.head && state.neck === anchor.neck;
    }
    // The controls and dialog are the real calibration template, scoped to this instance.
    el('cal').append(view);
    const sections = view.querySelectorAll(':scope > section');
    sections[2].hidden = true;
    sections[0].querySelector('label').hidden = true;
    el('subject').append(field('Subject'));
    sections[1].append(field('Status'));
    calibration = createComfortExperiment(root, {
        ...options, calibrationOnly: true, experimentId: '05', folderId: 'ipillow-experiment-05',
        calibrationDescription: '按下「校正完成」後由 ESP32 取得五筆有效新讀值，以模型使用的平均值作為基準。',
        isLocked: locked,
        beforeCalibrationPrepare: async cal => {
            invalidateHeight();
            await device.syncFirmwareProfile(cal);
        },
        beforeCalibrationSave: device.captureFirmwareAnchor,
        onCalibrationChanged: invalidateBatch,
        saveCalibrationImage: async (folder, name, report) => {
            const c = info();
            if (!connected() || !c.valid) throw new Error('請確認連線與受試者資料。');
            device.checkProfile(c);
            await device.verifyAnchors();
            const result = await createTurningBatch(folder, c.subject, name, report);
            if (!connected() || !info().valid) throw new Error('請重新確認裝置與受試者資料。');
            device.checkProfile(info());
            invalidateHeight();
            batch = { ...result, folder, subject: c.subject };
            last = null;
            message = '';
            el('cal').hidden = true;
            return true;
        },
        onChange: () => { if (!calibration || !host.isConnected) return;
            device.tick();
            if (prepared && !locked()) height.tick();
            if ((current || live) && !fixedReady()) {
                invalidateHeight();
                finish(true, '高度、連線或受試者資料變更，本輪已中止。');
                return;
            }
            current?.advance(now());
            render(); }
    });
    field('Subject').addEventListener('change', () => {
        clearPressurePlot();
        invalidateBatch();
        message = '';
        preview = null;
        render();
    });
    el('reset').onclick = () => {
        if (isBusy() || !confirm('重新校正這位受試者？已儲存的各輪檔案會保留。')) return;
        device.reset();
        calibration.resetCalibration();
        message = '';
    };
    el('expand').onclick = () => {
        el('cal').hidden = !el('cal').hidden;
        render();
    };

    async function operate(work) {
        if (busy) return;
        busy = true;
        message = '';
        calibration.refresh();
        try {
            await work();
        } catch (error) {
            invalidateHeight();
            message = error.message;
            if (current || live) finish(true, message);
        } finally {
            busy = false;
            calibration.refresh();
        }
    }
    function checkSetup() {
        if (!validBatch() || !connected()) throw new Error('連線或校正資料已變更，請重新確認。');
        device.checkProfile(info());
    }
    el('apply').onclick = () => {
        if (isBusy() || !validBatch() || !connected()) return;
        operate(async () => {
            checkSetup();
            if (!dryId) {
                await device.verifyAnchors();
                checkSetup();
                prepared = '';
                const id = 'D05' + Date.now().toString(36).toUpperCase();
                message = '抽乾與復位中，請保持離枕。';
                await device.drain(id);
                checkSetup();
                dryId = id;
                message = '復位完成。請保持離枕，再套用指定高度。';
                return;
            }
            message = '確認兩組校正基準並設定枕高，請保持離枕。';
            await device.verifyAnchors();
            checkSetup();
            const id = dryId;
            dryId = '';
            await device.fill('F05' + Date.now().toString(36).toUpperCase(), id, info().record.anchors[chosen], label(chosen));
            prepared = chosen;
            if (!fixedReady()) throw new Error('無法確認裝置高度，請重新準備。');
            message = '';
        });
    };
    el('dismiss').onclick = device.stopHeight;

    function choose(h, p) {
        if (isBusy()) return;
        if (chosen !== h) invalidateHeight();
        chosen = h;
        pair = p;
        last = null;
        message = '';
        render();
    }
    for (const b of buttons('[data-h]')) b.onclick = () => choose(b.dataset.h, pair);
    for (const p of titles) {
        const b = document.createElement('button');
        b.className = 'pair';
        b.dataset.pair = p;
        b.append(textPair(p), document.createElement('em'));
        b.onclick = () => choose(chosen, p);
        el('pairs').append(b);
    }

    function command(verb) {
        return device.request('CLASSIFY,' + verb, (a, receipt) => {
            if (a.join(',') !== 'CLASSIFY,OK,' + verb) return false;
            // START and the first DATA can arrive together in the same BLE notification.
            if (verb === 'START') {
                liveSince = receipt.receivedMonotonicMs;
                session = sequence = preview = null;
                live = true;
            }
            return true;
        });
    }
    async function startModels() {
        if (!fixedReady()) throw new Error('請重新確認固定高度。');
        try { await command('START'); }
        catch (error) {
            if (connected()) options.sendRapidCommand('CLASSIFY,STOP');
            throw error;
        }
        if (!fixedReady()) throw new Error('啟動期間高度或受試者已變更。');
        options.sendRapidQuery('CLASSIFY,GET');
    }
    function stopModels() {
        live = false;
        preview = null;
        return command('STOP');
    }
    async function persist(record) {
        saving = true;
        unsaved = record;
        try {
            await saveTurningCsv(record);
            unsaved = null;
            record.error = '';
        } catch (error) {
            record.error = 'CSV 尚未寫入，請保留本頁。' + error.message;
        } finally {
            saving = false;
            render();
        }
    }
    function finish(aborted, reason = '') {
        const run = current, endedAt = now();
        current = null;
        message = reason;
        const shouldStop = live || Boolean(device.pending?.family === 'CLASSIFY');
        live = false;
        preview = null;
        device.fail('已中止分類操作');
        if (run) {
            const result = run.mark(endedAt, aborted);
            const number = attempt();
            last = { ...result, subject: batch.subject, path: batch.path, directory: batch.directory,
                height: chosen, pair, attempt: number, name: turningFileName(chosen, pair, number), reason };
            archive.push(last);
            batch.runs.push(last);
            persist(last);
        }
        if (shouldStop && connected()) {
            if (busy) options.sendRapidCommand('CLASSIFY,STOP');
            else {
                busy = true;
                stopModels().catch(error => {
                    invalidateHeight();
                    message = '未確認停止分類，請檢查裝置。' + error.message;
                }).finally(() => { busy = false; calibration.refresh(); });
            }
        }
        calibration.refresh();
    }
    el('main').onclick = () => {
        if (busy || saving) return;
        if (unsaved) return persist(unsaved);
        if (last) return choose(chosen, pair);
        if (!fixedReady()) return;
        if (!current && !live) {
            if (!fresh()) return;
            return operate(async () => {
                await stopModels();
                await device.verifyAnchors();
                await startModels();
            });
        }
        notified = 0;
        if (!current) {
            if (!fresh()) return;
            current = createTurningRecorder(pair, now());
            preview = null;
        } else if (current.stage === 2) {
            finish(false);
        } else {
            current.mark(now());
            operate(current.stage === 1 ? stopModels : startModels);
        }
        calibration.refresh();
    };
    el('side').onclick = () => {
        if (busy || saving) return;
        if (unsaved) downloadCsv(unsaved);
        else if (current || live) finish(true, current ? '操作者中止' : '');
    };
    function receiveLine(line, receipt) {
        const a = line.split(',').map(v => v.trim());
        const expected = device.pending?.family;
        if (line === 'CLASSIFY,ERR,NOT_READY') return;
        device.receive(line, a, receipt);
        if ((a[0] === 'USER' && a[1] === 'OK' && expected !== 'USER') ||
            line === 'ANCHOR,OK,CLEAR' || (line.startsWith('ANCHOR,OK,START,') && expected !== 'ANCHOR')) {
            if (current || live) finish(true, '受試者或裝置校正已變更');
            device.reset();
            invalidateBatch();
            message = '裝置校正已變更，請重新校正兩姿勢。';
        }
        if (a[0] !== 'CLASSIFY') return;
        if (live && (line === 'CLASSIFY,OK,STOP' || (a[1] === 'ERR' && a[2] !== 'NOT_READY'))) {
            finish(true, '分類工作中斷，請確認裝置狀態。');
            return;
        }
        if (a[1] !== 'DATA' || !Number.isFinite(receipt.receivedMonotonicMs)) return;
        const result = parseDualPoseResult(line);
        if (!result) return;
        const newer = (n, old) => ((n - old) >>> 0) > 0 && ((n - old) >>> 0) < 0x80000000;
        if (!live) {
            if (lastSession === null || newer(result.session, lastSession)) lastSession = result.session;
            return;
        }
        const ms = receipt.receivedMonotonicMs;
        if (ms < liveSince) return;
        if (session === null && lastSession !== null && !newer(result.session, lastSession)) return;
        if (session !== null && session !== result.session) {
            if (newer(result.session, session)) finish(true, '裝置分類工作已變更。');
            return;
        }
        if (sequence !== null && !newer(result.sequence, sequence)) return;
        session = lastSession = result.session;
        sequence = result.sequence;
        preview = { result, ms };
        current?.prediction(ms, result);
    }
    function receivePressure(sample) {
        const reading = turningPressure(sample), ms = sample.receivedMonotonicMs;
        if (!reading || !Number.isFinite(ms) || (latest && ms < latest.ms)) return;
        calibration.receivePressure(sample);
        latest = { ms, ...reading };
        current?.pressure(ms, reading);
        pressureHistory.push(latest);
        while (pressureHistory[0].ms < ms - 60000) pressureHistory.shift();
    }

    // This view shares BLE receipts with the recorder, but its history also covers setup and turns.
    function clearPressurePlot() {
        pressureHistory.length = 0;
        pressureChart?.destroy();
        pressureChart = null;
        plotKey = '';
    }
    function drawPressurePlot() {
        const panel = el('pressure'), dialog = field('Calibration');
        const expanded = document.fullscreenElement === host;
        panel.hidden = !expanded;
        if (!expanded) {
            pressureChart?.destroy();
            pressureChart = null;
            return;
        }
        // A modal makes the rest of the page inert. Move the same monitor into it.
        if (dialog.open && panel.parentNode !== dialog) dialog.append(panel);
        if (!dialog.open && panel.parentNode === dialog) root.querySelector('.records').before(panel);
        const ms = now(), sample = pressureHistory.at(-1);
        const liveSample = sample && fresh();
        const status = !connected() ? 'BLE 未連線' : !sample ? '等待壓力資料' : !liveSample ? '資料中斷' : '即時更新';
        ['m', 'n', 'h'].forEach((id, i) => {
            put(id + '-adc', liveSample ? sample.adc[i].toLocaleString('en-US') : '—');
            put(id + '-kpa', liveSample ? Number(sample.kpa[i]).toFixed(3) : '—');
        });
        const hasPoints = sample && ms - sample.ms <= 60000;
        el('pressure-chart').style.visibility = hasPoints ? 'visible' : 'hidden';
        el('plot-empty').hidden = !!hasPoints;
        put('plot-empty', connected() ? '等待有效壓力資料' : '請先連接 BLE 裝置');
        panel.dataset.signal = liveSample ? 'live' : hasPoints ? 'history' : 'idle';
        put('pressure-status', status + (hasPoints && !liveSample ? ' · 最近 60 秒歷史資料' : ' · 最近 60 秒'));
        const key = [pressureUnit, root.dataset.mode, sample?.ms, Math.floor(ms / 1000), dialog.open].join('/');
        if (pressureChart && key === plotKey) return;
        plotKey = key;
        const style = getComputedStyle(panel);
        const color = name => style.getPropertyValue('--' + name).trim();
        if (!pressureChart) {
            pressureChart = new Chart(el('pressure-chart'), {
                type: 'line',
                data: { datasets: ['監測', '頸部', '頭部'].map(label => ({
                    label, data: [], borderWidth: 2, pointRadius: 1.5, pointHoverRadius: 4,
                    spanGaps: 3, tension: 0
                })) },
                options: {
                    responsive: true, maintainAspectRatio: false, animation: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: { legend: { display: false }, colors: { enabled: false } },
                    scales: {
                        x: { type: 'linear', min: -60, max: 0, grid: { display: false },
                            ticks: { stepSize: 10, maxRotation: 0, callback: v => v === 0 ? '現在' : v + ' s' } },
                        y: { grace: '8%', ticks: { maxTicksLimit: 5 } }
                    }
                }
            });
        }
        const points = pressureHistory.filter(p => ms - p.ms <= 60000);
        pressureChart.data.datasets.forEach((series, i) => {
            series.borderColor = series.backgroundColor = color(['monitor', 'neck', 'head'][i]);
            series.pointBorderColor = series.pointBackgroundColor = series.borderColor;
            series.data = points.map(p => ({ x: (p.ms - ms) / 1000, y: Number(p[pressureUnit][i]) }));
        });
        const { x, y } = pressureChart.options.scales;
        x.ticks.color = y.ticks.color = color('secondary');
        x.border.color = y.grid.color = color('border');
        y.border.display = false;
        y.ticks.display = points.length > 0;
        pressureChart.update('none');
    }
    for (const button of buttons('[data-unit]')) button.onclick = () => {
        pressureUnit = button.dataset.unit;
        for (const b of buttons('[data-unit]')) b.setAttribute('aria-pressed', String(b === button));
        drawPressurePlot();
    };
    host.addEventListener('fullscreenchange', drawPressurePlot);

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
    function applyMode() {
        const mode = document.documentElement.dataset.mode || 'light';
        root.dataset.mode = mode;
        for (const btn of buttons('button[data-mode]'))
            btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
    }
    document.addEventListener('ipillow-appearance', applyMode);
    applyMode();
    for (const b of buttons('button[data-mode]')) b.onclick = () => {
        document.dispatchEvent(new CustomEvent('ipillow-theme', { detail: b.dataset.mode }));
    };
    el('full').hidden = !document.fullscreenEnabled;
    el('full').onclick = async () => {
        try {
            if (document.fullscreenElement === host) await document.exitFullscreen();
            else await host.requestFullscreen();
        } catch { message = '瀏覽器未允許全螢幕顯示。'; }
    };
    function downloadCsv(record) {
        const url = URL.createObjectURL(new Blob([record.csv], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = record.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    el('select').onclick = () => el('text').select();
    el('close').onclick = () => { el('preview').hidden = true; };
    function showCsv(r) {
        put('csvname', r.name);
        put('csvmeta', r.path + ' · ' + r.credits.join(' / ') + ' 秒計入');
        el('text').value = r.csv;
        el('preview').hidden = false;
    }
    function statusOf(r) {
        if (!r.saved) return saving ? '儲存中' : '待重試';
        return r.aborted ? '中止已存' : r.short ? '已存 · 未滿 30 秒' : '已儲存';
    }
    let tableKey = '';
    function renderRecords() {
        const subject = info().subject;
        const key = [subject, archive.length, last?.name, saving, isBusy(), batch?.path, Boolean(unsaved)].join('|');
        if (key === tableKey) return;
        tableKey = key;
        el('preview').hidden = true;
        const runs = archive.filter(r => r.subject === subject);
        put('count', runs.length + ' 輪');
        el('table').hidden = !runs.length;
        el('files').replaceChildren();
        for (const r of runs.reverse()) {
            const row = el('files').insertRow();
            const file = row.insertCell();
            file.textContent = r.name;
            const path = document.createElement('small');
            path.textContent = r.path + (r.reason ? ' · ' + r.reason : '');
            file.append(path);
            ['前段', '翻身', '後段'].forEach((name, i) => {
                const td = row.insertCell();
                td.dataset.label = name;
                td.textContent = r.durations[i] == null ? '—' : sec(r.durations[i]);
            });
            row.insertCell().textContent = statusOf(r);
            const actions = document.createElement('div');
            actions.className = 'actions';
            row.insertCell().append(actions);
            for (const [name, action] of [['檢視', () => showCsv(r)], ['下載', () => downloadCsv(r)], ['重做', () => choose(r.height, r.pair)]]) {
                const b = document.createElement('button');
                b.className = 'link';
                b.textContent = name;
                b.onclick = action;
                b.disabled = name === '重做' && (isBusy() || !activeRuns().includes(r));
                actions.append(b);
            }
        }
    }

    function telemetry() {
        ['m','n','h'].forEach((id, i) => {
            put(id, fresh() ? Number(latest.kpa[i]).toFixed(3) + ' kPa' : '—');
            el(id).title = fresh() ? latest.adc[i] + ' ADC' : '';
        });
        const moving = current?.stage === 1;
        ['staticModel','historyModel'].forEach((kind, i) => {
            const p = current?.progress;
            const recent = live && preview && now() - preview.ms < 3000 ? preview.result[kind] : null;
            const model = p ? p.current[i] || p.last[i] : recent;
            const held = p && !p.current[i] && p.carried[i];
            renderModelConfidence(el(i ? 'hp-confidence' : 'sp-confidence'), moving ? null : model, held);
            put(i ? 'history' : 'static', !moving && model?.group ? '群組 ' + model.group.slice(-1) : '—');
            put(i ? 'hp' : 'sp', moving ? '翻身中，已暫停' : model?.group
                ? (held ? '沿用 · ' : '') + '群組 1 ' + (100 * model.p1).toFixed(1) + '%　群組 2 ' + (100 * model.p2).toFixed(1) + '%'
                : !live ? '尚未啟動' : recent?.status === 'WARMUP' ? '模型暖機中' : '等待有效結果');
        });
    }
    function renderTrial(ready) {
        const s = current?.stage, p = current?.progress, ms = now();
        const marks = current?.marks || last?.marks;
        const moving = s === 1, target = s === 1 || s === 2 ? pair[1] : pair[0];
        const seconds = p?.count || 0;
        const phase = current ? ['pre','turn','post'][s] : last ? 'saved' : 'ready';
        root.dataset.phase = phase;
        put('condition', textPair(pair));
        put('attempt', '第 ' + (last?.attempt || attempt()) + ' 次');
        put('state', current ? ['前段躺穩','自然翻身','後段躺穩'][s] : last ? statusOf(last) : live ? '即時分類中' : '準備中');
        el('state').className = 'status' + (moving || unsaved || last?.aborted ? ' warm' : '');
        [...el('stages').children].forEach((step, i) => {
            step.className = i === s ? (moving ? 'live moving' : 'live') : i < (s ?? last?.durations.length) ? 'past' : '';
            if (i === s) step.setAttribute('aria-current','step');
            else step.removeAttribute('aria-current');
        });
        const total = last?.durations.reduce((a, b) => a + b, 0) || 0;
        put('total', '本輪 ' + time(current ? ms - current.zero : total));
        const counted = last ? (last.credits.at(-1) ?? 0) : seconds;
        const elapsed = p ? ms - p.start : last?.durations.at(-1) || 0;
        put('clocklabel', last ? '末段計入時間' : moving ? '翻身計入時間' : '分類計入時間');
        put('clock', time(counted * 1000));
        el('dial').value = last ? last.credits.at(-1) : seconds;
        put('credit', last ? '各段計入 ' + last.credits.join(' / ') + ' 秒' : '已經過 ' + time(elapsed) + ' · 目標 30 秒');
        put('target', last ? '' : seconds >= 30 ? '已達標，手動換段' : seconds >= 25 ? '還有 ' + (30 - seconds) + ' 秒' :
            moving ? '第 30 秒提醒' : seconds ? '第 ' + (30 + p.waiting) + ' 秒提醒' : '等待兩模型都有結果');
        put('gap', moving ? '只記錄壓力，重新躺穩後另計。' : p ? '開頭等待 ' + p.waiting + ' 秒　·　沿用 ' + p.held + ' 秒'
            : last ? last.durations.map(sec).join(' / ') : '每段計滿只提醒，由操作者決定換段時間。');
        if (p && seconds >= 25 && notified < (seconds >= 30 ? 30 : 25)) {
            notified = seconds >= 30 ? 30 : 25;
            tone();
        }
        put('on', '開始翻身　' + (marks?.[1] == null ? '—' : sec(marks[1])));
        put('off', '重新躺穩　' + (marks?.[2] == null ? '—' : sec(marks[2])));
        put('truth', moving ? '實際睡姿留空' : last ? '本輪記錄已結束' : (current ? '人工標記　' : '指定起姿　') + label(target));
        let prompt, note, action;
        if (last) {
            prompt = saving ? '正在寫入 CSV' : unsaved ? '保留原資料，請重試' : last.aborted ? '已保存中止資料' : '本輪已獨立儲存';
            note = last.error || last.reason || (last.short ? '部分階段未滿 30 秒。' : '可選擇下一組睡姿。');
            action = unsaved ? '重試儲存' : '重做本輪';
        } else if (current) {
            prompt = moving ? '請自然翻身' : '請保持' + label(target);
            note = !fresh() ? '壓力資料已中斷，請檢查連線。' : moving ? '最後回到' + label(target) + '，躺穩後再標記。' :
                s === 0 ? '開始翻身時按下標記。' : '確認已完成後段，再結束本輪。';
            action = ['標記開始翻身', '已躺穩於' + label(pair[1]), '結束本輪並儲存'][s];
        } else {
            prompt = !ready ? '請先設定固定枕高' : '請以' + label(target) + '躺穩';
            note = !ready ? '受試者離枕後再調整高度。' : !fresh() ? '等待新的 BLE 壓力。' : live ? '請依實際睡姿開始，模型結果僅供對照。' : '先啟動兩個模型，確認睡姿再記錄。';
            action = live ? '已躺穩，開始記錄' : '啟動即時分類';
        }
        put('prompt', prompt);
        put('note', note);
        put('mainlabel', action);
        el('main').disabled = busy || saving || (!last && (!ready || (!current && !fresh())));
        el('side').hidden = !(current || live || unsaved);
        el('side').disabled = busy || saving;
        put('side', unsaved ? '下載備份' : current ? '中止本輪' : '停止分類');
        telemetry();
    }
    function render() {
        const c = info();
        const valid = Boolean(validBatch());
        const ready = fixedReady();
        const lockedUI = isBusy();
        put('full', document.fullscreenElement === host ? '返回主頁' : '展開工作區');
        const status = document.getElementById('bleStatus');
        put('ble', status?.textContent || (connected() ? 'BLE 已連線' : 'BLE 未連線'));
        el('ble').dataset.state = status?.dataset.state || 'offline';
        put('message', unsaved?.error || message || (!connected() ? (document.fullscreenElement === host ? '請返回主頁連接 BLE 並確認使用者資料。' : '請先連接 BLE 並確認使用者資料。') :
            !window.showDirectoryPicker ? '請使用支援選擇本機資料夾的桌面版 Chrome 或 Edge。' : ''));
        field('Folder').disabled ||= lockedUI;
        field('AnchorShot').disabled ||= !c.valid || !connected() || valid;
        el('reset').disabled = lockedUI || !c.record;
        el('expand').disabled = lockedUI || !valid;
        el('expand').hidden = !valid;
        put('expand', el('cal').hidden ? '查看校正' : '收合校正');
        el('calstate').className = valid ? '' : 'warm';
        put('calstate', valid ? '已校正' : c.valid ? '待確認總覽' : '待校正');
        el('config').hidden = !valid;
        el('work').hidden = !valid && !last && !current;
        if (!valid && !current && !unsaved) el('cal').hidden = false;
        const n = count('1') + count('5');
        put('progress-label', n + ' / 8');
        el('progress').value = n;
        for (const h of ['1','5']) put('count' + h, count(h) + ' / 4');
        if (valid) {
            const a = c.record.anchors[chosen];
            el('hdetail').className = ready ? '' : 'warm';
            put('hdetail', ready ? '已到位' : busy ? '處理中' : '待設定');
            put('headcm', a.head.toFixed(1) + ' cm');
            put('neckcm', a.neck.toFixed(1) + ' cm');
            for (const b of buttons('[data-h]')) {
                b.setAttribute('aria-pressed', String(b.dataset.h === chosen));
                b.disabled = lockedUI;
            }
            el('switch').hidden = ready || Boolean(current);
            put('hnote', '請確認受試者全程離枕。');
            put('apply', dryId ? '保持離枕，套用' + label(chosen) + '高度' : '確認已離枕，抽乾並復位');
            el('apply').disabled = lockedUI || !connected();
            el('dismiss').hidden = !busy || device.pending?.family !== 'EXP02';
            put('hcount', '本高度 ' + count(chosen) + ' / 4');
            for (const b of buttons('[data-pair]')) {
                const p = b.dataset.pair, tag = b.querySelector('em');
                b.disabled = lockedUI;
                b.setAttribute('aria-pressed', String(pair === p));
                tag.textContent = current && pair === p ? '記錄中' : completed(chosen,p) ? '已完成' : matches(chosen,p).length ? '待補測' : '待測';
                tag.className = completed(chosen,p) ? 'good' : '';
            }
        }
        if (!el('work').hidden) renderTrial(ready);
        put('saveplace', batch?.path || c.folder?.name || '尚未選擇');
        el('nextname').parentElement.hidden = !valid || Boolean(last);
        put('nextname', turningFileName(chosen, pair, attempt()));
        renderRecords();
        options.onChange();
        drawPressurePlot();
    }
    function disconnect() {
        device.fail('BLE 已斷線');
        if (current || live) finish(true, 'BLE 斷線中止');
        device.reset();
        latest = preview = lastSession = null;
        clearPressurePlot();
        invalidateHeight();
        batch = null;
        calibration.onDisconnected();
        message = '連線中斷，重新連線後請重新校正兩姿勢。';
        el('cal').hidden = false;
        if (host.isConnected) render();
    }
    return {
        refresh: () => calibration.refresh(), isRunning: () => Boolean(current), isBusy,
        getUiState: () => ({
            status: current ? 'running' : unsaved ? 'interrupted' : 'idle', running: Boolean(current),
            statusText: current ? '記錄中' : saving ? '儲存中' : unsaved ? '待儲存' : live ? '分類中' : fixedReady() ? '已就緒' : '準備中',
            hint: '完成兩姿勢校正、儲存總覽，再離枕設定固定高度。每輪手動標記翻身與躺穩時間。'
        }),
        needsLeaveProtection: () => isBusy() || (!batch && calibration.needsLeaveProtection()),
        receivePressure, receiveLine, onDisconnected: disconnect,
        deactivate() {
            invalidateHeight();
            latest = preview = null;
            clearPressurePlot();
        }
    };
}
