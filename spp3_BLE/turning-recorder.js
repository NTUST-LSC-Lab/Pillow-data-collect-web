// EXP05 timestamps are relative to operator marks, not device uptime or a UI interval.
function turningPressure(sample) {
    const channels = ['monitor', 'neck', 'head'];
    const adc = channels.map(ch => sample[ch + '_adc']);
    if (!adc.every(v => Number.isFinite(v) && v > 0)) return null;
    const kpa = channels.map((ch, i) => {
        const { slope, offset } = COMFORT_CHANNELS[ch];
        return (adc[i] * slope + offset).toFixed(5);
    });
    return { adc, kpa };
}

function createTurningRecorder(pair, zero) {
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

    const rows = [], durations = [], credits = [], marks = [0];
    let stage = 0, progress, ended = false;
    const actual = () => [pair[0], '', pair[1]][stage];

    function append(ms, type, pressure, models) {
        const row = Array(headers.length).fill('');
        row[0] = ((ms - zero) / 1000).toFixed(3);
        row[1] = type;
        row[2] = actual();
        if (pressure) row.splice(3, 6, ...pressure.adc, ...pressure.kpa);
        if (models) row.splice(9, 2, ...models.map(m => m?.group.slice(-1) || ''));
        rows.push(row);
    }
    function begin(ms, type) {
        progress = { start: ms, seconds: 0, count: 0, waiting: 0, held: 0,
            current: [null, null], last: [null, null], carried: [false, false] };
        append(ms, type);
    }
    // Complete only full seconds. New valid samples win over missing/invalid readings.
    function advance(ms) {
        if (ended) return;
        const p = progress;
        const seconds = Math.floor((ms - p.start) / 1000);
        if (stage === 1) {
            p.seconds = p.count = Math.max(p.seconds, seconds);
            return;
        }
        while (p.seconds < seconds) {
            p.seconds++;
            p.carried = p.current.map((model, i) => !model && Boolean(p.last[i]));
            p.last = p.current.map((model, i) => model || p.last[i]);
            p.current = [null, null];
            const waiting = !p.last.every(Boolean);
            if (waiting) p.waiting++;
            else p.count++;
            const [a, b] = p.carried;
            if (a || b) p.held++;
            const type = a && b ? 'carried_forward_both' : a ? 'carried_forward_no_history'
                : b ? 'carried_forward_with_history' : waiting ? 'classification_waiting' : 'classification';
            append(p.start + p.seconds * 1000, type, null, p.last);
        }
    }
    function prediction(ms, result) {
        if (ended || stage === 1 || ms < progress.start) return;
        // An exact second boundary belongs to the second just ending (as in EXP03).
        const offset = ms - progress.start;
        const boundary = offset > 0 && offset % 1000 === 0;
        if (boundary && progress.seconds >= offset / 1000) return;
        advance(boundary ? ms - 0.001 : ms);
        [result.staticModel, result.historyModel].forEach((model, i) => {
            if (model.status === 'OK') progress.current[i] = model;
        });
        if (boundary) advance(ms);
    }
    function pressure(ms, reading) {
        if (ended || ms < progress.start) return;
        advance(ms);
        append(ms, 'pressure', reading);
    }
    function mark(ms, abort = false) {
        if (ended) return;
        advance(ms);
        durations.push(ms - progress.start);
        credits.push(progress.count);
        if (abort || stage === 2) {
            ended = true;
            append(ms, abort ? 'recording_abort' : 'recording_end');
            return { durations, credits, marks, aborted: abort, short: credits.some(n => n < 30),
                csv: [headers, ...rows].map(row => row.join(',')).join('\r\n') + '\r\n' };
        }
        stage++;
        marks.push(ms - zero);
        begin(ms, stage === 1 ? 'turning_start' : 'turning_end');
    }
    begin(zero, 'recording_start');
    return { pressure, prediction, advance, mark, zero, marks, get stage() { return stage; }, get progress() { return progress; } };
}

// Serialize allocation across tabs on this origin, including the existence check.
function turningWrite(work) {
    return navigator.locks ? navigator.locks.request('ipillow-experiment-05', work) : work();
}
async function turningExists(folder, name, directory = false) {
    try {
        if (directory) await folder.getDirectoryHandle(name);
        else await folder.getFileHandle(name);
        return true;
    } catch (error) {
        if (error.name === 'TypeMismatchError') return true;
        if (error.name !== 'NotFoundError') throw error;
        return false;
    }
}
async function createTurningBatch(folder, subject, name, report) {
    return turningWrite(async () => {
        const top = await folder.getDirectoryHandle('Experiment05', { create: true });
        const subjectName = 'Subject' + subject.slice(1);
        const parent = await top.getDirectoryHandle(subjectName, { create: true });
        let n = 1;
        const label = () => 'Calibration' + String(n).padStart(2, '0');
        while (await turningExists(parent, label(), true)) n++;
        const directory = await parent.getDirectoryHandle(label(), { create: true });
        if (!await saveComfortImage(directory, name, report)) throw new Error('校正總覽未儲存');
        return { directory, path: [folder.name, 'Experiment05', subjectName, label()].join('/'), runs: [] };
    });
}

function turningFileName(h, pair, attempt) {
    return `HeightPose${h}_StartPose${pair[0]}_EndPose${pair[1]}_Attempt${String(attempt).padStart(2, '0')}.csv`;
}

async function saveTurningCsv(record) {
    if (record.error && await record.directory.requestPermission({ mode: 'readwrite' }) !== 'granted') {
        throw new Error('請允許寫入原資料夾，或先下載備份。');
    }
    return turningWrite(async () => {
        const { directory, csv, height, pair } = record;
        while (await turningExists(directory, record.name)) {
            record.name = turningFileName(height, pair, ++record.attempt);
        }
        const file = await directory.getFileHandle(record.name, { create: true });
        const stream = await file.createWritable({ mode: 'exclusive' });
        try {
            await stream.write(csv);
            await stream.close();
        } catch (error) {
            await stream.abort().catch(() => {});
            throw error;
        }
        if (await (await file.getFile()).text() !== csv) throw new Error('CSV 讀回內容不符');
        record.saved = true;
    });
}
