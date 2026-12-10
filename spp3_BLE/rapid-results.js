// EXP03 records device predictions; it never runs or combines classifiers.
const RAPID_DURATION_MS = 20000;
const RAPID_CHECKPOINTS = [3, 5, 10, 15, 20];

// Formal seconds start in the bin of the first valid static prediction.
// Original events (including startup waits and invalid predictions) are never rewritten.
function rapidFormalStart(run) {
    const first = run.events.find(e => e.type === 'classification' && e.result.staticModel.status === 'OK');
    return first ? Math.max(0, Math.ceil(first.elapsed_ms / 1000) - 1) * 1000 : null;
}

function rapidEndMs(run) {
    const start = rapidFormalStart(run);
    return start === null ? Infinity : start + RAPID_DURATION_MS;
}

function rapidSecondRows(run) {
    const start = rapidFormalStart(run), elapsed = run.duration_ms ?? 0;
    const previous = { staticModel: null, historyModel: null };
    let session = null;
    return Array.from({ length: 20 }, (_, i) => {
        const from = start === null ? null : start + i * 1000, end = from === null ? null : from + 1000;
        const events = from === null ? [] : run.events.filter(e => e.type === 'classification' && e.elapsed_ms > from && e.elapsed_ms <= Math.min(end, elapsed));
        const event = events.at(-1) || null;
        for (const e of events) {
            if (session !== e.result.session) { previous.staticModel = previous.historyModel = null; session = e.result.session; }
            for (const kind of ['staticModel', 'historyModel']) {
                if (e.result[kind].status === 'OK') previous[kind] = e;
                else if (e.result[kind].status === 'WARMUP') previous[kind] = null;
            }
        }
        const status = from === null || from >= elapsed ? 'NOT_RECORDED' : 'MISSING';
        const row = { second: i + 1, actualSecond: from === null ? null : from / 1000 + 1,
            event, count: events.length, status, complete: end !== null && elapsed >= end };
        for (const kind of ['staticModel', 'historyModel']) {
            const rawStatus = event?.result[kind].status || status;
            const held = ['INVALID', 'MISSING'].includes(rawStatus) && previous[kind];
            const source = rawStatus === 'OK' ? event : held || null;
            row[kind] = { status: held ? 'HELD' : rawStatus, rawStatus, source,
                model: source?.result[kind] || event?.result[kind] || null };
        }
        return row;
    });
}

function rapidModelValues(event, kind, missing = '缺資料') {
    const model = event?.result?.[kind];
    if (!model) return [missing, '—', '—'];
    if (model.status === 'WARMUP') return [`暖機 ${event.result.historyCount + 1}/6`, '—', '—'];
    if (model.status !== 'OK') return ['讀值無效', '—', '—'];
    return [model.group === 'GROUP1' ? 'Group1' : 'Group2', (model.p1 * 100).toFixed(1) + '%', (model.p2 * 100).toFixed(1) + '%'];
}

function rapidRowModelValues(row, kind, missing = '缺資料') {
    const value = row[kind];
    const values = rapidModelValues(value.source || row.event, kind, missing);
    if (value.status === 'HELD') values[0] += `（沿用實際第 ${Math.ceil(value.source.elapsed_ms / 1000)} 秒）`;
    return values;
}

function rapidCompleteness(run) {
    const rows = rapidSecondRows(run).filter(r => r.complete);
    const count = (kind, status) => rows.filter(r => status.includes(r[kind].status)).length;
    return { received: rows.filter(r => r.event).length,
        staticValid: count('staticModel', ['OK', 'HELD']), historyValid: count('historyModel', ['OK', 'HELD']),
        staticFresh: count('staticModel', ['OK']), staticHeld: count('staticModel', ['HELD']),
        historyFresh: count('historyModel', ['OK']), historyHeld: count('historyModel', ['HELD']) };
}

const RAPID_BASE_COLUMNS = ['schema_version', 'data_origin', 'run_id', 'subject', 'gender', 'age_years', 'height_cm', 'weight_kg',
    'actual_pose', 'expected_group', 'fixed_head_cm', 'fixed_neck_cm', 'run_started_at', 'run_status', 'run_duration_ms',
    'classification_start_ack_elapsed_ms', 'calibration_json', 'firmware_calibration_json'];
const RAPID_RESULT_COLUMNS = ['elapsed_ms', 'received_at', 'session', 'sequence', 'tick_ms', 'sample_sequence', 'sample_ms',
    'monitor_adc', 'neck_adc', 'head_adc', 'static_status', 'static_group', 'static_p_group1', 'static_p_group2',
    'history_status', 'history_group', 'history_p_group1', 'history_p_group2', 'history_count', 'dropped', 'inference_us'];

function rapidBaseRow(run) {
    return { schema_version: 'EXP03_DUAL_V2_HOLD', data_origin: run.dataOrigin, run_id: run.id, subject: run.subject,
        gender: run.profile.gender, age_years: run.profile.age_years, height_cm: run.profile.body_height_cm, weight_kg: run.profile.body_weight_kg,
        actual_pose: run.pose, expected_group: run.pose === '1' ? 'GROUP1' : 'GROUP2', fixed_head_cm: run.head, fixed_neck_cm: run.neck,
        run_started_at: run.startedAt, run_status: run.status, run_duration_ms: run.duration_ms,
        classification_start_ack_elapsed_ms: run.startAckElapsedMs,
        calibration_json: JSON.stringify(run.calibration), firmware_calibration_json: JSON.stringify(run.firmwareCalibration) };
}

function rapidEventRow(event) {
    if (!event) return {};
    const row = { elapsed_ms: event.elapsed_ms, received_at: event.received_at };
    if (event.type === 'pressure') return { ...row, monitor_adc: event.monitor_adc, neck_adc: event.neck_adc, head_adc: event.head_adc };
    const r = event.result;
    Object.assign(row, { session: r.session, sequence: r.sequence, tick_ms: r.tickMs, sample_sequence: r.sampleSequence,
        sample_ms: r.sampleMs, monitor_adc: r.adc[0], neck_adc: r.adc[1], head_adc: r.adc[2],
        history_count: r.historyCount, dropped: r.dropped, inference_us: r.inferenceUs });
    for (const [prefix, model] of [['static', r.staticModel], ['history', r.historyModel]]) {
        row[prefix + '_status'] = model.status; row[prefix + '_group'] = model.group;
        row[prefix + '_p_group1'] = model.p1; row[prefix + '_p_group2'] = model.p2;
    }
    return row;
}

function rapidCsv(columns, rows) {
    const escape = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
    return '\uFEFF' + [columns.map(escape).join(','), ...rows.map(r => columns.map(c => escape(r[c])).join(','))].join('\r\n');
}

const RAPID_HOLD_COLUMNS = ['formal_start_ms', 'actual_second',
    'static_usable', 'static_raw_status', 'static_source_elapsed_ms', 'static_source_sequence',
    'history_usable', 'history_raw_status', 'history_source_elapsed_ms', 'history_source_sequence'];

function rapidCsvFiles(runs) {
    const seconds = [], events = [];
    for (const run of runs) {
        const base = rapidBaseRow(run);
        for (const row of rapidSecondRows(run)) {
            const output = { ...base, second: row.second, classification_count_in_second: row.count,
                ...rapidEventRow(row.event), formal_start_ms: rapidFormalStart(run), actual_second: row.actualSecond };
            for (const [prefix, kind] of [['static', 'staticModel'], ['history', 'historyModel']]) {
                const value = row[kind], model = value.model;
                output[prefix + '_status'] = value.status;
                output[prefix + '_raw_status'] = value.rawStatus;
                output[prefix + '_usable'] = Number(row.complete && ['OK', 'HELD'].includes(value.status));
                output[prefix + '_source_elapsed_ms'] = value.source?.elapsed_ms;
                output[prefix + '_source_sequence'] = value.source?.result.sequence;
                output[prefix + '_group'] = model?.group;
                output[prefix + '_p_group1'] = model?.p1;
                output[prefix + '_p_group2'] = model?.p2;
            }
            seconds.push(output);
        }
        events.push({ ...base, event_type: 'run' });
        for (const event of run.events) events.push({ ...base, event_type: event.type, ...rapidEventRow(event) });
    }
    return {
        seconds: rapidCsv([...RAPID_BASE_COLUMNS, 'second', 'classification_count_in_second', ...RAPID_RESULT_COLUMNS, ...RAPID_HOLD_COLUMNS], seconds),
        events: rapidCsv([...RAPID_BASE_COLUMNS, 'event_type', ...RAPID_RESULT_COLUMNS], events)
    };
}

function rapidExportBatches(runs, subject) {
    return ['1', '5'].map(pose => {
        const entries = runs.map((run, index) => ({ run, index })).filter(e => e.run.pose === pose);
        const name = `${entries.some(e => e.run.dataOrigin === 'SIMULATED') ? 'SIMULATED_' : ''}${subject}_03_姿勢${pose === '1' ? '一' : '五'}`;
        return { name, entries, names: [name + '_逐秒分類.csv', name + '_壓力與分類事件.csv', name + '_結果總覽.svg',
            ...entries.map(e => `${name}_輪次${String(e.index + 1).padStart(2, '0')}_壓力曲線.png`)] };
    }).filter(batch => batch.entries.length);
}

function rapidPressureDatasets(run) {
    return ['monitor', 'neck', 'head'].map((ch, i) => {
        const data = []; let lastMs = null;
        for (const event of run?.events || []) {
            if (event.type !== 'pressure') continue;
            if (lastMs !== null && event.elapsed_ms - lastMs > 3000) data.push({ x: (lastMs + event.elapsed_ms) / 2000, y: null });
            data.push({ x: event.elapsed_ms / 1000, y: event[ch + '_adc'] }); lastMs = event.elapsed_ms;
        }
        return { label: ['Monitor', 'Neck', 'Head'][i], data, borderColor: ['#6b8e23', '#3b82f6', '#ef8354'][i],
            pointRadius: 2, borderWidth: 2, spanGaps: false };
    });
}

function rapidChartOptions(run) {
    return { animation: false, responsive: true, maintainAspectRatio: false, parsing: false,
        scales: { x: { type: 'linear', min: 0, max: Math.max(20, (run?.duration_ms || 0) / 1000, run && Number.isFinite(rapidEndMs(run)) ? rapidEndMs(run) / 1000 : 0), title: { display: true, text: '按開始後經過時間（秒）' } },
            y: { title: { display: true, text: 'ADC' } } } };
}

async function rapidPressurePng(run, index) {
    const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 800;
    const options = rapidChartOptions(run); options.responsive = false;
    options.plugins = { title: { display: true, font: { size: 23 }, text: `${run.dataOrigin === 'SIMULATED' ? '模擬資料｜' : ''}${run.subject}｜姿勢${run.pose}｜第${index + 1}輪｜${(run.duration_ms / 1000).toFixed(1)}秒壓力曲線（含等待）` },
        subtitle: { display: true, text: `${run.startedAt}｜${run.status}｜Head ${run.head} cm / Neck ${run.neck} cm｜P訊息接收時間；超過3秒缺口不連線`, font: { size: 16 } } };
    const chart = new Chart(canvas, { type: 'line', data: { datasets: rapidPressureDatasets(run) }, options,
        plugins: [{ id: 'whiteBackground', beforeDraw(c) { const ctx = c.ctx; ctx.save(); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.restore(); } }] });
    try {
        return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('壓力曲線圖片產生失敗')), 'image/png'));
    } finally { chart.destroy(); }
}

async function writeRapidFile(folder, name, content) {
    const handle = await folder.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    try { await writer.write(content); await writer.close(); }
    catch (error) { await writer.abort().catch(() => {}); throw error; }
}

if (typeof module !== 'undefined' && module.exports) module.exports = {
    RAPID_DURATION_MS, RAPID_CHECKPOINTS, RAPID_BASE_COLUMNS, RAPID_RESULT_COLUMNS,
    rapidFormalStart, rapidEndMs, rapidSecondRows, rapidModelValues, rapidRowModelValues, rapidCompleteness, RAPID_HOLD_COLUMNS, rapidChartOptions, rapidCsvFiles, rapidPressureDatasets, writeRapidFile, rapidExportBatches
};
