let serial_baud = ""; // Not used in BLE
		let serial_text = document.getElementById('serial_text');
		let serial_uint8 = document.getElementById('serial_uint8');
		let serial_status = document.getElementById('serial_status');
		let serial_buttonRequest = document.getElementById('serial_request_port');
		let serial_buttonClose = document.getElementById('serial_close_port');
		let serial_sendText = document.getElementById('serial_sendText');
		let serial_sendUint8 = document.getElementById('serial_sendUint8');
		let serial_clearText = document.getElementById('serial_clearText');
		let serial_newline = document.getElementById('serial_newline');
			let serial_syncTime = document.getElementById('syncTime');
			let db_exportData = document.getElementById('exportData');
			let serial_userSet = document.getElementById('userSet');
			let userSetAck = document.getElementById('userSetAck');
			let userDimensionSummary = document.getElementById('userDimensionSummary');
			let syncTimeAck = document.getElementById('syncTimeAck');
			let espManualStatus = document.getElementById('espManualStatus');
			let espManualAck = document.getElementById('espManualAck');
		let manualStartupHead = document.getElementById('manualStartupHead');
		let manualStartupNeck = document.getElementById('manualStartupNeck');
		let appLayout = document.getElementById('appLayout');
		let appLayoutSplitter = document.getElementById('appLayoutSplitter');
		let chartSidebarToggle = document.getElementById('chartSidebarToggle');
		let chartPanel = document.getElementById('chartPanel');
		let chartPanelBody = document.getElementById('chartPanelBody');
		let chartPanelToggle = document.getElementById('chartPanelToggle');
		let chartPanelStateBadge = document.getElementById('chartPanelStateBadge');
		let chartPanelInfo = document.getElementById('chartPanelInfo');
		let chartPanelInfoToggle = document.getElementById('chartPanelInfoToggle');
		let chartModePressure = document.getElementById('chartModePressure');
		let chartModeSummary = document.getElementById('chartModeSummary');
		let pressureChartSection = document.getElementById('pressureChartSection');
		let chartSummaryMonitor = document.getElementById('chartSummaryMonitor');
		let chartSummaryNeck = document.getElementById('chartSummaryNeck');
		let chartSummaryHead = document.getElementById('chartSummaryHead');
		let chartSummaryTime = document.getElementById('chartSummaryTime');
		let commandGuideBtn = document.getElementById('commandGuideBtn');
		let commandGuideDialog = document.getElementById('commandGuideDialog');
		let commandGuideClose = document.getElementById('commandGuideClose');
		const APP_LAYOUT_WIDTH_KEY = 'appLayoutLeftWidthPx';
		const APP_LAYOUT_SPLITTER_WIDTH = 12;

		// BLE Variables
		let bluetoothDevice;
		let bluetoothServer;
		let nusService;
		let rxCharacteristic; // Write
		let txCharacteristic; // Notify

		const BLE_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
		const BLE_RX_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
		const BLE_TX_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

		let serial_readSting = "";
		let serial_keepReading = true;
		let suppressSilentDebugResponse = false;
		let silentDebugSuppressTimer = null;

		let serial_timer;

		let serial_ready = false;
		let commandBuffer = [];

		// BLE Queue to handle sequential operations
		const bleQueue = {
			queue: [],
			isProcessing: false,
			generation: 0,
			currentKey: null,
			clear: function () { this.queue = []; this.generation++; this.isProcessing = false; this.currentKey = null; },
			add: function (fn, key = null) {
				if (key && (this.currentKey === key || this.queue.some(task => task.key === key))) return;
				fn.key = key;
				this.queue.push(fn);
				this.process();
			},
			process: async function () {
				if (this.isProcessing || this.queue.length === 0) return;

				this.isProcessing = true;
				const task = this.queue.shift();
				const generation = this.generation;
				this.currentKey = task.key;

				try {
					await task();
				} catch (error) {
					if (generation === this.generation) {
						console.error("BLE Queue Error:", error);
						serial_message("Queue Error: " + error.message, "red");
					}
				} finally {
					if (generation !== this.generation) return;
					this.isProcessing = false;
					this.currentKey = null;
					if (this.queue.length > 0) {
						this.process();
					}
				}
			}
		};



		// Display buffer only. Never convert or resample the data used by experiments or export.
		const pressureChannels = ['monitor', 'neck', 'head'];
		const plotSamples = [];
		const plotLimits = { adc: { min: 80000, max: 9000000 }, kpa: { min: undefined, max: undefined } };
		let plotUnit = 'adc';
		function plotValue(adc, channel) {
			const spec = COMFORT_CHANNELS[channel];
			return plotUnit === 'adc' ? adc : adc * spec.slope + spec.offset;
		}
		const chart = new Chart(document.getElementById('pressureChart'), {
			type: 'line',
			data: { datasets: pressureChannels.map(channel => ({
				label: COMFORT_CHANNELS[channel].label, data: [], tension: 0, spanGaps: 3000,
				pointBorderWidth: 0, borderWidth: 1.8, pointRadius: 1.25, pointHoverRadius: 4
			})) },
			options: {
				maintainAspectRatio: false, animation: false,
				interaction: { mode: 'index', intersect: false },
				plugins: {
					colors: { enabled: false },
					legend: { position: 'bottom', labels: { padding: 16 } },
					tooltip: { callbacks: { title: items => formatLocalTimeLabel(new Date(items[0].parsed.x)) } }
				},
				scales: {
					y: { ...plotLimits.adc, ticks: { maxTicksLimit: 7 } },
					x: {
						type: 'linear', bounds: 'data',
						afterBuildTicks(axis) {
							// Whole-second ticks with room for HH:mm:ss even in the narrow sidebar.
							const slots = Math.max(1, Math.min(6, Math.floor(axis.width / 84)));
							const step = Math.max(1, Math.ceil((axis.max - axis.min) / (1000 * slots))) * 1000;
							axis.ticks = [];
							for (let ms = Math.ceil(axis.min / step) * step; ms <= axis.max; ms += step) {
								axis.ticks.push({ value: ms });
							}
						},
						ticks: { maxRotation: 0, callback: value => formatLocalTimeLabel(new Date(value)) }
					}
				}
			}
		});
		function renderPressurePlot() {
			const first = plotSamples[0]?.ms, last = plotSamples.at(-1)?.ms;
			const axis = chart.options.scales.x;
			// Explicit bounds keep Chart.js from padding a single Unix timestamp by 5%.
			if (last != null) {
				axis.min = Math.min(first, last - 5000);
				axis.max = last;
			}
			chart.data.datasets.forEach((series, i) => {
				series.data = plotSamples.map(sample => ({ x: sample.ms, y: plotValue(sample.adc[i], pressureChannels[i]) }));
			});
			Object.assign(chart.options.scales.y, plotLimits[plotUnit]);
			chartPanel.dataset.empty = String(!plotSamples.length);
			updateChartIfVisible(chart, pressureChartSection);
		}
		const minInput = document.getElementById('yAxisMin');
		const maxInput = document.getElementById('yAxisMax');
		for (const button of chartPanel.querySelectorAll('[data-pressure-unit]')) {
			button.addEventListener('click', () => {
				plotUnit = button.dataset.pressureUnit;
				for (const option of chartPanel.querySelectorAll('[data-pressure-unit]')) {
					option.setAttribute('aria-pressed', String(option === button));
				}
				for (const unit of chartPanel.querySelectorAll('.adc-unit')) unit.textContent = button.textContent;
				minInput.value = plotLimits[plotUnit].min ?? '';
				maxInput.value = plotLimits[plotUnit].max ?? '';
				for (const input of [minInput, maxInput]) {
					input.placeholder = plotUnit === 'kpa' ? '自動' : '';
					input.step = plotUnit === 'kpa' ? 'any' : '1';
				}
				updateChartSummary();
				renderPressurePlot();
			});
		}
		document.getElementById('updateChart').addEventListener('click', () => {
			const limits = plotLimits[plotUnit];
			for (const [key, input] of [['min', minInput], ['max', maxInput]]) {
				if (input.value) limits[key] = Number(input.value);
				else if (plotUnit === 'kpa') limits[key] = undefined;
			}
			renderPressurePlot();
		});

		// I: history is still collected for the original logging/export path, without canvases.
		const averageSeries = { data: { labels: [], datasets: [{ data: [] }, { data: [] }] } };
		const differenceSeries = { data: { labels: [], datasets: [{ data: [] }] } };

		let chartPanelExpanded = true;
		let chartSidebarExpanded = true;
		let chartSidebarRestoreWidth = null;
		let activeChartMode = "pressure";

		function setNodeText(node, text) {
			if (node && node.textContent !== text) {
				node.textContent = text;
			}
		}

		function getSavedChartSetting(key) {
			try {
				return localStorage.getItem(key);
			} catch (error) {
				return null;
			}
		}

		function saveChartSetting(key, value) {
			try {
				localStorage.setItem(key, value);
			} catch (error) {
				// Some file/browser contexts block localStorage; chart controls should still work.
			}
		}

		function setChartInfoExpanded(expanded, persist = true) {
			chartPanelInfo?.classList.toggle('is-collapsed', !expanded);
			if (chartPanelInfoToggle) {
				chartPanelInfoToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
				chartPanelInfoToggle.textContent = expanded ? "收合資訊" : "展開資訊";
			}
			if (persist) {
				saveChartSetting('chartPanelInfoExpanded', expanded ? '1' : '0');
			}
		}

		function isDesktopTwoPanelLayout() {
			return window.innerWidth > 960;
		}

		function getAppLayoutMinLeft() {
			return window.innerWidth > 1400 ? 460 : 380;
		}

		function getAppLayoutMinRight() {
			return chartPanelExpanded ? 360 : 300;
		}

		function clearAppLayoutCustomWidth() {
			if (!appLayout) {
				return;
			}
			appLayout.style.gridTemplateColumns = '';
		}

		function getSavedAppLayoutWidth() {
			const raw = getSavedChartSetting(APP_LAYOUT_WIDTH_KEY);
			const value = Number(raw);
			return Number.isFinite(value) ? value : null;
		}

		function saveAppLayoutWidth(value) {
			saveChartSetting(APP_LAYOUT_WIDTH_KEY, String(Math.round(value)));
		}

		function applyAppLayoutWidth(leftWidth, persist = true) {
			if (!appLayout || !chartSidebarExpanded || !isDesktopTwoPanelLayout()) {
				clearAppLayoutCustomWidth();
				return;
			}
			const totalWidth = appLayout.getBoundingClientRect().width;
			if (!Number.isFinite(totalWidth) || totalWidth <= 0) {
				return;
			}
			const minLeft = getAppLayoutMinLeft();
			const minRight = getAppLayoutMinRight();
			const maxLeft = Math.max(minLeft, totalWidth - APP_LAYOUT_SPLITTER_WIDTH - minRight);
			const safeLeft = Math.min(Math.max(leftWidth, minLeft), maxLeft);
			appLayout.style.gridTemplateColumns = `${safeLeft}px ${APP_LAYOUT_SPLITTER_WIDTH}px minmax(${minRight}px, 1fr)`;
			if (persist) {
				saveAppLayoutWidth(safeLeft);
			}
		}

		function syncAppLayoutWidth() {
			if (!appLayout) {
				return;
			}
			if (!chartSidebarExpanded || !isDesktopTwoPanelLayout()) {
				clearAppLayoutCustomWidth();
				return;
			}
			const savedWidth = getSavedAppLayoutWidth();
			if (savedWidth) {
				applyAppLayoutWidth(savedWidth, false);
				return;
			}
			const totalWidth = appLayout.getBoundingClientRect().width;
			if (!Number.isFinite(totalWidth) || totalWidth <= 0) {
				return;
			}
			const preferredRatio = chartPanelExpanded ? 0.5 : 0.58;
			applyAppLayoutWidth(totalWidth * preferredRatio, false);
		}

		function setupAppLayoutResizer() {
			if (!appLayout || !appLayoutSplitter) {
				return;
			}

			let isDragging = false;

			const stopDragging = () => {
				if (!isDragging) {
					return;
				}
				isDragging = false;
				appLayout.classList.remove('is-resizing');
				document.body.classList.remove('is-resizing');
			};

			const updateWidthFromClientX = (clientX) => {
				const rect = appLayout.getBoundingClientRect();
				const desiredLeft = clientX - rect.left - APP_LAYOUT_SPLITTER_WIDTH / 2;
				applyAppLayoutWidth(desiredLeft);
				refreshVisibleCharts();
			};

			appLayoutSplitter.addEventListener('pointerdown', (event) => {
				if (!chartSidebarExpanded || !isDesktopTwoPanelLayout()) {
					return;
				}
				isDragging = true;
				appLayout.classList.add('is-resizing');
				document.body.classList.add('is-resizing');
				appLayoutSplitter.setPointerCapture?.(event.pointerId);
				event.preventDefault();
			});

			appLayoutSplitter.addEventListener('pointermove', (event) => {
				if (!isDragging) {
					return;
				}
				updateWidthFromClientX(event.clientX);
			});

			appLayoutSplitter.addEventListener('pointerup', stopDragging);
			appLayoutSplitter.addEventListener('pointercancel', stopDragging);
			window.addEventListener('pointerup', stopDragging);
			window.addEventListener('resize', () => {
				syncAppLayoutWidth();
				refreshVisibleCharts();
			});
		}

		function updateChartModeButtons() {
			chartModePressure?.classList.toggle('primary', activeChartMode === "pressure");
			chartModeSummary?.classList.toggle('primary', activeChartMode === "summary");
		}

		function isChartSectionVisible(section) {
			return chartSidebarExpanded && chartPanelExpanded && Boolean(section?.open);
		}

		function setChartSidebarExpanded(expanded, persist = true) {
			if (!expanded && chartSidebarExpanded && persist && isDesktopTwoPanelLayout()) {
				chartSidebarRestoreWidth = appLayout.querySelector('.left-panel').getBoundingClientRect().width;
			}
			chartSidebarExpanded = expanded;
			chartPanel.hidden = !expanded;
			// Keep the original monitor and its log accessible even with the chart sidebar closed.
			const monitor = document.getElementById('monitorWorkspace');
			if (expanded) chartPanel.after(monitor);
			else document.getElementById('messageLog').before(monitor);
			appLayout.classList.toggle('chart-sidebar-collapsed', !expanded);
			const label = expanded ? '收合線圖監測側欄' : '展開線圖監測側欄';
			chartSidebarToggle.setAttribute('aria-expanded', String(expanded));
			chartSidebarToggle.setAttribute('aria-label', label);
			chartSidebarToggle.title = label;
			if (persist) saveChartSetting('chartSidebarExpanded', expanded ? '1' : '0');
			syncAppLayoutWidth();
			if (expanded) {
				if (chartSidebarRestoreWidth !== null) applyAppLayoutWidth(chartSidebarRestoreWidth, false);
				refreshVisibleCharts();
			}
		}

		function updateChartIfVisible(chartInstance, section) {
			if (isChartSectionVisible(section)) {
				chartInstance.update('none');
			}
		}

		function refreshVisibleCharts() {
			requestAnimationFrame(() => {
				if (!isChartSectionVisible(pressureChartSection)) return;
				chart.resize();
				chart.update('none');
			});
		}

		function setChartPanelExpanded(expanded, persist = true) {
			chartPanelExpanded = expanded;
			chartPanelBody?.classList.toggle('is-collapsed', !expanded);
			appLayout?.classList.toggle('charts-collapsed', !expanded);
			if (chartPanelToggle) {
				chartPanelToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
				chartPanelToggle.textContent = expanded ? "收合線圖" : "展開線圖";
			}
			if (chartPanelStateBadge) {
				chartPanelStateBadge.textContent = expanded ? "展開中" : "摘要";
				chartPanelStateBadge.classList.toggle('pill-ok', expanded);
				chartPanelStateBadge.classList.toggle('pill-pending', !expanded);
			}
			if (persist) {
				saveChartSetting('chartPanelExpanded', expanded ? '1' : '0');
			}
			syncAppLayoutWidth();
			if (expanded) {
				refreshVisibleCharts();
			}
		}

		function setChartMode(mode, persist = true) {
			// Older saved "all" preferences still open the pressure view.
			activeChartMode = mode === "summary" ? "summary" : "pressure";
			setChartPanelExpanded(activeChartMode === "pressure", persist);
			if (chartPanelExpanded) pressureChartSection.open = true;
			updateChartModeButtons();
			if (persist) saveChartSetting('chartMode', activeChartMode);
		}

		const adcFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
		function updateChartSummary() {
			const outputs = [chartSummaryMonitor, chartSummaryNeck, chartSummaryHead];
			pressureChannels.forEach((channel, i) => {
				const value = monitorState.pressure[channel];
				setNodeText(outputs[i], !Number.isFinite(value) ? '—' :
					plotUnit === 'adc' ? adcFormat.format(value) : plotValue(value, channel).toFixed(3));
			});
			setNodeText(chartSummaryTime, monitorState.pressureTime);
		}

		chartPanelToggle?.addEventListener('click', function () {
			if (chartPanelExpanded) {
				setChartMode("summary");
				return;
			}
			const restoreMode = activeChartMode === "summary" ? "pressure" : activeChartMode;
			setChartMode(restoreMode);
		});
		chartSidebarToggle?.addEventListener('click', () => setChartSidebarExpanded(!chartSidebarExpanded));

		chartPanelInfoToggle?.addEventListener('click', function () {
			const expanded = chartPanelInfoToggle.getAttribute('aria-expanded') !== 'true';
			setChartInfoExpanded(expanded);
		});

		chartModePressure?.addEventListener('click', () => setChartMode("pressure"));
		chartModeSummary?.addEventListener('click', () => setChartMode("summary"));

		pressureChartSection?.addEventListener('toggle', refreshVisibleCharts);

		const savedChartMode = getSavedChartSetting('chartMode');
		const savedChartExpanded = getSavedChartSetting('chartPanelExpanded');
		const savedChartInfoExpanded = getSavedChartSetting('chartPanelInfoExpanded');
		setChartMode(savedChartMode, false);
		if (savedChartExpanded === '0') {
			setChartMode("summary", false);
		}
		setChartInfoExpanded(savedChartInfoExpanded !== '0', false);
		setChartSidebarExpanded(getSavedChartSetting('chartSidebarExpanded') !== '0', false);

		// indexeddb
		// indexedDB操作模組
		const DBModule = (function () {
			let dbName;
			const storeName = 'dataStore';
			let db;

			function initDB(timestamp) {
				dbName = `MyDataDB_${timestamp}`;
				return openDB();
			}

			function openDB() {
				return new Promise((resolve, reject) => {
					const request = indexedDB.open(dbName, 1);

					request.onerror = event => reject(`Database error: ${event.target.error}`);

					request.onsuccess = event => {
						db = event.target.result;
						resolve(db);
					};

					request.onupgradeneeded = event => {
						const db = event.target.result;
						db.createObjectStore(storeName, { keyPath: 'timestamp' });
					};
				});
			}

			function saveData(data, command) {
				return new Promise((resolve, reject) => {
					if (!db) {
						reject('Database not initialized');
						return;
					}

					const transaction = db.transaction([storeName], 'readwrite');
					const store = transaction.objectStore(storeName);

					const timestamp = new Date().toISOString();
					const dataWithTimestamp = { timestamp, values: data, command: command };

					const request = store.add(dataWithTimestamp);

					request.onerror = event => reject(`Error saving data: ${event.target.error}`);
					request.onsuccess = event => resolve(event.target.result);
				});
			}

			function getAllData() {
				return new Promise((resolve, reject) => {
					if (!db) {
						reject('Database not initialized');
						return;
					}

					const transaction = db.transaction([storeName], 'readonly');
					const store = transaction.objectStore(storeName);
					const request = store.getAll();

					request.onerror = event => reject(`Error getting data: ${event.target.error}`);
					request.onsuccess = event => resolve(event.target.result);
				});
			}

			function exportToCSV() {
				return getAllData().then(data => {
					let csvContent = 'timestamp,pressure1,pressure2,pressure3,differential,last5pointAvg,prev5pointAvg,state,onoff_event,predict_Pose,Pose_event,command\n';

						data.forEach(item => {
							const commandStr = item.command ? `"${item.command.replace(/"/g, '""')}"` : "";
							const row = [formatLocalTimestamp(item.timestamp), ...item.values, commandStr].join(',');
							csvContent += row + '\n';
						});

					// const txtContent = serial_status.innerHTML.replace(/<[^>]*>/g, ''); // Remove HTML tags
					const txtContent = serial_status.innerHTML
						.replace(/<br\s*\/?>/gi, '\n') // 將 <br> 和 <br/> 轉換成換行符號
						.replace(/<[^>]*>/g, ''); // 移除剩餘的 HTML 標籤

					const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
					const txtBlob = new Blob([txtContent], { type: 'text/plain;charset=utf-8;' });

					const url = URL.createObjectURL(blob);
					const txtUrl = URL.createObjectURL(txtBlob);

					const link = document.createElement('a');
					link.setAttribute('href', url);
					link.setAttribute('download', `data_export_${dbName}.csv`);
					link.style.visibility = 'hidden';

					const txtLink = document.createElement('a');
					txtLink.setAttribute('href', txtUrl);
					txtLink.setAttribute('download', `data_export_${dbName}.txt`);
					txtLink.style.visibility = 'hidden';

					document.body.appendChild(link);
					document.body.appendChild(txtLink);
					link.click();
					txtLink.click();
					document.body.removeChild(link);
					document.body.removeChild(txtLink);
				});
			}

			return {
				init: initDB,
				save: saveData,
				getAll: getAllData,
				exportCSV: exportToCSV
			};
		})();

		const startTimestamp = new Date().toISOString().replace(/[:.]/g, '-');
		DBModule.init(startTimestamp).then(() => {
			console.log('Database ready');
		}).catch(error => {
			console.error('Database initialization error:', error);
		});

		const LOG_SUCCESS_GREEN = "#c8ffd7";

		// BLE Notifications Handle
		function handleNotifications(event) {
			let value = event.target.value;
			let a = [];
			for (let i = 0; i < value.byteLength; i++) {
				a.push(String.fromCharCode(value.getUint8(i)));
			}
			let str = a.join("");

			// Accumulate string to handle fragmented packets
			serial_readSting += str;

			if (serial_readSting.includes("\n")) {
				// Process complete lines
				let lines = serial_readSting.split("\n");
				// The last part might be incomplete, save it for next time
				serial_readSting = lines.pop();

				for (let line of lines) {
						line = line.trim();
						if (line) {
							clearTimeout(serial_timer);
							console.log(line);
							const ackLine = line.toLowerCase();
							if (ackLine.startsWith("synctime")) {
								setSyncTimeAck(`已同步 (${formatAckTime()})`, "ok");
							}
							const hideLine = suppressSilentDebugResponse;
							serial_message(line, LOG_SUCCESS_GREEN, !hideLine, {
								receivedMonotonicMs: performance.now(),
								timestamp_iso: new Date().toISOString()
							});
							if (hideLine && (line.includes("pre_stable_label=") || line === "classifier=DUAL_CATBOOST_V1")) {
							suppressSilentDebugResponse = false;
							if (silentDebugSuppressTimer) {
								clearTimeout(silentDebugSuppressTimer);
								silentDebugSuppressTimer = null;
							}
						}
					}
				}
			}
			// BLE notification chunks may be delayed >100 ms. Only a newline ends a frame.
		}

		var chart_data_count = 0;
		function fillChartArray() {
			// Do not draw a continuous curve between different BLE connections.
			plotSamples.length = 0;
			renderPressurePlot();
			refreshMonitorStatus();
			for (var i = 0; i < 50; i++) {
				averageSeries.data.labels.push("");
				averageSeries.data.datasets[0].data.push(0);
				averageSeries.data.datasets[1].data.push(0);
				differenceSeries.data.labels.push("");
				differenceSeries.data.datasets[0].data.push(0);
			}
			chart_data_count = 50;
		}

		serial_buttonRequest.addEventListener('click', async () => {
			try {
				if (!navigator.bluetooth) {
					showLinkStatus("offline", "此瀏覽器不支援 Web Bluetooth，請使用桌面版 Chrome 或 Edge。");
					serial_message("Web Bluetooth is not available in this browser.", "red");
					return;
				}

				showLinkStatus("connecting");
				serial_message("Requesting Bluetooth Device...", "orange");
				bluetoothDevice = await navigator.bluetooth.requestDevice({
					filters: [{ services: [BLE_SERVICE_UUID] }]
				});

				bluetoothDevice.addEventListener('gattserverdisconnected', onDisconnected);

				serial_message("Connecting to GATT Server...", "orange");
				bluetoothServer = await bluetoothDevice.gatt.connect();

				serial_message("Getting Service...", "orange");
				nusService = await bluetoothServer.getPrimaryService(BLE_SERVICE_UUID);

				serial_message("Getting Characteristics...", "orange");
				rxCharacteristic = await nusService.getCharacteristic(BLE_RX_UUID);
				txCharacteristic = await nusService.getCharacteristic(BLE_TX_UUID);

				serial_message("Starting Notifications...", "orange");
				await txCharacteristic.startNotifications();
				txCharacteristic.addEventListener('characteristicvaluechanged', handleNotifications);

				serial_message("Connected!", "blue");

				// Initialize logic
				sendCommand("EXPERIMENT,ON\n");
				serial_ready = true;
				showLinkStatus("connected");
				sendModeCommands(controlMode);
				fillChartArray();

			} catch (error) {
				showLinkStatus(serial_ready ? "connected" : "offline", error.name === "NotFoundError" ? "未選擇裝置，請重新連接 BLE。" : "無法連線，請檢查裝置後重試。");
				console.log('Argh! ' + error);
				serial_message("Error: " + error, "red");
			}
		});

		function onDisconnected(event) {
			const device = event.target;
			serial_message(`Device ${device.name} is disconnected.`, "red");
			serial_ready = false;
			showLinkStatus("disconnected", "BLE 已斷線，請重新連接裝置。");
			bleQueue.clear();
			rxCharacteristic = null;
			serial_readSting = "";
			clearTimeout(serial_timer);
			resetAutoControlStartState("BLE 已斷線");
			clearAnchorDisplay();
			setModeAck("BLE 已斷線", "error");
			if (experimentHubModule) experimentHubModule.onDisconnected();
			if (typeof experimentHeightControl !== 'undefined' && experimentHeightControl) experimentHeightControl.onDisconnected();
		}

		serial_buttonClose.addEventListener('click', async () => {
			if (bluetoothDevice && bluetoothDevice.gatt.connected) {
				bluetoothDevice.gatt.disconnect();
				serial_message("Disconnecting...", "orange");
			} else {
				setNodeText(document.getElementById("connectionNote"), "目前沒有已連線的裝置。");
				serial_message("Not connected", "red");
			}
		});

		serial_sendText.addEventListener('click', async () => {
			setNodeText(document.getElementById('commandFeedback'), rxCharacteristic ? '' : '請先連接 BLE，再送出指令。');
			serial_sendUint8.disabled = true;
			if (rxCharacteristic) {
				try {
					serial_newline.value = serial_newline.value.replace(/\\n/g, "\n");
					serial_newline.value = serial_newline.value.replace(/\\r/g, "\r");
					var msg = serial_text.value + serial_newline.value;
					if (!serial_newline.value) {
						msg += "\n";
					}
					logCommand(msg);
					serial_message(msg, "orange");
					serial_text.value = "";

					queueBleWrite(msg);
				} catch (error) {
					serial_message(error.message, "red");
				}
			}
		});

		serial_sendUint8.addEventListener('click', async () => {
			setNodeText(document.getElementById('commandFeedback'), rxCharacteristic ? '' : '請先連接 BLE，再送出指令。');
			serial_sendText.disabled = true;
			if (rxCharacteristic) {
				try {
					serial_message(serial_uint8.value, "orange");
					var intArray = serial_uint8.value.split(",");
					// msg = String.fromCharCode.apply(null, intArray); // msg not really used here except log
					logCommand("Uint8: " + serial_uint8.value);
					serial_uint8.value = "";

					const data = new Uint8Array(intArray);
					bleQueue.add(async () => {
						if (!allowExperimentHeightCommand(new TextDecoder().decode(data))) return;
						await rxCharacteristic.writeValue(data);
					});
				} catch (error) {
					serial_message(error.message, "red");
				}
			}
		});

		serial_clearText.addEventListener('click', async () => {
			serial_status.innerHTML = "";
		});

		commandGuideBtn?.addEventListener('click', function (event) {
			event.preventDefault();
			event.stopPropagation();
			if (!commandGuideDialog) {
				return;
			}
			if (typeof commandGuideDialog.showModal === "function") {
				commandGuideDialog.showModal();
			} else {
				commandGuideDialog.setAttribute('open', '');
			}
		});

		commandGuideClose?.addEventListener('click', function () {
			if (!commandGuideDialog) {
				return;
			}
			if (typeof commandGuideDialog.close === "function") {
				commandGuideDialog.close();
			} else {
				commandGuideDialog.removeAttribute('open');
			}
		});

		commandGuideDialog?.addEventListener('click', function (event) {
			if (event.target === commandGuideDialog) {
				commandGuideDialog.close();
			}
		});

			serial_syncTime.addEventListener('click', async () => {
				const now = Math.floor(Date.now() / 1000); // 生成UNIX時間戳
				const utcString = now;//now.toISOString(); // 生成UTC時間字串
				if (rxCharacteristic) {
					try {
						var msg = "synctime," + utcString;
						logCommand(msg);
						serial_message(msg, "orange");
						serial_text.value = "";
						queueBleWrite(normalizeCommand(msg));
						setSyncTimeAck("同步指令已送出，等待 ESP32 回覆", "pending");
					} catch (error) {
						setSyncTimeAck(`送出失敗：${error.message}`, "error");
						serial_message(error.message, "red");
					}
				} else {
					setSyncTimeAck("尚未連線 BLE，指令未送出", "error");
				}
			});

		function missingProfileFields() {
			const fields = [['age', '年齡'], ['height', '身高'], ['weight', '體重']];
			const missing = fields.filter(([id]) => !document.getElementById(id).value).map(([, label]) => label);
			if (!document.querySelector('input[name="gender"]:checked')) missing.unshift('生理性別');
			return missing;
		}

		serial_userSet.addEventListener('click', async () => {
			const missing = missingProfileFields();
			setNodeText(document.getElementById("userFeedback"), missing.length ? "請補齊" + missing.join("、") + "。" : "");
			if (rxCharacteristic) {
				try {
					if (!document.querySelector('input[name="gender"]:checked')) {
						setUserSetAck("請選擇生理性別後再設定", "error");
						return;
					}
					let gender = document.querySelector('input[name="gender"]:checked').value === 'female' ? '0' : '1';
					let age = document.getElementById('age').value;
					let height = document.getElementById('height').value;
					let weight = document.getElementById('weight').value;
					let infoString = `${gender},${age},${height},${weight}`;
					setUserDimensionSummaryPending();

						var msg = "USER," + infoString;
						logCommand(msg);
						serial_message(msg, "orange");
						serial_text.value = "";
						queueBleWrite(normalizeCommand(msg));
						setUserSetAck("設定指令已送出，等待 ESP32 回覆", "pending");
					} catch (error) {
						setUserSetAck(`送出失敗：${error.message}`, "error");
						serial_message(error.message, "red");
					}
				} else {
					setUserSetAck("尚未連線 BLE，指令未送出", "error");
				}
			});

		db_exportData.addEventListener('click', async () => {
			DBModule.exportCSV().then(() => {
				console.log('CSV exported');
			}).catch(error => {
				console.error('Export error:', error);
			});
		});

		function isValidFloatString3(inputString) {
			// Regular expression to match a valid floating-point number
			const floatRegex = /^-?\d+\.?\d*$/;

			// Split the input string into an array of strings by spaces or commas, filter out empty strings
			const dataPoints = inputString.split(/[\s,]+/).filter(Boolean);

			// Check if the number of data points is exactly 3
			if (dataPoints.length !== 3) {
				return false;
			}

			// Check if each data point is a valid floating-point number
			return dataPoints.every(dataPoint => floatRegex.test(dataPoint));
		}

		function isValidData7(inputString) {
			// Split by spaces or commas, filter empty strings
			const dataPoints = inputString.split(/[\s,]+/).filter(Boolean);

			if (dataPoints.length !== 7) {
				return false;
			}

			// Validate all are numbers
			return dataPoints.every(point => !isNaN(parseFloat(point)));
		}

		// P指令回傳: 三組壓力值的浮點數 分別代表: 監測 頸部 頭部
		// I指令回傳: 七組內部變數值 分別代表:
		//         differential, state, onoff_event, last5pointAvg, prev5pointAvg, predict_Pose, Pose_event
		// 資料庫欄位:
		//         pressure1, pressure2, pressure3, differential, last5pointAvg, prev5pointAvg, state, onoff_event, predict_Pose, Pose_event
		let pressure1, pressure2, pressure3, differential, state, onoff_event, last5pointAvg, prev5pointAvg, predict_Pose, Pose_event;

		const SystemState = [
			"INIT",
			"DRAIN_ALL",
			"FILL_MONITOR",
			"FILL_NECK",
			"FILL_HEAD",
			"STANDBY",
			"ADJUSTING_HEIGHT",
			"RESET_MONITOR",
			"REFILL_MONITOR",
			"MANUAL_CONTROL"
		];

		let debugDataBuffer = ""; // Static variable to hold incomplete debug data
		let parsedData = {};
		const WORKFLOW = {
			UNCALIBRATED: "未校正",
			SUPINE: "仰躺校正中",
			SIDE: "側躺校正中",
			CLASSIFYING: "分類中",
			READY: "已校正・待辨識"
		};

		const workflowStateBadge = document.getElementById('workflowStateBadge');
		const anchorBshsStatus = document.getElementById('anchorBshsStatus');
		const anchorBlhlStatus = document.getElementById('anchorBlhlStatus');
		const anchorStateValue = document.getElementById('anchorStateValue');
		const anchorTargetValue = document.getElementById('anchorTargetValue');
		const anchorBshsValue = document.getElementById('anchorBshsValue');
		const anchorBlhlValue = document.getElementById('anchorBlhlValue');
		const poseModelPanel = createPoseModelPanel(document.getElementById('poseModelPanel'));
		const monitorPressureValue = document.getElementById('monitorPressureValue');
		const neckPressureValue = document.getElementById('neckPressureValue');
		const headPressureValue = document.getElementById('headPressureValue');
		const headHeightValue = document.getElementById('headHeightValue');
		const neckHeightValue = document.getElementById('neckHeightValue');
		const monitorUpdateTime = document.getElementById('monitorUpdateTime');
		const heightPressureLog = document.getElementById('heightPressureLog');
		const monitorClearLog = document.getElementById('monitorClearLog');
		let captureWizardModule = null;
		let experimentHubModule = null;
		let experimentHeightControl = null;

		let workflowState = WORKFLOW.UNCALIBRATED;
		let anchorDone = { BSHS: false, BLHL: false };
		let anchorDataByTarget = { BSHS: null, BLHL: null };
		let anchorPollingTarget = "NONE";
		let pendingAnchorTarget = null;
		let classifyStarted = false;
		let classifyStartRequested = false;
		let predEnabled = false; // Readback only: never enabled by this Web.
		let legacyEnabled = false;
		let classifyStartAttempts = 0;
		let classifyStartRetryTimer = null;
		let sideStandbyWatchActive = false;
		let sideStandbyConsecutive = 0;
		let sideStandbyTimer = null;
		let awaitingInitMode = null;
		let lastHeightDebugPollMs = 0;
		const HEIGHT_DEBUG_POLL_MS = 10000;
		const AUTO_START_MAX_ATTEMPTS = 3;
		const AUTO_START_RETRY_MS = 2500;
		const CONTROL_MODE = {
			MANUAL: "manual",
			AUTO: "auto"
		};
		const HEIGHT_LIMITS = {
			HEAD: { min: 7, max: 16 },
			NECK: { min: 10, max: 14 }
		};
		const HEIGHT_STEP = 0.5;
		let controlMode = CONTROL_MODE.MANUAL;
		let requestedControlMode = CONTROL_MODE.MANUAL;

		const controlModeBadge = document.getElementById('controlModeBadge');
		const controlModeHint = document.getElementById('controlModeHint');
		const controlModeAck = document.getElementById('controlModeAck');
		const manualModeBtn = document.getElementById('manualModeBtn');
		const autoModeBtn = document.getElementById('autoModeBtn');

		function getHeightLimits(channel) {
			return HEIGHT_LIMITS[channel] || HEIGHT_LIMITS.HEAD;
		}

		function snapHeightValue(value) {
			return Math.round(Number(value) / HEIGHT_STEP) * HEIGHT_STEP;
		}

		function clampHeightValue(value, channel) {
			const limits = getHeightLimits(channel);
			const numericValue = Number(value);
			const fallback = limits.min;
			const snapped = snapHeightValue(Number.isFinite(numericValue) ? numericValue : fallback);
			return Math.max(limits.min, Math.min(limits.max, snapped));
		}

		function formatHeightValue(value) {
			return Number(value).toFixed(1);
		}

		function setHeightInputValue(inputNode, value, channel) {
			if (!inputNode) {
				return "";
			}
			const next = formatHeightValue(clampHeightValue(value, channel));
			inputNode.value = next;
			return next;
		}

		function configureHeightInput(inputNode, channel) {
			if (!inputNode) {
				return;
			}
			const limits = getHeightLimits(channel);
			inputNode.min = String(limits.min);
			inputNode.max = String(limits.max);
			inputNode.step = String(HEIGHT_STEP);
			setHeightInputValue(inputNode, inputNode.value, channel);
			inputNode.addEventListener('change', () => {
				setHeightInputValue(inputNode, inputNode.value, channel);
			});
		}

		function setModeUi(nextMode) {
			controlMode = nextMode;
			const isAuto = controlMode === CONTROL_MODE.AUTO;
			if (controlModeBadge) {
				controlModeBadge.textContent = classifyStarted ? "辨識中" : isAuto ? "等待辨識" : "已停止";
				controlModeBadge.classList.toggle('pill-ok', isAuto);
				controlModeBadge.classList.toggle('pill-pending', !isAuto);
			}
			if (manualModeBtn) {
				manualModeBtn.classList.toggle('primary', !isAuto);
				manualModeBtn.classList.toggle('mode-active', !isAuto);
			}
			if (autoModeBtn) {
				autoModeBtn.classList.toggle('primary', isAuto);
				autoModeBtn.classList.toggle('mode-active', isAuto);
			}
			safeSetText(
				controlModeHint,
				isAuto ? "兩組校正基準完成後，並列無歷史／有歷史結果；不會自動調整高度。" : "完成兩組校正基準後可開始辨識；此版本僅分類，不會自動調整高度。"
			);
		}

		function setModeAck(message, status = "") {
			if (!controlModeAck) {
				return;
			}
			controlModeAck.textContent = `辨識指令狀態：${message}`;
			controlModeAck.classList.remove('pending', 'ok', 'error');
			if (status) {
				controlModeAck.classList.add(status);
			}
		}

		function setUserSetAck(message, status = "") {
			if (!userSetAck) {
				return;
			}
			userSetAck.textContent = `使用者資料狀態：${message}`;
			userSetAck.classList.remove('pending', 'ok', 'error');
			if (status) {
				userSetAck.classList.add(status);
			}
		}

		// Read the current form draft only; this does not send USER or confirm ESP32 state.
		function getExperimentUserProfile() {
			function readNumber(id) {
				const raw = document.getElementById(id)?.value?.trim() ?? '';
				if (!raw) return null;
				const value = Number(raw);
				return Number.isFinite(value) ? value : null;
			}
			const age = readNumber('age');
			const height = readNumber('height');
			const weight = readNumber('weight');
			return {
				age_years: Number.isInteger(age) && age >= 0 ? age : null,
				body_height_cm: height > 0 ? height : null,
				body_weight_kg: weight > 0 ? weight : null
			};
		}

		// Read firmware's applied-user recommendation only; never send USER or apply a height here.
		function getExperimentPose5Suggestion() {
			const genderValue = document.querySelector('input[name="gender"]:checked')?.value ?? null;
			const raw = ['age', 'height', 'weight'].map(id => document.getElementById(id)?.value?.trim() ?? '');
			const profileKey = JSON.stringify([genderValue, ...raw]);
			const unavailable = (reason, deviceProfileMismatch = false) => ({ profileKey, head: null, neck: null, reason, deviceProfileMismatch });
			const gender = genderValue === 'female' ? 0 : genderValue === 'male' ? 1 : null;
			// String.toInt() on ESP32 truncates ordinary decimals but reads "1e2" as 1, not 100.
			const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
			const values = raw.map(value => decimal.test(value) ? Number(value) : NaN);
			const [age, height, weight] = values;
			const applied = values.map(Math.trunc);
			const validInteger = value => Number.isInteger(value) && value >= 0 && value <= 2147483647;
			if (gender === null || !Number.isInteger(age) || !applied.every(validInteger) ||
				applied[1] <= 0 || applied[2] <= 0) {
				return unavailable('請先在上方設定有效的性別、年齡、身高與體重（使用一般十進位數字），再準備微調');
			}
			if (!serial_ready || !bluetoothDevice?.gatt?.connected) {
				return unavailable('請先連線 BLE、在上方設定使用者資料，再準備微調');
			}
			const debug = experimentHeightControl?.getState().debugReceipt;
			const time = performance.now();
			if (!debug || !Number.isFinite(debug.startedMonotonicMs) || !Number.isFinite(debug.receivedMonotonicMs) ||
				debug.startedMonotonicMs > debug.receivedMonotonicMs || time < debug.receivedMonotonicMs ||
				time - debug.receivedMonotonicMs > 3500) {
				return unavailable('請先在上方設定使用者資料，再按準備微調取得最新完整裝置回覆');
			}
			const deviceProfile = [debug.userAge, debug.userHeight, debug.userWeight];
			const identifiableDeviceProfile = [0, 1].includes(debug.userGender) && deviceProfile.every(validInteger);
			const deviceProfileMismatch = identifiableDeviceProfile && (debug.userHeight <= 0 || debug.userWeight <= 0 ||
				debug.userGender !== gender || deviceProfile.some((value, index) => value !== applied[index]));
			if (!identifiableDeviceProfile || deviceProfileMismatch) {
				return unavailable('上方資料與裝置已套用資料不符或回覆不完整，請先按上方設定，再準備微調', deviceProfileMismatch);
			}
			const legalHeight = (value, channel) => Number.isFinite(value) &&
				value >= HEIGHT_LIMITS[channel].min && value <= HEIGHT_LIMITS[channel].max &&
				Math.abs(value / HEIGHT_STEP - Math.round(value / HEIGHT_STEP)) < 1e-8;
			if (!legalHeight(debug.pose5HeadCm, 'HEAD') || !legalHeight(debug.pose5NeckCm, 'NECK')) {
				return unavailable('裝置未回覆有效的姿勢五建議高度，請先在上方設定資料，再準備微調');
			}
			return {
				profileKey, head: debug.pose5HeadCm, neck: debug.pose5NeckCm, deviceProfileMismatch: false,
				reason: Number.isInteger(height) && Number.isInteger(weight)
					? '已依裝置套用的使用者資料推估姿勢五起始高度'
					: `裝置以整數身高 ${applied[1]} cm、體重 ${applied[2]} kg 推估；實驗資料仍保留原小數`
			};
		}

		function setSyncTimeAck(message, status = "") {
			if (!syncTimeAck) {
				return;
			}
			syncTimeAck.textContent = `時間同步狀態：${message}`;
			syncTimeAck.classList.remove('pending', 'ok', 'error');
			if (status) {
				syncTimeAck.classList.add(status);
			}
		}

		function setEspManualUi(active, message, status = "") {
			if (espManualStatus) {
				espManualStatus.textContent = active ? "ESP32 Manual" : "一般流程";
				espManualStatus.classList.toggle('pill-ok', active);
				espManualStatus.classList.toggle('pill-pending', !active);
			}
			if (espManualAck && message) {
				espManualAck.textContent = `ESP32 Manual 狀態：${message}`;
				espManualAck.classList.remove('pending', 'ok', 'error');
				if (status) {
					espManualAck.classList.add(status);
				}
			}
		}

		function sendEspManualCommand(command, pendingMessage) {
			if (!rxCharacteristic || !serial_ready) {
				setEspManualUi(false, "尚未連線 BLE，指令未送出", "error");
				return false;
			}
			setEspManualUi(!command.startsWith("MANUAL,STARTUP"), pendingMessage || "指令已送出，等待 ESP32 回覆", "pending");
			sendCommand(command);
			return true;
		}

		function formatAckTime() {
			return new Date().toLocaleTimeString();
		}

		function toValidDate(input) {
			if (input instanceof Date) {
				return Number.isNaN(input.getTime()) ? null : input;
			}
			const parsed = new Date(input);
			return Number.isNaN(parsed.getTime()) ? null : parsed;
		}

		function formatLocalTimeLabel(input) {
			const date = toValidDate(input);
			if (!date) return "";
			return date.getHours().toString().padStart(2, '0') + ':' +
				date.getMinutes().toString().padStart(2, '0') + ':' +
				date.getSeconds().toString().padStart(2, '0');
		}

		function formatLocalTimestamp(input) {
			const date = toValidDate(input);
			if (!date) return input ?? "";
			return date.getFullYear().toString().padStart(4, '0') + '-' +
				(date.getMonth() + 1).toString().padStart(2, '0') + '-' +
				date.getDate().toString().padStart(2, '0') + 'T' +
				date.getHours().toString().padStart(2, '0') + ':' +
				date.getMinutes().toString().padStart(2, '0') + ':' +
				date.getSeconds().toString().padStart(2, '0') + '.' +
				date.getMilliseconds().toString().padStart(3, '0');
		}

		function sendModeCommands(nextMode) {
			if (nextMode === CONTROL_MODE.AUTO && typeof experimentHeightControl !== 'undefined' && experimentHeightControl?.getState().busy) {
				setModeAck("實驗高度操作尚未完成，無法開始辨識", "error");
				return;
			}
			requestedControlMode = nextMode;
			setModeUi(nextMode);
			if (!rxCharacteristic || !serial_ready) {
				setModeAck("尚未連線 BLE，指令未送出", "error");
				return;
			}
			setModeAck(`${nextMode === CONTROL_MODE.AUTO ? "開始辨識" : "停止辨識"}指令已送出，等待 ESP32 回覆`, "pending");
			if (nextMode === CONTROL_MODE.AUTO) {
				sendCommand("FEATURE,POSE,ON");
				sendCommand("FEATURE,PRED,OFF");
				sendCommand("FEATURE,LEGACY,OFF");
				sendCommand("FEATURE,STATUS");
				clearAnchorDisplay();
				sendCommand("ANCHOR,GET,BSHS");
				sendCommand("ANCHOR,GET,BLHL");
				return;
			}
			sendCommand("PRED,STOP");
			sendCommand("CLASSIFY,STOP");
			sendCommand("FEATURE,PRED,OFF");
			sendCommand("FEATURE,STATUS");
			resetAutoControlStartState();
			if (anchorDone.BSHS && anchorDone.BLHL) {
				setWorkflowState(WORKFLOW.READY);
			}
		}

		function safeSetText(el, text) {
			if (el) {
				el.textContent = text;
			}
		}

		function formatWidthMm(value) {
			const numericValue = Number(value);
			return Number.isFinite(numericValue) ? `${Math.trunc(numericValue)} mm` : "- mm";
		}

		function setUserDimensionSummaryPending() {
			safeSetText(userDimensionSummary, "目前估算尺寸：讀取 ESP32 中...");
		}

		function renderUserDimensionSummary(headWidth, neckWidth, shoulderWidth) {
			safeSetText(
				userDimensionSummary,
				`目前估算尺寸：頭寬 ${formatWidthMm(headWidth)} ｜ 頸寬 ${formatWidthMm(neckWidth)} ｜ 肩寬 ${formatWidthMm(shoulderWidth)}`
			);
		}

		function updateUserDimensionsFromParsed() {
			const headWidth = Number(parsedData.head_width);
			const neckWidth = Number(parsedData.neck_width);
			const shoulderWidth = Number(parsedData.shoulder_width);
			if (!Number.isFinite(headWidth) || !Number.isFinite(neckWidth) || !Number.isFinite(shoulderWidth)) {
				return;
			}
			if (headWidth <= 0 || neckWidth <= 0 || shoulderWidth <= 0) {
				return;
			}
			renderUserDimensionSummary(headWidth, neckWidth, shoulderWidth);
		}

		function requestSilentDebugSnapshot() {
			suppressSilentDebugResponse = true;
			if (silentDebugSuppressTimer) {
				clearTimeout(silentDebugSuppressTimer);
			}
			silentDebugSuppressTimer = setTimeout(() => {
				suppressSilentDebugResponse = false;
				silentDebugSuppressTimer = null;
			}, 3500);
			sendSilentCommand("DEBUG");
		}

		function setWorkflowState(nextState) {
			workflowState = nextState;
			safeSetText(workflowStateBadge, nextState);
		}

		function applyAnchorBadge(el, done) {
			if (!el) {
				return;
			}
			el.classList.remove('pill-ok', 'pill-pending');
			el.classList.add(done ? 'pill-ok' : 'pill-pending');
			el.textContent = done ? "完成" : "未完成";
		}

		function refreshAnchorBadgeUI() {
			applyAnchorBadge(anchorBshsStatus, anchorDone.BSHS);
			applyAnchorBadge(anchorBlhlStatus, anchorDone.BLHL);
		}

        function clearAnchorDisplay() {
            anchorDone = { BSHS: false, BLHL: false };
            anchorDataByTarget = { BSHS: null, BLHL: null };
            refreshAnchorBadgeUI();
            renderAnchorValue('BSHS'); renderAnchorValue('BLHL');
            if (!classifyStarted) setWorkflowState(WORKFLOW.UNCALIBRATED);
        }

        function renderAnchorValue(target) {
            const data = anchorDataByTarget[target];
            const text = data ? `Monitor ${Number(data.pm).toLocaleString()} ADC\nNeck ${Number(data.pn).toLocaleString()} ADC\nHead ${Number(data.ph).toLocaleString()} ADC\n設定高度：Head ${data.head} cm ／ Neck ${data.neck} cm` : "尚未取得";
            safeSetText(target === 'BSHS' ? anchorBshsValue : anchorBlhlValue, text);
        }

		function enableSideCalibrationControls(enabled) {
			const ids = ['sideHeadInput', 'sideNeckInput', 'sideHeadPlus', 'sideHeadMinus', 'sideNeckPlus', 'sideNeckMinus', 'confirmSideCalibAdjustBtn'];
			ids.forEach(id => {
				const node = document.getElementById(id);
				if (node) {
					node.disabled = !enabled;
				}
			});
		}

		function stopSideStandbyWatch() {
			sideStandbyWatchActive = false;
			sideStandbyConsecutive = 0;
			if (sideStandbyTimer) {
				clearTimeout(sideStandbyTimer);
				sideStandbyTimer = null;
			}
		}

		const monitorState = {
			pressure: { monitor: null, neck: null, head: null },
			height: { targetHead: null, targetNeck: null, currentHead: null, currentNeck: null },
			pressureTime: "", heightTime: "", pressureAt: null, connectedAt: null, stateAt: null
		};
		let invalidIoReport = false;
		const indicators = document.querySelectorAll('.indicator-container .indicator');
		function displayOutputs(fresh) {
			const waiting = monitorState.stateAt == null && (monitorState.connectedAt == null || performance.now() - monitorState.connectedAt < 3500);
			for (const led of indicators) {
				const mode = !serial_ready ? 'offline' : invalidIoReport ? 'invalid' :
					!fresh ? (waiting ? 'waiting' : 'timeout') : led.classList.contains('on') ? 'running' : 'stopped';
				if (led.dataset.state === mode) continue;
				led.dataset.state = mode;
				led.querySelector('small').textContent = {
					offline: '未連線', waiting: '待回報', invalid: '回報異常', timeout: '回報逾時', running: '運作中', stopped: '停止'
				}[mode];
			}
		}
		const pressureTimeoutMs = 3000; // Display only, same as the EXP05 live plot.
		const linkLabels = { offline: "BLE 未連線", connecting: "BLE 連線中", connected: "BLE 已連線",
			stale: "BLE 壓力中斷", disconnected: "BLE 已斷線" };

		function displayLink(state) {
			const status = document.getElementById('bleStatus');
			if (status.dataset.state === state) return;
			status.dataset.state = state;
			status.textContent = linkLabels[state];
		}

		function showLinkStatus(state, note = "") {
			displayLink(state);
			setNodeText(document.getElementById("connectionNote"), note);
			if (state === "connecting") return;
			if (state === "connected") {
				setNodeText(document.getElementById("userFeedback"), "");
				setNodeText(document.getElementById("commandFeedback"), "");
				setUserSetAck("本次連線尚未設定");
				setSyncTimeAck("本次連線尚未同步");
			}
			if (state === "connected" || state === "disconnected") {
				setEspManualUi(false, state === "connected" ? "等待裝置回報" : "已斷線");
				setNodeText(espManualStatus, state === "connected" ? "待回報" : "未連線");
			}
			monitorState.connectedAt = state === "connected" ? performance.now() : null;
			invalidIoReport = false;
			monitorState.pressureAt = monitorState.stateAt = null;
			monitorState.pressureTime = monitorState.heightTime = "";
			for (const values of [monitorState.pressure, monitorState.height]) {
				for (const key of Object.keys(values)) values[key] = null;
			}
			document.getElementById('systemStateDisplay').value = "";
			document.querySelectorAll(".indicator.on").forEach(led => led.classList.remove("on"));
			updateMonitorDisplay();
		}

		function formatPressureValue(value) {
			return Number.isFinite(value) ? value.toFixed(2) : "—";
		}

		function displayHeight(value) {
			return Number.isFinite(value) ? value.toFixed(1) + " cm" : "—";
		}

		function formatHeightMonitorValue(target, current) {
			return `目標 ${displayHeight(target)} / 目前 ${displayHeight(current)}`;
		}

		function refreshMonitorStatus() {
			const now = performance.now();
			const last = monitorState.pressureAt ?? monitorState.connectedAt;
			const stale = serial_ready && last != null && now - last >= pressureTimeoutMs;
			const live = serial_ready && !stale && monitorState.pressureAt != null;
			if (serial_ready) displayLink(stale ? "stale" : "connected");
			const message = live ? "即時更新" : stale ? "資料中斷" : serial_ready ? "等待壓力" : "未連線";
			const historical = !live && (monitorState.pressureAt != null || plotSamples.length > 0);
			chartPanel.classList.toggle("historical", historical);
			chartPanel.dataset.signal = live ? 'live' : stale ? 'stale' : 'idle';
			if (!plotSamples.length) {
				setNodeText(chartPanel.querySelector('.pressure-empty strong'), !serial_ready ? '等待裝置連線' : stale ? '尚未收到壓力資料' : '等待第一筆壓力資料');
				setNodeText(chartPanel.querySelector('.pressure-empty span'), !serial_ready ? '連接 BLE 後，將顯示三個氣囊的即時壓力。' :
					stale ? '請確認裝置連線與壓力回報。' : '收到有效讀值後，線圖會自動更新。');
			}
			setNodeText(document.getElementById('pressureFreshness'), message + (historical ? " · 歷史線圖" : ""));
			setNodeText(document.getElementById('monitorFreshness'), message + (stale && monitorState.pressureTime ? " · 最後讀值 " : " ") + monitorState.pressureTime);
			const ioFresh = serial_ready && monitorState.stateAt != null && now - monitorState.stateAt < 3500;
			displayOutputs(ioFresh);
			const ioLabel = invalidIoReport ? "回報異常" :
				serial_ready && !ioFresh && monitorState.stateAt != null ? "上次狀態" : "裝置狀態";
			setNodeText(document.querySelector('label[for="systemStateDisplay"]'), ioLabel);
			const control = experimentHeightControl?.getDisplayState();
			const h = monitorState.height;
			const confirmed = control?.ready && control.head === h.currentHead && control.neck === h.currentNeck &&
				control.targetHead === h.targetHead && control.targetNeck === h.targetNeck;
			for (const channel of ["Head", "Neck"]) {
				const cell = document.getElementById(channel.toLowerCase() + "HeightState");
				const adjusting = ioFresh && state === 6 && h["current" + channel] !== h["target" + channel];
				const label = !serial_ready ? "未連線" : adjusting ? "調整中" : confirmed ? "已到位" :
					h["current" + channel] == null || h["target" + channel] == null ? "待回報" : "待確認";
				setNodeText(cell, label);
				cell.className = label === "已到位" ? "pill-ok" : adjusting ? "warm" : "";
			}
		}

		function updateMonitorDisplay() {
			updateChartSummary();
			safeSetText(monitorPressureValue, formatPressureValue(monitorState.pressure.monitor));
			safeSetText(neckPressureValue, formatPressureValue(monitorState.pressure.neck));
			safeSetText(headPressureValue, formatPressureValue(monitorState.pressure.head));
			safeSetText(headHeightValue, displayHeight(monitorState.height.currentHead));
			safeSetText(neckHeightValue, displayHeight(monitorState.height.currentNeck));
			safeSetText(document.getElementById('headTargetValue'), displayHeight(monitorState.height.targetHead));
			safeSetText(document.getElementById('neckTargetValue'), displayHeight(monitorState.height.targetNeck));
			safeSetText(monitorUpdateTime, monitorState.heightTime || "—");
			refreshMonitorStatus();
			captureWizardModule?.refreshLiveMetrics();
		}
		updateMonitorDisplay();

		function appendMonitorLog(message) {
			if (!heightPressureLog) {
				return;
			}
			const safeMsg = String(message).replace(/</g, "&lt;").replace(/>/g, "&gt;");
			heightPressureLog.insertAdjacentHTML('beforeend', `${safeMsg}<br>`);
			const scrollControl = document.querySelector('input[name="monitorScrollControl"]:checked')?.value || "auto";
			if (scrollControl === "auto") {
				heightPressureLog.scrollTop = heightPressureLog.scrollHeight;
			}
		}

		function updatePressureMonitor(values) {
			monitorState.pressureAt = performance.now();
			monitorState.pressureTime = new Date().toLocaleTimeString();
			monitorState.pressure.monitor = values[0];
			monitorState.pressure.neck = values[1];
			monitorState.pressure.head = values[2];
			updateMonitorDisplay();
			appendMonitorLog(
				`${new Date().toLocaleTimeString()} 壓力 Monitor=${formatPressureValue(values[0])} Neck=${formatPressureValue(values[1])} Head=${formatPressureValue(values[2])}`
			);
		}

		function updateHeightMonitorFromValues(source, targetHead, targetNeck, currentHead, currentNeck) {
			if (!serial_ready) return;
			if (![targetHead, targetNeck, currentHead, currentNeck].some(v => v != null && v !== '' && Number.isFinite(Number(v)))) return;
			monitorState.heightTime = new Date().toLocaleTimeString();
			if (targetHead != null && targetHead !== '' && Number.isFinite(Number(targetHead))) {
				monitorState.height.targetHead = Number(targetHead);
			}
			if (targetNeck != null && targetNeck !== '' && Number.isFinite(Number(targetNeck))) {
				monitorState.height.targetNeck = Number(targetNeck);
			}
			if (currentHead != null && currentHead !== '' && Number.isFinite(Number(currentHead))) {
				monitorState.height.currentHead = Number(currentHead);
			}
			if (currentNeck != null && currentNeck !== '' && Number.isFinite(Number(currentNeck))) {
				monitorState.height.currentNeck = Number(currentNeck);
			}
			updateMonitorDisplay();
			appendMonitorLog(
				`${new Date().toLocaleTimeString()} 高度 ${source} Head=${formatHeightMonitorValue(monitorState.height.targetHead, monitorState.height.currentHead)} Neck=${formatHeightMonitorValue(monitorState.height.targetNeck, monitorState.height.currentNeck)}`
			);
		}

		function createCaptureWizardModule() {
			const POSE_ORDER = ["BSHS", "BSHL", "BLHLB", "BLHLC", "BLHL"];
			const TOTAL_REPEATS = 5;
			const DEFAULT_CAPTURE_TOTAL = 26;
			const CAPTURE_FILE_EXTENSION = "svg";
			const CAPTURE_SAFE_FONT_STACK = '-apple-system, BlinkMacSystemFont, "PingFang TC", "Microsoft JhengHei", sans-serif';
			const state = {
				folderHandle: null,
				folderDisplayPath: "",
				subjectId: "",
				aplPose: "",
				steps: [],
				currentStepIndex: 0,
				lastCompletedStepIndex: -1,
				lastSavedFileName: "",
				retakeStepIndex: null,
				configCollapsed: false
			};
			const dom = {};
			const supportsFileSystemAccess = typeof window.showDirectoryPicker === "function";

			function cacheDom() {
				dom.subjectSelect = document.getElementById('captureSubjectSelect');
				dom.aplSelect = document.getElementById('captureAplSelect');
				dom.folderBtn = document.getElementById('captureFolderBtn');
				dom.folderPath = document.getElementById('captureFolderPath');
				dom.configBody = document.getElementById('captureConfigBody');
				dom.configSummary = document.getElementById('captureConfigSummary');
				dom.configEditBtn = document.getElementById('captureConfigEditBtn');
				dom.summarySubject = document.getElementById('captureSummarySubject');
				dom.summaryApl = document.getElementById('captureSummaryApl');
				dom.summaryFolder = document.getElementById('captureSummaryFolder');
				dom.statusBanner = document.getElementById('captureStatusBanner');
				dom.statusBannerText = document.getElementById('captureStatusBannerText');
				dom.buildRunBtn = document.getElementById('captureBuildRunBtn');
				dom.shotBtn = document.getElementById('captureShotBtn');
				dom.progress = document.getElementById('captureProgress');
				dom.progressBarFill = document.getElementById('captureProgressBarFill');
				dom.currentLabel = document.getElementById('captureCurrentLabel');
				dom.scoreSelect = document.getElementById('captureScoreSelect');
				dom.stepButtons = document.getElementById('captureStepButtons');
				dom.retakeBtn = document.getElementById('captureRetakeBtn');
				dom.lastFile = document.getElementById('captureLastFile');
				dom.ack = document.getElementById('captureAck');
				dom.preview = document.getElementById('capturePreview');
				dom.previewSubject = document.getElementById('capturePreviewSubject');
				dom.previewApl = document.getElementById('capturePreviewApl');
				dom.previewShotPose = document.getElementById('capturePreviewShotPose');
				dom.previewScore = document.getElementById('capturePreviewScore');
				dom.previewMonitorPressure = document.getElementById('capturePreviewMonitorPressure');
				dom.previewNeckPressure = document.getElementById('capturePreviewNeckPressure');
				dom.previewHeadPressure = document.getElementById('capturePreviewHeadPressure');
				dom.previewHeadTarget = document.getElementById('capturePreviewHeadTarget');
				dom.previewHeadCurrent = document.getElementById('capturePreviewHeadCurrent');
				dom.previewNeckTarget = document.getElementById('capturePreviewNeckTarget');
				dom.previewNeckCurrent = document.getElementById('capturePreviewNeckCurrent');
				dom.previewUpdateTime = document.getElementById('capturePreviewUpdateTime');
			}

			function setAck(message, status = "") {
				if (!dom.ack) {
					return;
				}
				dom.ack.textContent = `操作狀態：${message}`;
				dom.ack.classList.remove('pending', 'ok', 'error');
				if (status) {
					dom.ack.classList.add(status);
				}
			}

			function setNodeText(node, text) {
				if (node) {
					node.textContent = text;
				}
			}

			function populateSelects() {
				if (dom.subjectSelect && dom.subjectSelect.options.length <= 1) {
					for (let index = 1; index <= 500; index += 1) {
						const option = document.createElement('option');
						option.value = `S${String(index).padStart(2, '0')}`;
						option.textContent = option.value;
						dom.subjectSelect.appendChild(option);
					}
				}

				if (dom.scoreSelect && dom.scoreSelect.options.length <= 1) {
					for (let score = 0; score <= 10; score += 1) {
						const option = document.createElement('option');
						option.value = String(score);
						option.textContent = String(score);
						dom.scoreSelect.appendChild(option);
					}
				}
			}

			function getCompletedCount() {
				return Math.max(0, state.lastCompletedStepIndex + 1);
			}

			function getInteractiveStep() {
				if (Number.isInteger(state.retakeStepIndex)) {
					return state.steps[state.retakeStepIndex] || null;
				}
				if (state.currentStepIndex >= 0 && state.currentStepIndex < state.steps.length) {
					return state.steps[state.currentStepIndex];
				}
				return null;
			}

			function getCurrentLabelText() {
				const step = getInteractiveStep();
				const totalSteps = state.steps.length || DEFAULT_CAPTURE_TOTAL;
				if (step) {
					if (Number.isInteger(state.retakeStepIndex)) {
						return `重拍 R${step.repeatId} · 第 ${step.index} 張 / 共 ${totalSteps} 張`;
					}
					return `R${step.repeatId} · 第 ${step.index} 張 / 共 ${totalSteps} 張`;
				}
				if (state.steps.length && getCompletedCount() === state.steps.length) {
					return `R${state.steps[state.steps.length - 1]?.repeatId || TOTAL_REPEATS} · 第 ${state.steps.length} 張 / 共 ${state.steps.length} 張`;
				}
				return "尚未建立截圖流程";
			}

			function getStepScoreText(step) {
				if (!step) {
					return "-";
				}
				if (step.scoreMode === "fixed10") {
					return "10";
				}
				if (step.scoreMode === "blank") {
					return "";
				}
				return step.score || "-";
			}

			function getStepDisplayName(step) {
				if (!step) {
					return "-";
				}
				if (step.kind === "UNLOAD") {
					return "UNLOAD";
				}
				return `${step.kind}-${step.actualPose || "-"}`;
			}

			function getStepTitleText(step) {
				if (!step) {
					return "-";
				}
				return `R${step.repeatId} ${getStepDisplayName(step)}`;
			}

			function getStepDetailText(step) {
				if (!step) {
					return "尚未建立截圖流程";
				}
				const totalSteps = state.steps.length || DEFAULT_CAPTURE_TOTAL;
				return `第 ${step.index} 張 / 共 ${totalSteps} 張`;
			}


			function isStepReadyToCapture(step) {
				if (!step) {
					return false;
				}
				if (step.scoreMode !== "manual") {
					return true;
				}
				return step.score !== "";
			}

			function updateFolderUi() {
				const folderName = state.folderDisplayPath || "選擇資料夾";
				setNodeText(dom.folderPath, `${folderName}`);
				setNodeText(dom.summaryFolder, state.folderDisplayPath || "-");
				if (dom.folderBtn) {
					dom.folderBtn.disabled = !supportsFileSystemAccess;
					dom.folderBtn.title = state.folderDisplayPath || "選擇資料夾";
				}
			}

			function updateConfigUi() {
				setNodeText(dom.summarySubject, state.subjectId || "-");
				setNodeText(dom.summaryApl, state.aplPose || "-");
				if (dom.configBody) {
					dom.configBody.classList.toggle('is-collapsed', state.configCollapsed);
				}
				if (dom.configSummary) {
					dom.configSummary.classList.toggle('is-collapsed', !state.configCollapsed);
				}
			}

			function updateProgressUi() {
				const completedCount = getCompletedCount();
				const totalSteps = state.steps.length || DEFAULT_CAPTURE_TOTAL;
				const progressRatio = totalSteps ? Math.min(1, completedCount / totalSteps) : 0;
				setNodeText(dom.progress, `${completedCount} / ${totalSteps}`);
				setNodeText(dom.currentLabel, getCurrentLabelText());
				setNodeText(dom.lastFile, state.lastSavedFileName || "-");
				if (dom.progressBarFill) {
					dom.progressBarFill.style.width = `${progressRatio * 100}%`;
				}
			}

			function updateScoreUi() {
				const step = getInteractiveStep();
				if (!dom.scoreSelect) {
					return;
				}
				if (!step) {
					dom.scoreSelect.value = "";
					dom.scoreSelect.disabled = true;
					return;
				}
				if (step.scoreMode === "fixed10") {
					dom.scoreSelect.value = "10";
					dom.scoreSelect.disabled = true;
					return;
				}
				if (step.scoreMode === "blank") {
					dom.scoreSelect.value = "";
					dom.scoreSelect.disabled = true;
					return;
				}
				dom.scoreSelect.disabled = false;
				dom.scoreSelect.value = step.score || "";
			}

			function refreshLiveMetrics() {
				const { height, pressure } = monitorState;
				setNodeText(dom.previewMonitorPressure, formatPressureValue(pressure.monitor));
				setNodeText(dom.previewNeckPressure, formatPressureValue(pressure.neck));
				setNodeText(dom.previewHeadPressure, formatPressureValue(pressure.head));
				setNodeText(dom.previewHeadTarget, displayHeight(height.targetHead));
				setNodeText(dom.previewHeadCurrent, displayHeight(height.currentHead));
				setNodeText(dom.previewNeckTarget, displayHeight(height.targetNeck));
				setNodeText(dom.previewNeckCurrent, displayHeight(height.currentNeck));
				setNodeText(dom.previewUpdateTime, monitorState.pressureTime || "—");
			}

			function updatePreviewMeta() {
				const step = getInteractiveStep();
				setNodeText(dom.previewSubject, state.subjectId || "-");
				setNodeText(dom.previewApl, state.aplPose || "-");
				if (state.steps.length && getCompletedCount() === state.steps.length) {
					setNodeText(dom.previewShotPose, "完成");
				} else {
					setNodeText(dom.previewShotPose, state.steps.length ? getStepDisplayName(step) : "-");
				}
				setNodeText(dom.previewScore, getStepScoreText(step));
				setNodeText(dom.currentLabel, getCurrentLabelText());
			}

			function updateStatusBanner() {
				if (!dom.statusBanner || !dom.statusBannerText) {
					return;
				}

				let className = "pending";
				let message = "請先選擇資料夾";

				if (!supportsFileSystemAccess) {
					className = "error";
					message = "目前瀏覽器不支援資料夾寫入功能，請改用 Chromium 系瀏覽器";
				} else if (!state.folderHandle) {
					className = "pending";
					message = "請先選擇資料夾";
				} else if (!state.subjectId) {
					className = "info";
					message = "請選擇受試者";
				} else if (!state.aplPose) {
					className = "info";
					message = "請選擇姿勢";
				} else if (!state.steps.length) {
					className = "info";
					message = "請按「開始」";
				} else if (getInteractiveStep()?.scoreMode === "manual" && !getInteractiveStep()?.score) {
					className = "info";
					message = "請先選舒適度評分，再按立即截圖";
				} else if (getCompletedCount() >= state.steps.length) {
					className = "ok";
					message = "本輪截圖已完成";
				} else {
					className = "ok";
					message = "請依照系統提示完成拍攝";
				}

				dom.statusBanner.classList.remove('pending', 'info', 'ok', 'error');
				dom.statusBanner.classList.add(className);
				setNodeText(dom.statusBannerText, message);
			}

			function updateBuildButtonState() {
				if (!dom.buildRunBtn) {
					return;
				}
				dom.buildRunBtn.disabled = !supportsFileSystemAccess || !state.folderHandle || !state.subjectId || !state.aplPose;
			}

			function updateShotButtonState() {
				if (!dom.shotBtn) {
					return;
				}
				const step = getInteractiveStep();
				const hasRunnableStep = !!step && !!state.folderHandle && state.steps.length > 0;
				dom.shotBtn.disabled = !hasRunnableStep || !isStepReadyToCapture(step);
				dom.shotBtn.textContent = Number.isInteger(state.retakeStepIndex) ? "重拍這一張" : "立即截圖";
			}

			function updateRetakeButtonState() {
				if (!dom.retakeBtn) {
					return;
				}
				const canRetake = !!state.steps.length && state.lastCompletedStepIndex >= 0;
				dom.retakeBtn.hidden = !canRetake;
				dom.retakeBtn.disabled = !canRetake;
				dom.retakeBtn.textContent = Number.isInteger(state.retakeStepIndex) ? "取消重拍上一張" : "重拍上一張";
			}

			function resetRunState(message = "", status = "") {
				state.steps = [];
				state.currentStepIndex = 0;
				state.lastCompletedStepIndex = -1;
				state.lastSavedFileName = "";
				state.retakeStepIndex = null;
				state.configCollapsed = false;
				if (message) {
					setAck(message, status);
				}
				updateUi();
			}

			function buildSteps() {
				const steps = [];
				const appendStep = (kind, actualPose, scoreMode, repeatId) => {
					const index = steps.length + 1;
					const displayIndex = String(index).padStart(2, '0');
					const actionLabel = kind === "UNLOAD" ? "UNLOAD" : `${kind}-${actualPose}`;
					steps.push({
						index,
						repeatId,
						label: `${displayIndex} ${actionLabel}`,
						kind,
						actualPose,
						fileName: `${state.subjectId}_APL-${state.aplPose}_${actionLabel}_R${repeatId}_${displayIndex}.${CAPTURE_FILE_EXTENSION}`,
						scoreMode,
						score: scoreMode === "fixed10" ? "10" : ""
					});
				};

				appendStep("LOAD", state.aplPose, "fixed10", 1);
				appendStep("UNLOAD", null, "blank", 1);
				POSE_ORDER.filter(pose => pose !== state.aplPose).forEach(pose => appendStep("ACT", pose, "manual", 1));

				for (let repeatId = 2; repeatId <= TOTAL_REPEATS; repeatId += 1) {
					POSE_ORDER.forEach(pose => appendStep("ACT", pose, "manual", repeatId));
				}

				return steps;
			}

			function renderStepButtons() {
				if (!dom.stepButtons) {
					return;
				}
				dom.stepButtons.innerHTML = "";
				if (!state.steps.length) {
					return;
				}

				const activeIndex = Number.isInteger(state.retakeStepIndex) ? state.retakeStepIndex : state.currentStepIndex;
				const hasActiveStep = Number.isInteger(state.retakeStepIndex) || state.currentStepIndex < state.steps.length;

				state.steps.forEach((step, index) => {
					const button = document.createElement('div');
					button.className = 'capture-step-btn';
					const stepTitle = getStepTitleText(step);
					const stepDetail = getStepDetailText(step);

					const isDone = index < state.currentStepIndex;
					const isActive = hasActiveStep && index === activeIndex;
					const mark = isDone ? "☑" : "☐";

					button.innerHTML = `
						<span class="capture-step-mark">${mark}</span>
						<span class="capture-step-copy">
							<strong>${stepTitle}</strong>
							<small>${stepDetail}</small>
						</span>
					`;

					button.classList.add(isActive ? 'capture-step-active' : isDone ? 'capture-step-done' : 'capture-step-disabled');
					dom.stepButtons.appendChild(button);
				});

				if (hasActiveStep) {
					const activeStepNode = dom.stepButtons.querySelector('.capture-step-active');
					activeStepNode?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
				}
			}

			function triggerActiveCapture() {
				const activeIndex = Number.isInteger(state.retakeStepIndex) ? state.retakeStepIndex : state.currentStepIndex;
				if (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= state.steps.length) {
					setAck("目前沒有可截圖的步驟", "pending");
					return;
				}
				captureStep(activeIndex, { retake: Number.isInteger(state.retakeStepIndex) });
			}

			function updateUi() {
				updateConfigUi();
				updateFolderUi();
				updateStatusBanner();
				updateBuildButtonState();
				updateShotButtonState();
				updateScoreUi();
				updateProgressUi();
				updateRetakeButtonState();
				renderStepButtons();
				updatePreviewMeta();
				refreshLiveMetrics();
			}

			function syncSelectionState() {
				const nextSubjectId = dom.subjectSelect?.value || "";
				const nextAplPose = dom.aplSelect?.value || "";
				const runChanged = state.steps.length > 0 && (state.subjectId !== nextSubjectId || state.aplPose !== nextAplPose);
				state.subjectId = nextSubjectId;
				state.aplPose = nextAplPose;
				if (runChanged) {
					resetRunState("受試者編號或實驗姿勢已變更，目前資料夾會繼續沿用，請重新開始本輪截圖", "pending");
					return;
				}
				updateUi();
			}

			async function selectFolder() {
				if (!supportsFileSystemAccess) {
					setAck("瀏覽器不支援 File System Access API，請改用 Chromium 系瀏覽器", "error");
					return;
				}
				try {
					const handle = await window.showDirectoryPicker();
					state.folderHandle = handle;
					state.folderDisplayPath = handle?.name || "已選擇資料夾";
					setAck(`已選好儲存資料夾：${state.folderDisplayPath}，後續每一輪都會沿用這個位置`, "ok");
					updateUi();
				} catch (error) {
					if (error?.name === "AbortError") {
						if (state.folderHandle) {
							setAck(`取消重新選擇，沿用目前儲存位置：${state.folderDisplayPath}`, "pending");
						} else {
							setAck("已取消資料夾選擇，尚未設定儲存位置", "pending");
						}
						return;
					}
					setAck(`資料夾選擇失敗：${error.message}`, "error");
				}
			}

			function buildRun() {
				if (!supportsFileSystemAccess) {
					setAck("瀏覽器不支援 File System Access API，請改用 Chromium 系瀏覽器", "error");
					return;
				}
				if (!state.subjectId || !state.aplPose) {
					setAck("請先選擇受試者編號與實驗姿勢", "error");
					return;
				}
				if (!state.folderHandle) {
					setAck("請先選擇儲存資料夾後再建立流程", "error");
					return;
				}

				state.steps = buildSteps();
				state.currentStepIndex = 0;
				state.lastCompletedStepIndex = -1;
				state.lastSavedFileName = "";
				state.retakeStepIndex = null;
				state.configCollapsed = true;
				setAck(`已開始 ${state.subjectId} / ${state.aplPose} 的本輪截圖，共 ${state.steps.length} 張，請依照右側提示拍攝`, "ok");
				updateUi();
			}

			function handleScoreChange() {
				const step = getInteractiveStep();
				if (step && step.scoreMode === "manual") {
					step.score = dom.scoreSelect?.value || "";
					if (!step.score) {
						setAck("ACT 步驟需要先選舒適度評分 0 到 10 才能截圖", "pending");
					}
				}
				updateUi();
			}

			function toggleRetakeMode() {
				if (!state.steps.length || state.lastCompletedStepIndex < 0) {
					setAck("目前沒有可重拍的上一張", "pending");
					return;
				}
				if (Number.isInteger(state.retakeStepIndex)) {
					state.retakeStepIndex = null;
					setAck("已取消重拍模式", "pending");
					updateUi();
					return;
				}
				state.retakeStepIndex = state.lastCompletedStepIndex;
				setAck(`重拍模式：${state.steps[state.retakeStepIndex].label}，存檔時會覆蓋上一張同名檔案`, "pending");
				updateUi();
			}

			async function ensureFolderPermission() {
				if (!state.folderHandle) {
					return false;
				}
				const options = { mode: 'readwrite' };
				if (typeof state.folderHandle.queryPermission !== "function" || typeof state.folderHandle.requestPermission !== "function") {
					return true;
				}
				const currentPermission = await state.folderHandle.queryPermission(options);
				if (currentPermission === 'granted') {
					return true;
				}
				return (await state.folderHandle.requestPermission(options)) === 'granted';
			}

			async function fileExists(fileName) {
				try {
					await state.folderHandle.getFileHandle(fileName);
					return true;
				} catch (error) {
					if (error?.name === 'NotFoundError') {
						return false;
					}
					throw error;
				}
			}

			function inlineComputedStyles(sourceNode, targetNode) {
				if (!(sourceNode instanceof Element) || !(targetNode instanceof Element)) {
					return;
				}
				const computedStyle = window.getComputedStyle(sourceNode);
				const cssPairs = Array.from(computedStyle).map(name => {
					if (name === 'font-family') {
						return `${name}:${CAPTURE_SAFE_FONT_STACK};`;
					}
					if (name === 'text-shadow' || name === 'filter' || name === 'backdrop-filter') {
						return `${name}:none;`;
					}
					return `${name}:${computedStyle.getPropertyValue(name)};`;
				});
				cssPairs.push(`font-family:${CAPTURE_SAFE_FONT_STACK};`);
				targetNode.setAttribute('style', cssPairs.join(''));

				const sourceChildren = Array.from(sourceNode.children);
				const targetChildren = Array.from(targetNode.children);
				sourceChildren.forEach((child, index) => {
					inlineComputedStyles(child, targetChildren[index]);
				});
			}

			function waitForNextFrame() {
				return new Promise(resolve => {
					requestAnimationFrame(() => resolve());
				});
			}

			function buildPreviewSvgBlob() {
				if (!dom.preview) {
					throw new Error("找不到截圖預覽框");
				}
				const rect = dom.preview.getBoundingClientRect();
				const width = Math.max(1, Math.ceil(rect.width));
				const height = Math.max(1, Math.ceil(rect.height));
				const clone = dom.preview.cloneNode(true);
				inlineComputedStyles(dom.preview, clone);
				clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');

				const serialized = new XMLSerializer().serializeToString(clone);
				const svg = `
					<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
						<foreignObject width="100%" height="100%">${serialized}</foreignObject>
					</svg>
				`;
				return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
			}

			async function capturePreviewAsBlob() {
				return buildPreviewSvgBlob();
			}

			async function saveStepFile(step) {
				if (!(await ensureFolderPermission())) {
					throw new Error("尚未取得資料夾寫入權限");
				}
				const exists = await fileExists(step.fileName);
				if (exists && !window.confirm(`檔名已存在，是否覆蓋？\n${step.fileName}`)) {
					return { cancelled: true };
				}

				await waitForNextFrame();
				const captureBlob = await capturePreviewAsBlob();
				const fileHandle = await state.folderHandle.getFileHandle(step.fileName, { create: true });
				const writable = await fileHandle.createWritable();
				await writable.write(captureBlob);
				await writable.close();
				return { cancelled: false };
			}

			async function captureStep(stepIndex, { retake = false } = {}) {
				const step = state.steps[stepIndex];
				if (!step) {
					setAck("找不到目前要拍的步驟，請重新建立流程", "error");
					return;
				}
				if (!state.folderHandle) {
					setAck("請先選擇儲存資料夾", "error");
					return;
				}
				if (retake) {
					if (state.retakeStepIndex !== stepIndex) {
						setAck("目前只允許重拍上一張", "error");
						return;
					}
				} else if (stepIndex !== state.currentStepIndex) {
					setAck("目前只能拍下一張應拍的步驟", "error");
					return;
				}
				if (step.scoreMode === "manual") {
					step.score = dom.scoreSelect?.value || "";
					if (!step.score) {
						setAck("ACT 步驟需要先選舒適度評分 0 到 10 才能截圖", "error");
						updateUi();
						return;
					}
				}

				try {
					setAck(`正在儲存圖片：${step.fileName}`, "pending");
					const result = await saveStepFile(step);
					if (result.cancelled) {
						setAck("已取消覆蓋，步驟維持不變", "pending");
						return;
					}

					state.lastSavedFileName = step.fileName;
					if (retake) {
						state.retakeStepIndex = null;
						setAck(`已覆蓋上一張：${step.fileName}`, "ok");
					} else {
						state.lastCompletedStepIndex = stepIndex;
						state.currentStepIndex = Math.min(stepIndex + 1, state.steps.length);
						if (state.currentStepIndex >= state.steps.length) {
							setAck(`本輪 ${state.steps.length} 張已完成：${step.fileName}`, "ok");
						} else if (state.steps[state.currentStepIndex]?.scoreMode === "manual" && !state.steps[state.currentStepIndex]?.score) {
							setAck(`已儲存 ${step.fileName}，請先選舒適度評分，再拍下一張`, "pending");
						} else {
							setAck(`已儲存 ${step.fileName}，請繼續下一張`, "ok");
						}
					}
				} catch (error) {
					setAck(`截圖失敗：${error.message}`, "error");
				}
				updateUi();
			}

			function init() {
				cacheDom();
				populateSelects();

				dom.subjectSelect?.addEventListener('change', syncSelectionState);
				dom.aplSelect?.addEventListener('change', syncSelectionState);
				dom.folderBtn?.addEventListener('click', selectFolder);
				dom.buildRunBtn?.addEventListener('click', buildRun);
				dom.shotBtn?.addEventListener('click', triggerActiveCapture);
				dom.scoreSelect?.addEventListener('change', handleScoreChange);
				dom.retakeBtn?.addEventListener('click', toggleRetakeMode);
				dom.configEditBtn?.addEventListener('click', function () {
					state.configCollapsed = false;
					updateUi();
				});

				if (!supportsFileSystemAccess) {
					setAck("瀏覽器不支援 File System Access API，請改用 Chromium 系瀏覽器", "error");
				} else {
					setAck("請先選擇儲存資料夾。選好一次後會沿用目前位置，再設定受試者編號與實驗姿勢。", "pending");
				}

				syncSelectionState();
				updateUi();
			}

			return {
				init,
				refreshLiveMetrics
			};
		}

		function updateHeightMonitorFromParsed(source, report) {
			updateHeightMonitorFromValues(
				source,
				report.headNumber,
				report.neckNumber,
				report.currentHeadNumber,
				report.currentNeckNumber
			);
		}

		function clearClassifyStartRetry() {
			if (classifyStartRetryTimer) {
				clearTimeout(classifyStartRetryTimer);
				classifyStartRetryTimer = null;
			}
		}

		function resetAutoControlStartState(message = "已停止") {
            clearClassifyStartRetry();
            classifyStarted = false;
            classifyStartRequested = false;
            classifyStartAttempts = 0;
            predEnabled = false;
            poseModelPanel.reset(message);
        }

		function requestClassifyStart() {
			// A late acknowledgement/retry must not restart AUTO after experiment preparation.
			if (controlMode !== CONTROL_MODE.AUTO || (typeof experimentHeightControl !== 'undefined' && experimentHeightControl?.getState().busy)) return;
			if (!anchorDone.BSHS || !anchorDone.BLHL || classifyStarted || classifyStartRequested) {
				return;
			}
			if (classifyStartAttempts >= AUTO_START_MAX_ATTEMPTS) {
				serial_message("CLASSIFY,START 啟動失敗，請確認 BSHS 與 BLHL 校正基準是否都存在。", "red");
				return;
			}

			classifyStartRequested = true;
			classifyStartAttempts += 1;
			if (classifyStartAttempts === 1) {
				sendCommand("MODE,NORM");
			}
			sendCommand("CLASSIFY,START");
			clearClassifyStartRetry();
			classifyStartRetryTimer = setTimeout(() => {
				if (!classifyStarted && classifyStartRequested) {
					classifyStartRequested = false;
					if (classifyStartAttempts < AUTO_START_MAX_ATTEMPTS) {
						serial_message(`CLASSIFY,START 未收到 OK，重試 ${classifyStartAttempts + 1}/${AUTO_START_MAX_ATTEMPTS}。`, "orange");
						requestClassifyStart();
					} else {
						serial_message("CLASSIFY,START 未收到 OK，姿勢辨識未確認啟動。", "red");
					}
				}
			}, AUTO_START_RETRY_MS);
		}

		function maybeStartClassification() {
			if (controlMode !== CONTROL_MODE.AUTO || predEnabled || legacyEnabled) {
				return;
			}
			if (!anchorDone.BSHS || !anchorDone.BLHL) {
				return;
			}
			requestClassifyStart();
		}

			function parseProtocolMessage(dataString, receipt = null) {
				const parts = dataString.split(',').map(v => v.trim());
                if (parts[0] !== 'EXP02' && typeof experimentHubModule !== 'undefined') experimentHubModule?.receiveLine?.(dataString, receipt);
				if (parts.length < 2) {
					return;
				}
				if (parts[0] === 'EXP02') {
					experimentHubModule?.receiveLine?.(dataString, receipt);
					return;
				}

				if (parts[0] === "USER") {
					if (parts[1] === "OK") {
						setUserSetAck(`已設定 (${formatAckTime()})`, "ok");
						requestSilentDebugSnapshot();
						clearAnchorDisplay();
						resetAutoControlStartState("使用者資料已更新，等待校正與新結果");
						setWorkflowState(WORKFLOW.UNCALIBRATED);
						sendSilentCommand("ANCHOR,GET,BSHS");
						sendSilentCommand("ANCHOR,GET,BLHL");
					} else if (parts[1] === "ERR") {
						setUserSetAck(`ESP32 回覆失敗：${parts.slice(2).join(',') || "BAD_COMMAND"}`, "error");
					}
					return;
				}

            if (parts[0] === "FEATURE") {
                if (parts[1] === "STATUS") {
                    const predIndex = parts.indexOf("PRED"), legacyIndex = parts.indexOf("LEGACY"), poseIndex = parts.indexOf("POSE");
                    if (predIndex < 0 || legacyIndex < 0 || poseIndex < 0) return;
                    predEnabled = parts[predIndex + 1] === "1";
                    legacyEnabled = parts[legacyIndex + 1] === "1";
                    if (predEnabled || legacyEnabled) {
                        setModeAck("裝置的舊自動控制尚未關閉，請重新按開始辨識。", "error");
                    } else if (parts[poseIndex + 1] === "0") {
                        resetAutoControlStartState("辨識功能已停用");
                        setModeUi(CONTROL_MODE.MANUAL);
                        setModeAck("裝置辨識功能已停用", "error");
                    } else if (requestedControlMode === CONTROL_MODE.AUTO) {
                        setModeAck(classifyStarted ? `辨識中 (${formatAckTime()})` : "辨識功能已就緒，等待兩組校正基準與啟動確認", classifyStarted ? "ok" : "pending");
                        maybeStartClassification();
                    } else if (!classifyStarted) setModeAck(`辨識已停止 (${formatAckTime()})`, "ok");
                }
                if (parts[1] === "ERR") setModeAck(`ESP32 回覆失敗：${parts.slice(2).join(',') || 'BAD_COMMAND'}`, "error");
                return;
            }

			if (parts[0] === "HEIGHT_SET" || parts[0] === "HEIGHT_LIMIT") {
				const headIndex = parts.indexOf(parts[0] === "HEIGHT_SET" ? "HEAD" : "HEAD_APPLIED");
				const neckIndex = parts.indexOf(parts[0] === "HEIGHT_SET" ? "NECK" : "NECK_APPLIED");
				let targetHead = null;
				let targetNeck = null;
				const preserveCalibrationInputs = typeof experimentHeightControl !== 'undefined' && experimentHeightControl?.ownsHeightReply();
				if (headIndex !== -1 && parts[headIndex + 1]) {
					targetHead = parts[headIndex + 1];
					if (!preserveCalibrationInputs) [numberInput1, numberInput3].forEach(input => setHeightInputValue(input, parts[headIndex + 1], "HEAD"));
					if (!preserveCalibrationInputs) ['supineHeadInput', 'sideHeadInput'].forEach(id => setHeightInputValue(document.getElementById(id), parts[headIndex + 1], "HEAD"));
				}
				if (neckIndex !== -1 && parts[neckIndex + 1]) {
					targetNeck = parts[neckIndex + 1];
					if (!preserveCalibrationInputs) [numberInput2, numberInput4].forEach(input => setHeightInputValue(input, parts[neckIndex + 1], "NECK"));
					if (!preserveCalibrationInputs) ['supineNeckInput', 'sideNeckInput'].forEach(id => setHeightInputValue(document.getElementById(id), parts[neckIndex + 1], "NECK"));
				}
				updateHeightMonitorFromValues(parts[0], targetHead, targetNeck, null, null);
				serial_message(`高度限制：頭部 ${HEIGHT_LIMITS.HEAD.min.toFixed(1)}-${HEIGHT_LIMITS.HEAD.max.toFixed(1)} cm，頸部 ${HEIGHT_LIMITS.NECK.min.toFixed(1)}-${HEIGHT_LIMITS.NECK.max.toFixed(1)} cm，步進 ${HEIGHT_STEP.toFixed(1)} cm。`, "blue");
				return;
			}

			if (parts[0] === "MANUAL") {
				if (parts[1] === "OK") {
					const action = parts[2] || "";
					if (action === "STARTUP") {
						setEspManualUi(false, `已回開機流程 Head=${parts[3] || "-"} Neck=${parts[4] || "-"} (${formatAckTime()})`, "ok");
						if (parts[3] && parts[4]) {
							updateHeightMonitorFromValues("MANUAL_STARTUP", parts[3], parts[4], null, null);
						}
					} else {
						const label = parts.slice(2).join(",") || "ENTER";
						setEspManualUi(true, `ESP32 已確認 ${label} (${formatAckTime()})`, "ok");
					}
				} else if (parts[1] === "ERR") {
					setEspManualUi(true, `ESP32 回覆失敗：${parts.slice(2).join(",") || "BAD_COMMAND"}`, "error");
				} else if (parts[1] === "DONE" && parts[2] === "FILL" && parts[3] === "NECK") {
					setEspManualUi(true, `Neck 定時充氣已停止（${parts[4]} ms）`, "ok");
				} else if (parts[1] === "IGNORED") {
					setEspManualUi(true, `ESP32 Manual 忽略指令：${parts.slice(2).join(",")}`, "error");
				}
				return;
			}

			if (parts[0] === "ANCHOR") {
				if (parts[1] === "STATUS" && parts.length >= 4) {
					safeSetText(anchorStateValue, parts[2]);
					safeSetText(anchorTargetValue, parts[3]);
					return;
				}

				if (parts[1] === "OK") {
					if (parts[2] === "START" && parts.length >= 4) {
						anchorPollingTarget = parts[3];
						if (parts[3] === "BSHS" || parts[3] === "BLHL") {
							resetAutoControlStartState();
							anchorDone[parts[3]] = false;
							anchorDataByTarget[parts[3]] = null;
							renderAnchorValue(parts[3]);
							refreshAnchorBadgeUI();
						}
						return;
					}
					if ((parts[2] === "BSHS" || parts[2] === "BLHL") && parts.length === 8 && parts.slice(3).every(v => v !== "" && Number.isFinite(Number(v)))) {
						const target = parts[2];
						anchorDone[target] = true;
						anchorDataByTarget[target] = {
							pm: parts[3],
							pn: parts[4],
							ph: parts[5],
							head: parts[6],
							neck: parts[7]
						};
						renderAnchorValue(target);
						refreshAnchorBadgeUI();

						if (pendingAnchorTarget === target) {
							pendingAnchorTarget = null;
							const hint = document.getElementById(target === "BSHS" ? 'supineCalibHint' : 'sideCalibHint');
							if (hint) {
								hint.textContent = `${target} 校正成功。`;
							}
							if (target === "BLHL") {
								stopSideStandbyWatch();
								enableSideCalibrationControls(true);
							}
							const menu = document.getElementById('calibMenuScreen');
							const supine = document.getElementById('supineCalibScreen');
							const side = document.getElementById('sideCalibScreen');
							if (menu && supine && side) {
								menu.style.display = 'block';
								supine.style.display = 'none';
								side.style.display = 'none';
							}
						}

						maybeStartClassification();
						if (!classifyStarted) setWorkflowState(anchorDone.BSHS && anchorDone.BLHL ? WORKFLOW.READY : WORKFLOW.UNCALIBRATED);
						return;
					}
					if (parts[2] === "CLEAR") {
						anchorDone = { BSHS: false, BLHL: false };
						anchorDataByTarget = { BSHS: null, BLHL: null };
						resetAutoControlStartState();
						refreshAnchorBadgeUI();
						safeSetText(anchorBshsValue, "尚未取得");
						safeSetText(anchorBlhlValue, "尚未取得");
						setWorkflowState(WORKFLOW.UNCALIBRATED);
					}
					return;
				}

				if (parts[1] === "ERR" && parts[2] === "TIMEOUT" && pendingAnchorTarget) {
					const hint = document.getElementById(pendingAnchorTarget === "BSHS" ? 'supineCalibHint' : 'sideCalibHint');
					if (hint) {
						hint.textContent = "校正逾時，請重試。";
					}
					if (pendingAnchorTarget === "BLHL") {
						stopSideStandbyWatch();
						enableSideCalibrationControls(true);
					}
					pendingAnchorTarget = null;
				}
				return;
			}

            if (parts[0] === "CLASSIFY") {
                if (parts[1] === "DATA") {
                    if (!receipt || !serial_ready) return; // Only newline-complete BLE messages can update results.
                    if (poseModelPanel.receive(dataString)) {
                        classifyStarted = true;
                        setModeUi(controlMode);
                        setWorkflowState(WORKFLOW.CLASSIFYING);
                    }
                    return;
                }
                if (parts[1] === "OK") {
                    if (parts[2] === "START") {
                        if (!classifyStarted) poseModelPanel.reset("等待第一筆結果");
                        classifyStarted = true;
                        classifyStartRequested = false;
                        classifyStartAttempts = 0;
                        clearClassifyStartRetry();
                        setWorkflowState(WORKFLOW.CLASSIFYING);
                        setModeUi(controlMode);
                        setModeAck(`ESP32 已開始辨識 (${formatAckTime()})`, "ok");
                        return;
                    }
                    if (parts[2] === "STOP") {
                        resetAutoControlStartState();
                        setWorkflowState(anchorDone.BSHS && anchorDone.BLHL ? WORKFLOW.READY : WORKFLOW.UNCALIBRATED);
                        setModeUi(CONTROL_MODE.MANUAL);
                        setModeAck(`ESP32 已停止辨識 (${formatAckTime()})`, "ok");
                        return;
                    }
                    poseModelPanel.reset("分類格式不相容，請使用 spp3_BLE_v4_model 韌體。");
                    return;
                }
                if (parts[1] === "ERR") {
                    const reason = parts[2] || 'BAD_COMMAND';
                    if (reason === 'NOT_READY') return;
                    poseModelPanel.reset(`辨識尚未就緒：${reason}`);
                    setModeAck(`ESP32 回覆：${reason}`, "error");
                    if (reason === 'NOT_RUNNING' || reason === 'DISABLED') classifyStarted = false;
                    if (classifyStartRequested) {
                        clearClassifyStartRetry();
                        classifyStartRequested = false;
                        if (['ANCHOR_MISSING','TASK_UNAVAILABLE','DISABLED'].includes(reason)) {
                            classifyStartAttempts = AUTO_START_MAX_ATTEMPTS;
                            if (reason === 'ANCHOR_MISSING') clearAnchorDisplay();
                        } else if (classifyStartAttempts < AUTO_START_MAX_ATTEMPTS) setTimeout(requestClassifyStart, 1000);
                    }
                }
                return;
            }
            // Removed in the paired firmware; keep STOP/OFF acknowledgements harmless.
            if (parts[0] === "PRED") return;

			if (parts[0] === "INIT" && parts[1] === "OK") {
				if (awaitingInitMode === "L" && parts.length >= 4) {
					const sideHeadInput = document.getElementById('sideHeadInput');
					const sideNeckInput = document.getElementById('sideNeckInput');
					if (sideHeadInput) setHeightInputValue(sideHeadInput, parts[2], "HEAD");
					if (sideNeckInput) setHeightInputValue(sideNeckInput, parts[3], "NECK");
					if (numberInput3) setHeightInputValue(numberInput3, parts[2], "HEAD");
					if (numberInput4) setHeightInputValue(numberInput4, parts[3], "NECK");
					updateHeightMonitorFromValues("INIT", parts[2], parts[3], null, null);
				}
				awaitingInitMode = null;
			}
		}

		function serial_message(msg, colour, show = true, completeBleReceipt = null) {
			// Mirror existing operator warnings at the control without changing the serial log.
			if (colour === "red" || (colour === "orange" && /^(請先|校正進行中|側躺等待|BSHS 校正中|BLHL 校正中)/.test(msg))) {
				for (const modal of document.querySelectorAll('.modal')) {
					if (modal.style.display === 'block') setNodeText(modal.querySelector('.local-feedback'), msg);
				}
			}
			const safeMsg = String(msg).replace(/</g, "&lt;").replace(/>/g, "&gt;");
			var scrollControl = document.querySelector('input[name="scrollControl"]:checked')?.value || "auto";
			if (show) {
				serial_status.insertAdjacentHTML('beforeend', "<font color='" + colour + "'>" + safeMsg + "</font><br>");
			}
			if (show && scrollControl === "auto") {
				serial_status.scrollTop = serial_status.scrollHeight;
			}



			const dataString = msg.toString().replace('\r\n', '');  // Convert buffer data to string
			// Robust parsing: split by space/comma, remove empty entries
			let dataPoints = dataString.split(/[\s,]+/).filter(Boolean);

			if (colour === "green" || colour === LOG_SUCCESS_GREEN) {
				if (completeBleReceipt && serial_ready && typeof experimentHeightControl !== 'undefined' && experimentHeightControl) {
					experimentHeightControl.receiveLine(dataString.trim(), completeBleReceipt);
				}
				debugDataBuffer += `${msg}\n`;
				if (debugDataBuffer.includes('N2LP=')) {
					let cleanedData = debugDataBuffer.replace(/\r?\n|\r/g, ' ').replace(/\s+/g, ' ').trim();
					const regex = /(\w+)=([^=\s]+)/g;
					let match;
					const report = {};
					while ((match = regex.exec(cleanedData)) !== null) {
						report[match[1]] = match[2];
						parsedData[match[1]] = match[2] || '';
					}
					updateHeightMonitorFromParsed("DEBUG", report);
					updateUserDimensionsFromParsed();
					debugDataBuffer = "";
				}
			}


			if (dataPoints.length > 0) {
				const prefix = dataPoints[0];

				if (prefix.startsWith("P:")) {
					// Handle Pressure Data (P: val1 val2 val3)
					// Remove prefix part "P:" from first element if it's attached, or shift if separated space
					let values = [];
					if (prefix === "P:") {
						values = dataPoints.slice(1).map(parseFloat);
					} else {
						// P:123
						let firstVal = prefix.substring(2);
						values = [parseFloat(firstVal), ...dataPoints.slice(1).map(parseFloat)];
					}

					// Only newline-terminated BLE replies can become experiment samples.
					// Only valid samples refresh the live plot. Keep the original raw logging fields below.
					const pressureTokens = prefix === "P:" ? dataPoints.slice(1) : [prefix.slice(2), ...dataPoints.slice(1)];
					const numericToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
					const validPressure = completeBleReceipt && serial_ready && values.length === 3 &&
						values.every(Number.isFinite) && pressureTokens.every(token => numericToken.test(token));
					if (validPressure && experimentHubModule) {
						experimentHubModule.receivePressure({
							monitor_adc: values[0], neck_adc: values[1], head_adc: values[2],
							...completeBleReceipt
						});
					} else if (completeBleReceipt && experimentHubModule && serial_ready) {
						experimentHubModule.receiveInvalidPressure({ ...completeBleReceipt, raw_line: dataString });
					}
					if (values.length >= 3) {
						[pressure1, pressure2, pressure3] = values;
					}
					if (validPressure) {
						plotSamples.push({ ms: performance.timeOrigin + completeBleReceipt.receivedMonotonicMs, adc: values.slice() });
						if (plotSamples.length > 51) plotSamples.shift();
						updatePressureMonitor(values);
						renderPressurePlot();
					}
				}
				else if (prefix.startsWith("I:")) {
					// Handle Info Data (I: val1 val2 ... val7)
					let values = [];
					if (prefix === "I:") {
						values = dataPoints.slice(1).map(parseFloat);
					} else {
						let firstVal = prefix.substring(2);
						values = [parseFloat(firstVal), ...dataPoints.slice(1).map(parseFloat)];
					}

					if (serial_ready && completeBleReceipt) {
						// Report quality only. Do not interpret output bits as mechanical fault sensors.
						const fields = prefix === "I:" ? dataPoints.slice(1) : [prefix.slice(2), ...dataPoints.slice(1)];
						invalidIoReport = fields.length !== 7 || !/^\d+$/.test(fields[1]) || !SystemState[values[1]] ||
							!/^\d+$/.test(fields[2]) || values[2] > 63;
						if (invalidIoReport) displayOutputs(false);
					}
					if (values.length >= 7) {
						values.forEach((value, index) => {
							if (index == 0) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "diff: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								// Update chart data and labels
								var now = new Date();
								if (chart_data_count % 10 == 0) {
									differenceSeries.data.labels.push(formatLocalTimeLabel(now));  // Add timestamp as label
								} else {
									differenceSeries.data.labels.push("");  // Add timestamp as label
								}
								if (chart_data_count > 50) {
									differenceSeries.data.labels.shift();
								}
								differenceSeries.data.datasets[0].data.push(value);
								if (chart_data_count > 50) {
									differenceSeries.data.datasets[0].data.shift();
								}
								differential = value;
							}

							if (index == 1) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "state: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								state = value;
								const stateName = SystemState[state] || "UNKNOWN (" + state + ")";
								const stateDisplay = document.getElementById('systemStateDisplay');
								if (stateDisplay && serial_ready && completeBleReceipt) {
									stateDisplay.value = stateName;
									monitorState.stateAt = performance.now();
									refreshMonitorStatus();
								}
								if (stateName === "MANUAL_CONTROL") {
									setEspManualUi(true);
								} else if (["ESP32 Manual", "待回報"].includes(espManualStatus?.textContent)) {
									setEspManualUi(false);
								}

								if (sideStandbyWatchActive) {
									if (Number(state) === 5) {
										sideStandbyConsecutive += 1;
										if (sideStandbyConsecutive >= 2) {
											stopSideStandbyWatch();
											enableSideCalibrationControls(true);
											const sideHint = document.getElementById('sideCalibHint');
											if (sideHint) {
												sideHint.textContent = "已進入 STANDBY，現在可微調。";
											}
										}
									} else {
										sideStandbyConsecutive = 0;
									}
								}
							}
							if (index == 2) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "onoff: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								onoff_event = value;
								for (let i = 1; i <= 6; i++) {
									const isOn = (onoff_event >> (i - 1)) & 1;
									const led = document.getElementById('led_s' + i);
									if (led && serial_ready && completeBleReceipt) {
										if (isOn) {
											led.classList.add('on');
										} else {
											led.classList.remove('on');
										}
									}
								}
								if (serial_ready && completeBleReceipt) displayOutputs(true);
							}
							if (index == 3) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "last5: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								// Update chart data and labels
								var now = new Date();
								if (chart_data_count % 10 == 0) {
									averageSeries.data.labels.push(formatLocalTimeLabel(now));  // Add timestamp as label
								} else {
									averageSeries.data.labels.push("");  // Add timestamp as label
								}
								if (chart_data_count > 50) {
									averageSeries.data.labels.shift();
								}
								averageSeries.data.datasets[0].data.push(value);
								if (chart_data_count > 50) {
									averageSeries.data.datasets[0].data.shift();
								}
								last5pointAvg = value;
							}
							if (index == 4) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "prev5: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								// Update chart data and labels
								averageSeries.data.datasets[1].data.push(value);
								if (chart_data_count > 50) {
									averageSeries.data.datasets[1].data.shift();
								}
								prev5pointAvg = value;
							}
							if (index == 5) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "predict_pose: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								predict_Pose = value;
							}
							if (index == 6) {
								serial_status.innerHTML += "<font color='" + colour + "'>" + "pose: " + value + "</font><br>";
								if (scrollControl === "auto") {
									serial_status.scrollTop = serial_status.scrollHeight;
								}
								Pose_event = value;
							}
						});
						console.log(chart_data_count);
						chart_data_count++;

						// store to db
						const dataToSave = [pressure1, pressure2, pressure3, differential, last5pointAvg, prev5pointAvg, state, onoff_event, predict_Pose, Pose_event];

						let combinedCommands = commandBuffer.join('; ');
						DBModule.save(dataToSave, combinedCommands).then(() => {
							console.log('Data saved');
							commandBuffer = []; // Clear buffer after saving
						}).catch(error => {
							console.error('Save error:', error);
						});
					}
				}
			}

			if ((colour === "green" || colour === LOG_SUCCESS_GREEN) && dataString.includes(',')) {
				parseProtocolMessage(dataString.trim(), completeBleReceipt);
			}
		}

		function logCommand(command) {
			const now = new Date();
			const timeString = now.getHours().toString().padStart(2, '0') + ':' +
				now.getMinutes().toString().padStart(2, '0') + ':' +
				now.getSeconds().toString().padStart(2, '0') + '.' +
				now.getMilliseconds().toString().padStart(3, '0');

			commandBuffer.push(`${command} @${timeString}`);
			console.log('Command buffered: ' + command);
		}

		function allowExperimentHeightCommand(message, owned = false, experiment02 = false, experiment03 = false) {
			if (!experimentHeightControl || experimentHeightControl.allowCommand(message, owned, experiment02, experiment03)) return true;
			serial_message("實驗高度操作尚未完成；此控制指令未送出。", "red");
			return false;
		}

		function queueBleWrite(message, options = {}) {
			if (!rxCharacteristic) {
				return;
			}
			const encoder = new TextEncoder();
			const characteristic = rxCharacteristic, generation = bleQueue.generation;
			const key = /^(P|I|DEBUG|ANCHOR,(STATUS|GET)(,.*)?|CLASSIFY,GET(,\d+,\d+)?)$/.test(message.trim()) ? message.trim() : null;
			bleQueue.add(async () => {
				if (characteristic !== rxCharacteristic || generation !== bleQueue.generation) return;
				if (options.backgroundStatus && experimentHubModule?.isSynchronizedRecording?.()) return;
				if (!allowExperimentHeightCommand(message, options.experimentHeight === true, options.experiment02 === true, options.experiment03 === true)) return;
				try {
					await characteristic.writeValue(encoder.encode(message));
				} catch (error) {
					if (generation === bleQueue.generation && experimentHeightControl) experimentHeightControl.onTransportError(error);
					throw error;
				}
			}, key);
		}

		function normalizeCommand(command) {
			return command.endsWith("\n") ? command : `${command}\n`;
		}

		function sendCommand(cmdStr, options = {}) {
			const { track = true, show = true } = options;
			if (!rxCharacteristic) {
				return;
			}
			const msg = normalizeCommand(cmdStr);
			const logText = msg.replace(/[\r\n]+$/, '');
			if (track) {
				logCommand(logText);
			}
			if (show) {
				serial_message(logText, "orange");
			}
			queueBleWrite(msg, options);
		}

		function sendSilentCommand(cmdStr) {
			if (!rxCharacteristic || !serial_ready) {
				return;
			}
			const backgroundStatus = /^(DEBUG|I)$/.test(cmdStr.trim());
			if (backgroundStatus && experimentHubModule?.isSynchronizedRecording?.()) return;
			sendCommand(cmdStr, { track: false, show: false, backgroundStatus });
		}

		var func_count = 0;
		setInterval(function () {
			poseModelPanel.tick();
			refreshMonitorStatus();
			if (!rxCharacteristic || !serial_ready) {
				return;
			}

			const synchronizedTrial = experimentHubModule?.isSynchronizedRecording?.();
			if (!synchronizedTrial) sendSilentCommand("P");
			if (!synchronizedTrial && func_count++ % 2 === 0) {
				sendSilentCommand("I");
			}

			if (workflowState === WORKFLOW.SUPINE || workflowState === WORKFLOW.SIDE || pendingAnchorTarget) {
				sendSilentCommand("ANCHOR,STATUS");
				if (anchorPollingTarget === "BSHS" || anchorPollingTarget === "BLHL") {
					sendSilentCommand(`ANCHOR,GET,${anchorPollingTarget}`);
				}
			}

			if (classifyStarted && !synchronizedTrial) {
				sendSilentCommand("CLASSIFY,GET");
			}

			const nowMs = Date.now();
			if (!synchronizedTrial && nowMs - lastHeightDebugPollMs >= HEIGHT_DEBUG_POLL_MS) {
				lastHeightDebugPollMs = nowMs;
				requestSilentDebugSnapshot();
			}
		}, 1000);
		let selectedCondition = null;
		const numberInput1 = document.getElementById('numberInput1');
		const numberInput2 = document.getElementById('numberInput2');
		const numberInput3 = document.getElementById('numberInput3');
		const numberInput4 = document.getElementById('numberInput4');

		document.addEventListener('DOMContentLoaded', function () {
			setupAppLayoutResizer();
			syncAppLayoutWidth();
			setWorkflowState(WORKFLOW.UNCALIBRATED);
			refreshAnchorBadgeUI();
			captureWizardModule = createCaptureWizardModule();
			captureWizardModule.init();

			const userAccordionToggle = document.getElementById('userAccordionToggle');
			const userAccordionBody = document.getElementById('userAccordionBody');
			const statusAccordionToggle = document.getElementById('statusAccordionToggle');
			const statusAccordionBody = document.getElementById('statusAccordionBody');
			const captureAccordionToggle = document.getElementById('captureAccordionToggle');
			const captureAccordionBody = document.getElementById('captureAccordionBody');

			function getSavedAccordionState(key) {
				try {
					return localStorage.getItem(key);
				} catch (error) {
					return null;
				}
			}

			function saveAccordionState(key, expanded) {
				try {
					localStorage.setItem(key, expanded ? '1' : '0');
				} catch (error) {
					// Some file/browser contexts block localStorage; the accordion should still work.
				}
			}

			function setAccordionExpanded(toggleNode, bodyNode, storageKey, expanded) {
				if (!toggleNode || !bodyNode) {
					return;
				}
				bodyNode.classList.toggle('is-collapsed', !expanded);
				toggleNode.setAttribute('aria-expanded', expanded ? 'true' : 'false');
				toggleNode.textContent = expanded ? '收合' : '展開';
				saveAccordionState(storageKey, expanded);
			}

			const savedUserAccordionState = getSavedAccordionState('userAccordionExpanded');
			setAccordionExpanded(userAccordionToggle, userAccordionBody, 'userAccordionExpanded', savedUserAccordionState !== '0');
			userAccordionToggle?.addEventListener('click', function () {
				const expanded = userAccordionToggle.getAttribute('aria-expanded') === 'true';
				setAccordionExpanded(userAccordionToggle, userAccordionBody, 'userAccordionExpanded', !expanded);
			});

			const savedStatusAccordionState = getSavedAccordionState('statusAccordionExpanded');
			setAccordionExpanded(statusAccordionToggle, statusAccordionBody, 'statusAccordionExpanded', savedStatusAccordionState !== '0');
			statusAccordionToggle?.addEventListener('click', function () {
				const expanded = statusAccordionToggle.getAttribute('aria-expanded') === 'true';
				setAccordionExpanded(statusAccordionToggle, statusAccordionBody, 'statusAccordionExpanded', !expanded);
			});

			const savedCaptureAccordionState = getSavedAccordionState('captureAccordionExpanded');
			setAccordionExpanded(captureAccordionToggle, captureAccordionBody, 'captureAccordionExpanded', savedCaptureAccordionState !== '0');
			captureAccordionToggle?.addEventListener('click', function () {
				const expanded = captureAccordionToggle.getAttribute('aria-expanded') === 'true';
				setAccordionExpanded(captureAccordionToggle, captureAccordionBody, 'captureAccordionExpanded', !expanded);
			});

			const experimentAccordionToggle = document.getElementById('experimentAccordionToggle');
			const experimentAccordionBody = document.getElementById('experimentAccordionBody');
			const experimentAccordionKey = 'experimentHub.v4.expanded';
			setAccordionExpanded(experimentAccordionToggle, experimentAccordionBody, experimentAccordionKey, getSavedAccordionState(experimentAccordionKey) === '1');
			experimentAccordionToggle?.addEventListener('click', function () {
				const expanded = experimentAccordionToggle.getAttribute('aria-expanded') === 'true';
				setAccordionExpanded(experimentAccordionToggle, experimentAccordionBody, experimentAccordionKey, !expanded);
			});
			experimentHeightControl = createExperimentHeightControl({
				isConnected: () => Boolean(serial_ready && bluetoothDevice?.gatt?.connected),
				isRecording: () => Boolean(experimentHubModule?.isRunning()),
				isPollingPaused: () => Boolean(experimentHubModule?.isSynchronizedRecording()),
				isHolding: () => Boolean(experimentHubModule?.isComfortHolding()),
				sendCommand: command => sendCommand(command, { experimentHeight: true }),
				sendQuery: command => command === 'DEBUG' ? requestSilentDebugSnapshot() : sendSilentCommand(command),
				stopAutomatic: () => {
					resetAutoControlStartState();
					sendModeCommands(CONTROL_MODE.MANUAL);
					sendCommand("FEATURE,LEGACY,OFF");
					sendCommand("FEATURE,STATUS");
				}
			});
			experimentHubModule = createExperimentHub(document.getElementById('experimentHub'), {
				// Operator-confirmed definitions: numerical pose IDs are not firmware labels.
				pressureConfig: {
					experimentId: '01',
					title: '固定睡姿下自然呼吸與微動之辨識穩健性測試',
					gapTimeoutMs: 3000, // Initial policy based on 1 s P requests; pending hardware validation.
					conditions: [
						{ id: '01', actual_pose: 'pose1', height_condition: 'height1', test_condition: 'still', poseText: '睡姿一', scenario: '穩定不動、自然呼吸', filePose: 'pose1', fileHeight: 'height1' },
						{ id: '02', actual_pose: 'pose1', height_condition: 'height1', test_condition: 'movement', poseText: '睡姿一', scenario: '微微作動、自然呼吸', filePose: 'pose1', fileHeight: 'height1' },
						{ id: '03', actual_pose: 'pose5', height_condition: 'height5', test_condition: 'still', poseText: '睡姿五', scenario: '穩定不動、自然呼吸', filePose: 'pose5', fileHeight: 'height5' },
						{ id: '04', actual_pose: 'pose5', height_condition: 'height5', test_condition: 'movement', poseText: '睡姿五', scenario: '微微作動、自然呼吸', filePose: 'pose5', fileHeight: 'height5' }
					]
				},
				getSystemState: () => ({
					connected: Boolean(serial_ready && bluetoothDevice?.gatt?.connected),
					autoHeightPossible: predEnabled || legacyEnabled
				}),
				sendRapidCommand: command => sendCommand(command, { experiment03: true }),
                setClassificationEnabled: enabled => sendModeCommands(enabled ? CONTROL_MODE.AUTO : CONTROL_MODE.MANUAL),
                getClassificationStatus: () => controlModeAck?.textContent || '',
                sendRapidQuery: command => sendSilentCommand(command),
                comfortConfig: { experimentId: '02', title: '壓力補償與高度控制之舒適度比較' },
				getComfortProfile: () => ({
					...getExperimentUserProfile(),
					gender: document.querySelector('input[name="gender"]:checked')?.value ?? null
				}),
				heightControl: experimentHeightControl,
				sendExperimentCommand: command => sendCommand(command, { experiment02: true }),
				getUserProfile: getExperimentUserProfile,
				getPose5Suggestion: getExperimentPose5Suggestion
			});
			experimentHubModule.init();

			const modal = document.getElementById('modal');
			const openModalBtn = document.getElementById('openModalBtn');
			const switchScreenBtn1 = document.getElementById('switchScreenBtn1');
			const switchScreenBtn2 = document.getElementById('switchScreenBtn2');
			const backBtn1 = document.getElementById('backBtn1');
			const backBtn2 = document.getElementById('backBtn2');
			const closeBtn = document.getElementById('closeBtn');
			const screen1 = document.getElementById('screen1');
			const screen2 = document.getElementById('screen2');
			const screen3 = document.getElementById('screen3');
			const radioForm = document.getElementById('radioForm');

			const increaseBtn1 = document.getElementById('increaseBtn1');
			const decreaseBtn1 = document.getElementById('decreaseBtn1');
			const increaseBtn2 = document.getElementById('increaseBtn2');
			const decreaseBtn2 = document.getElementById('decreaseBtn2');
			const increaseBtn3 = document.getElementById('increaseBtn3');
			const decreaseBtn3 = document.getElementById('decreaseBtn3');
			const increaseBtn4 = document.getElementById('increaseBtn4');
			const decreaseBtn4 = document.getElementById('decreaseBtn4');
			const confirmSupineAdjustBtn = document.getElementById('confirmSupineAdjustBtn');
			const confirmSideAdjustBtn = document.getElementById('confirmSideAdjustBtn');
			const resetSupineBaselineBtn = document.getElementById('resetSupineBaselineBtn');
			const resetSideBaselineBtn = document.getElementById('resetSideBaselineBtn');
			const microSupineHint = document.getElementById('microSupineHint');
			const microSideHint = document.getElementById('microSideHint');

			monitorClearLog?.addEventListener('click', function () {
				if (heightPressureLog) {
					heightPressureLog.innerHTML = "";
				}
			});

			setModeUi(controlMode);
			manualModeBtn?.addEventListener('click', () => sendModeCommands(CONTROL_MODE.MANUAL));
			autoModeBtn?.addEventListener('click', () => sendModeCommands(CONTROL_MODE.AUTO));

			configureHeightInput(numberInput1, "HEAD");
			configureHeightInput(numberInput2, "NECK");
			configureHeightInput(numberInput3, "HEAD");
			configureHeightInput(numberInput4, "NECK");
			configureHeightInput(manualStartupHead, "HEAD");
			configureHeightInput(manualStartupNeck, "NECK");

			document.getElementById('espManualEnterBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,ENTER", "進入 ESP32 Manual 指令已送出");
			});
			document.getElementById('espManualStopBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,STOP", "停止輸出指令已送出");
			});
			document.getElementById('monitorFillBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,FILL,MONITOR", "Monitor 充氣指令已送出");
			});
			document.getElementById('monitorDrainBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,DRAIN,MONITOR", "Monitor 吸氣指令已送出");
			});
			document.getElementById('neckFillBtn')?.addEventListener('click', function () {
				const ms = Number(document.getElementById('neckFillMs')?.value);
				if (!Number.isInteger(ms) || ms < 1000 || ms > 50000) {
					setEspManualUi(true, 'Neck 充氣時間須為 1000–50000 ms 整數', 'error');
					return;
				}
				sendEspManualCommand(`MANUAL,FILL,NECK,${ms}`, `Neck 定時充氣 ${ms} ms 已送出`);
			});
			document.getElementById('neckDrainBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,DRAIN,NECK", "Neck 吸氣指令已送出");
			});
			document.getElementById('headFillBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,FILL,HEAD", "Head 充氣指令已送出");
			});
			document.getElementById('headDrainBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,DRAIN,HEAD", "Head 吸氣指令已送出");
			});
			document.getElementById('allDrainBtn')?.addEventListener('click', function () {
				sendEspManualCommand("MANUAL,DRAIN,ALL", "全部同時洩氣指令已送出");
			});
			document.getElementById('manualStartupBtn')?.addEventListener('click', function () {
				const head = setHeightInputValue(manualStartupHead, manualStartupHead?.value, "HEAD");
				const neck = setHeightInputValue(manualStartupNeck, manualStartupNeck?.value, "NECK");
				sendStartupFlow(head, neck, "回開機流程指令已送出");
			});

			const microDirty = { S: false, L: false };
			const pendingStartupReset = { S: false, L: false };
			const RESET_TARGET_SEND_DELAY_MS = 500;

			function markMicroDirty(mode, dirty = true) {
				microDirty[mode] = dirty;
				const hint = mode === "S" ? microSupineHint : microSideHint;
				if (hint) {
					hint.textContent = dirty ? "高度已暫存，按「確定調整」後才會送到 ESP32。" : "高度已送出。";
				}
			}

			function stepHeightInput(inputNode, delta, channel, markDirty) {
				if (!inputNode) {
					return;
				}
				const next = clampHeightValue(Number(inputNode.value) + delta, channel);
				setHeightInputValue(inputNode, next, channel);
				if (markDirty) {
					markDirty();
				}
			}

			function sendHeightPair(condition, mode, headInput, neckInput, markClean) {
				const head = setHeightInputValue(headInput, headInput?.value, "HEAD");
				const neck = setHeightInputValue(neckInput, neckInput?.value, "NECK");
				if (!head || !neck) {
					return false;
				}
				sendHeightPairCommands(condition, mode, head, neck);
				if (markClean) {
					markClean();
				}
				return true;
			}

			function sendHeightPairCommands(condition, mode, head, neck) {
				sendCommand(`SET,NORM,${condition},${mode},HEAD,${head}`);
				sendCommand(`SET,NORM,${condition},${mode},NECK,${neck}`);
			}

			function confirmHeightPair(condition, mode, headInput, neckInput, markClean) {
				const head = setHeightInputValue(headInput, headInput?.value, "HEAD");
				const neck = setHeightInputValue(neckInput, neckInput?.value, "NECK");
				if (!head || !neck) {
					return false;
				}
				if (!pendingStartupReset[mode]) {
					sendHeightPairCommands(condition, mode, head, neck);
					if (markClean) {
						markClean();
					}
					return true;
				}

				const baselineHead = formatHeightValue(HEIGHT_LIMITS.HEAD.min);
				const baselineNeck = formatHeightValue(HEIGHT_LIMITS.NECK.min);
				if (!sendStartupFlow(baselineHead, baselineNeck, "確認已送出，電控盒會先回到開機基準，再套用目標高度")) {
					return false;
				}
				pendingStartupReset[mode] = false;
				setTimeout(() => {
					sendHeightPairCommands(condition, mode, head, neck);
					if (markClean) {
						markClean();
					}
				}, RESET_TARGET_SEND_DELAY_MS);
				return true;
			}

			function markStartupResetPending(mode) {
				pendingStartupReset[mode] = true;
				markMicroDirty(mode);
			}

			function sendStartupFlow(head, neck, pendingMessage) {
				resetAutoControlStartState();
				return sendEspManualCommand(`MANUAL,STARTUP,${head},${neck}`, pendingMessage);
			}

			openModalBtn.addEventListener('click', function () {
				modal.style.display = 'block';
				screen1.style.display = 'block';
				screen2.style.display = 'none';
				screen3.style.display = 'none';
				sendCommand("DEBUG");
			});

			switchScreenBtn1.addEventListener('click', function () {
				selectedCondition = radioForm.querySelector('input[name="condition"]:checked')?.value;
				console.log("selectedCondition:" + selectedCondition);
				screen1.style.display = 'none';
				screen2.style.display = 'block';
				screen3.style.display = 'none';
				sendCommand("INIT,NORM,S");
				if (parsedData.HSF) setHeightInputValue(numberInput1, parsedData.HSF, "HEAD");
				if (parsedData.N1SF) setHeightInputValue(numberInput2, parsedData.N1SF, "NECK");
				pendingStartupReset.S = false;
				markMicroDirty("S", false);
			});

			switchScreenBtn2.addEventListener('click', function () {
				if (microDirty.S) {
					serial_message("請先按「確定調整仰躺高度」再切換到側躺畫面。", "orange");
					return;
				}
				sendCommand("INIT,NORM,L");
				setTimeout(() => {

					screen1.style.display = 'none';
					screen2.style.display = 'none';
					screen3.style.display = 'block';
					if (parsedData.HLF) setHeightInputValue(numberInput3, parsedData.HLF, "HEAD");
					if (parsedData.N1LF) setHeightInputValue(numberInput4, parsedData.N1LF, "NECK");
					pendingStartupReset.L = false;
					markMicroDirty("L", false);
				}, 1000); // 等待1秒钟

			});

			backBtn1.addEventListener('click', function () {
				screen1.style.display = 'block';
				screen2.style.display = 'none';
				screen3.style.display = 'none';
			});

			backBtn2.addEventListener('click', function () {
				screen1.style.display = 'none';
				screen2.style.display = 'block';
				screen3.style.display = 'none';
			});

			closeBtn.addEventListener('click', function () {
				if (microDirty.L) {
					serial_message("請先按「確定調整側躺高度」再結束。", "orange");
					return;
				}
				modal.style.display = 'none';
				sendCommand("SET,OK");
			});

			increaseBtn1.addEventListener('click', function () {
				stepHeightInput(numberInput1, HEIGHT_STEP, "HEAD", () => markMicroDirty("S"));
			});

			decreaseBtn1.addEventListener('click', function () {
				stepHeightInput(numberInput1, -HEIGHT_STEP, "HEAD", () => markMicroDirty("S"));
			});

			increaseBtn2.addEventListener('click', function () {
				stepHeightInput(numberInput2, HEIGHT_STEP, "NECK", () => markMicroDirty("S"));
			});

			decreaseBtn2.addEventListener('click', function () {
				stepHeightInput(numberInput2, -HEIGHT_STEP, "NECK", () => markMicroDirty("S"));
			});

			increaseBtn3.addEventListener('click', function () {
				stepHeightInput(numberInput3, HEIGHT_STEP, "HEAD", () => markMicroDirty("L"));
			});

			decreaseBtn3.addEventListener('click', function () {
				stepHeightInput(numberInput3, -HEIGHT_STEP, "HEAD", () => markMicroDirty("L"));
			});

			increaseBtn4.addEventListener('click', function () {
				stepHeightInput(numberInput4, HEIGHT_STEP, "NECK", () => markMicroDirty("L"));
			});

			decreaseBtn4.addEventListener('click', function () {
				stepHeightInput(numberInput4, -HEIGHT_STEP, "NECK", () => markMicroDirty("L"));
			});

			confirmSupineAdjustBtn?.addEventListener('click', function () {
				confirmHeightPair(selectedCondition || "1", "S", numberInput1, numberInput2, () => markMicroDirty("S", false));
			});

			confirmSideAdjustBtn?.addEventListener('click', function () {
				confirmHeightPair(selectedCondition || "1", "L", numberInput3, numberInput4, () => markMicroDirty("L", false));
			});

			resetSupineBaselineBtn?.addEventListener('click', function () {
				setHeightInputValue(numberInput1, HEIGHT_LIMITS.HEAD.min, "HEAD");
				setHeightInputValue(numberInput2, HEIGHT_LIMITS.NECK.min, "NECK");
				markStartupResetPending("S");
				if (microSupineHint) {
					microSupineHint.textContent = "Reset 已暫存，仰躺高度已設為 Head 7.0 / Neck 10.0；按確定調整後才會送出。";
				}
			});

			resetSideBaselineBtn?.addEventListener('click', function () {
				if (parsedData.HLF) setHeightInputValue(numberInput3, parsedData.HLF, "HEAD");
				if (parsedData.N1LF) setHeightInputValue(numberInput4, parsedData.N1LF, "NECK");
				markStartupResetPending("L");
				if (microSideHint) {
					microSideHint.textContent = "Reset 已暫存，側躺高度已設為個資計算目標；按確定調整後才會送出。";
				}
			});

			[numberInput1, numberInput2].forEach(input => input?.addEventListener('input', () => markMicroDirty("S")));
			[numberInput3, numberInput4].forEach(input => input?.addEventListener('input', () => markMicroDirty("L")));

			const calibModal = document.getElementById('calibModal');
			const openCalibBtn = document.getElementById('openCalibBtn');
			const closeCalibModalBtn = document.getElementById('closeCalibModalBtn');
			const calibMenuScreen = document.getElementById('calibMenuScreen');
			const supineCalibScreen = document.getElementById('supineCalibScreen');
			const sideCalibScreen = document.getElementById('sideCalibScreen');
			const calibConditionForm = document.getElementById('calibConditionForm');
			const startSupineCalibBtn = document.getElementById('startSupineCalibBtn');
			const startSideCalibBtn = document.getElementById('startSideCalibBtn');
			const backSupineCalibBtn = document.getElementById('backSupineCalibBtn');
			const backSideCalibBtn = document.getElementById('backSideCalibBtn');
			const completeSupineCalibBtn = document.getElementById('completeSupineCalibBtn');
			const completeSideCalibBtn = document.getElementById('completeSideCalibBtn');
			const supineHeadInput = document.getElementById('supineHeadInput');
			const supineNeckInput = document.getElementById('supineNeckInput');
			const sideHeadInput = document.getElementById('sideHeadInput');
			const sideNeckInput = document.getElementById('sideNeckInput');
			const supineCalibHint = document.getElementById('supineCalibHint');
			const sideCalibHint = document.getElementById('sideCalibHint');
			const confirmSupineCalibAdjustBtn = document.getElementById('confirmSupineCalibAdjustBtn');
			const confirmSideCalibAdjustBtn = document.getElementById('confirmSideCalibAdjustBtn');

			configureHeightInput(supineHeadInput, "HEAD");
			configureHeightInput(supineNeckInput, "NECK");
			configureHeightInput(sideHeadInput, "HEAD");
			configureHeightInput(sideNeckInput, "NECK");

			const calibDirty = { S: false, L: false };

			function markCalibDirty(mode, dirty = true) {
				calibDirty[mode] = dirty;
				const hint = mode === "S" ? supineCalibHint : sideCalibHint;
				if (hint && dirty) {
					hint.textContent = "高度已暫存，按「確定調整」後才會送到 ESP32。";
				}
			}

			function showCalibScreen(name) {
				if (!calibMenuScreen || !supineCalibScreen || !sideCalibScreen) {
					return;
				}
				calibMenuScreen.style.display = (name === 'menu') ? 'block' : 'none';
				supineCalibScreen.style.display = (name === 'supine') ? 'block' : 'none';
				sideCalibScreen.style.display = (name === 'side') ? 'block' : 'none';
			}

			function getCalibCondition() {
				return calibConditionForm?.querySelector('input[name="calibCondition"]:checked')?.value || "1";
			}

			function applyParsedDataToCalib() {
				if (parsedData.HSF && supineHeadInput) setHeightInputValue(supineHeadInput, parsedData.HSF, "HEAD");
				if (parsedData.N1SF && supineNeckInput) setHeightInputValue(supineNeckInput, parsedData.N1SF, "NECK");
				if (parsedData.HLF && sideHeadInput) setHeightInputValue(sideHeadInput, parsedData.HLF, "HEAD");
				if (parsedData.N1LF && sideNeckInput) setHeightInputValue(sideNeckInput, parsedData.N1LF, "NECK");
			}

			function makeStepHandler(inputNode, step, mode, channel) {
				return function () {
					stepHeightInput(inputNode, step, channel, () => markCalibDirty(mode));
				};
			}

			document.getElementById('supineHeadPlus')?.addEventListener('click', makeStepHandler(supineHeadInput, HEIGHT_STEP, "S", "HEAD"));
			document.getElementById('supineHeadMinus')?.addEventListener('click', makeStepHandler(supineHeadInput, -HEIGHT_STEP, "S", "HEAD"));
			document.getElementById('supineNeckPlus')?.addEventListener('click', makeStepHandler(supineNeckInput, HEIGHT_STEP, "S", "NECK"));
			document.getElementById('supineNeckMinus')?.addEventListener('click', makeStepHandler(supineNeckInput, -HEIGHT_STEP, "S", "NECK"));
			document.getElementById('sideHeadPlus')?.addEventListener('click', makeStepHandler(sideHeadInput, HEIGHT_STEP, "L", "HEAD"));
			document.getElementById('sideHeadMinus')?.addEventListener('click', makeStepHandler(sideHeadInput, -HEIGHT_STEP, "L", "HEAD"));
			document.getElementById('sideNeckPlus')?.addEventListener('click', makeStepHandler(sideNeckInput, HEIGHT_STEP, "L", "NECK"));
			document.getElementById('sideNeckMinus')?.addEventListener('click', makeStepHandler(sideNeckInput, -HEIGHT_STEP, "L", "NECK"));

			[supineHeadInput, supineNeckInput].forEach(input => input?.addEventListener('input', () => markCalibDirty("S")));
			[sideHeadInput, sideNeckInput].forEach(input => input?.addEventListener('input', () => markCalibDirty("L")));

			confirmSupineCalibAdjustBtn?.addEventListener('click', function () {
				if (sendHeightPair(getCalibCondition(), "S", supineHeadInput, supineNeckInput, () => {
					calibDirty.S = false;
				}) && supineCalibHint) {
					supineCalibHint.textContent = "仰躺高度已送出，可按完成校正擷取 BSHS。";
				}
			});

			confirmSideCalibAdjustBtn?.addEventListener('click', function () {
				if (sendHeightPair(getCalibCondition(), "L", sideHeadInput, sideNeckInput, () => {
					calibDirty.L = false;
				}) && sideCalibHint) {
					sideCalibHint.textContent = "側躺高度已送出，可按完成校正擷取 BLHL。";
				}
			});

			openCalibBtn?.addEventListener('click', function () {
				if (!serial_ready) {
					setNodeText(document.getElementById('userFeedback'), '請先連接 BLE，再進行初始校正。');
					serial_message("請先連線 BLE 後再進行初始校正。", "red");
					return;
				}
				setNodeText(document.getElementById('userFeedback'), '');
				calibModal.style.display = 'block';
				showCalibScreen('menu');
				sendCommand("DEBUG");
				applyParsedDataToCalib();
			});

			closeCalibModalBtn?.addEventListener('click', function () {
				if (pendingAnchorTarget) {
					serial_message("校正進行中，請等待 ANCHOR 完成。", "orange");
					return;
				}
				stopSideStandbyWatch();
				calibModal.style.display = 'none';
			});

			startSupineCalibBtn?.addEventListener('click', function () {
				setWorkflowState(WORKFLOW.SUPINE);
				anchorPollingTarget = "BSHS";
				awaitingInitMode = "S";
				showCalibScreen('supine');
				if (supineCalibHint) {
					supineCalibHint.textContent = "完成校正會送出 ANCHOR,START,BSHS。";
				}
				calibDirty.S = false;
				sendCommand("INIT,NORM,S");
				sendCommand("DEBUG");
				applyParsedDataToCalib();
			});

			startSideCalibBtn?.addEventListener('click', function () {
				setWorkflowState(WORKFLOW.SIDE);
				anchorPollingTarget = "BLHL";
				awaitingInitMode = "L";
				showCalibScreen('side');
				enableSideCalibrationControls(false);
				sideStandbyWatchActive = true;
				sideStandbyConsecutive = 0;
				if (sideCalibHint) {
					sideCalibHint.textContent = "等待 state==STANDBY 連續 2 筆後開放微調。";
				}
				calibDirty.L = false;
				if (sideStandbyTimer) {
					clearTimeout(sideStandbyTimer);
				}
				sideStandbyTimer = setTimeout(() => {
					if (sideStandbyWatchActive) {
						stopSideStandbyWatch();
						enableSideCalibrationControls(true);
						if (sideCalibHint) {
							sideCalibHint.textContent = "超過 8 秒仍未到位，已開放人工微調。";
						}
						serial_message("側躺等待逾時，改為人工微調。", "orange");
					}
				}, 8000);

				sendCommand("INIT,NORM,L");
				sendCommand("DEBUG");
				applyParsedDataToCalib();
			});

			backSupineCalibBtn?.addEventListener('click', function () {
				if (pendingAnchorTarget === "BSHS") {
					serial_message("BSHS 校正中，請先等待結果。", "orange");
					return;
				}
				showCalibScreen('menu');
			});

			backSideCalibBtn?.addEventListener('click', function () {
				if (pendingAnchorTarget === "BLHL") {
					serial_message("BLHL 校正中，請先等待結果。", "orange");
					return;
				}
				stopSideStandbyWatch();
				showCalibScreen('menu');
			});

			completeSupineCalibBtn?.addEventListener('click', function () {
				if (calibDirty.S) {
					serial_message("請先按「確定調整仰躺高度」再完成校正。", "orange");
					if (supineCalibHint) {
						supineCalibHint.textContent = "高度尚未送出，請先按確定調整。";
					}
					return;
				}
				pendingAnchorTarget = "BSHS";
				if (supineCalibHint) {
					supineCalibHint.textContent = "正在擷取 BSHS 校正基準，請保持姿勢。";
				}
				sendCommand("SET,OK");
				sendCommand("ANCHOR,START,BSHS");
			});

			completeSideCalibBtn?.addEventListener('click', function () {
				if (calibDirty.L) {
					serial_message("請先按「確定調整側躺高度」再完成校正。", "orange");
					if (sideCalibHint) {
						sideCalibHint.textContent = "高度尚未送出，請先按確定調整。";
					}
					return;
				}
				pendingAnchorTarget = "BLHL";
				if (sideCalibHint) {
					sideCalibHint.textContent = "正在擷取 BLHL 校正基準，請保持姿勢。";
				}
				sendCommand("SET,OK");
				sendCommand("ANCHOR,START,BLHL");
			});

			window.addEventListener('click', function (event) {
				if (event.target === modal) {
					modal.style.display = 'none';
				}
				if (event.target === calibModal) {
					if (pendingAnchorTarget) {
						serial_message("校正進行中，請等待 ANCHOR 完成。", "orange");
						return;
					}
					stopSideStandbyWatch();
					calibModal.style.display = 'none';
				}
			});
		});
