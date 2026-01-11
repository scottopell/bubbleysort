// Import WASM module for generation (sorting done in worker)
import init, { generate_array as wasm_generate_array, run_sort as wasm_run_sort } from './bubble_sort_wasm.js';

// WASM initialization for main thread (used for array generation)
let wasmReady = false;
let wasmInitPromise = init().then(() => {
    wasmReady = true;
    console.log('WASM module loaded (main thread)');
});

// Web Worker for sort computation (keeps UI responsive)
let sortWorker = null;
try {
    sortWorker = new Worker('./worker.js', { type: 'module' });
    sortWorker.onmessage = handleWorkerMessage;
    sortWorker.onerror = (e) => console.error('Worker error:', e);
} catch (e) {
    console.warn('Web Worker not supported, falling back to main thread');
}

// Sort result from WASM (for playback)
let sortResult = null;
let playbackIndex = 0;
let playbackInterval = null;
let sortResolve = null; // Promise resolver for async sort

// Handle messages from worker
function handleWorkerMessage(e) {
    const { type, payload } = e.data;
    if (type === 'ready') {
        console.log('WASM Worker ready');
    } else if (type === 'sortComplete') {
        sortResult = payload;
        if (sortResolve) {
            sortResolve(sortResult);
            sortResolve = null;
        }
    }
}

// Canvas for array visualization
let canvas = null;
let ctx = null;

// Seeded random number generator (mulberry32)
function mulberry32(seed) {
    return function() {
        let t = seed += 0x6D2B79F5;
        t = Math.imul(t ^ t >>> 15, t | 1);
        t ^= t + Math.imul(t ^ t >>> 7, t | 61);
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    }
}

// Convert string seed to number
function hashSeed(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    return Math.abs(hash);
}

// State
let array = [];
let originalArray = [];
let isRunning = false;
let animationId = null;
let iteration = 0;
let swapCount = 0;
// Removed: sortingGenerator - now using WASM-based playback

// Metrics history
let history = {
    iterations: [],
    sortedness: [],
    redAvgPos: [],
    greenAvgPos: [],
    clustering: [],
    swapsRR: [],
    swapsGG: [],
    swapsRG: [],
    separation: [],
    stability: [],
    defects: []
};

// Current swap stats for this iteration
let currentSwaps = { RR: 0, GG: 0, RG: 0 };

// Defect tracking
let defectCount = 0;

// Stability tracking for duplicates
let stabilityViolations = 0;

// Charts
let charts = {};

// ============================================
// SESSION MANAGEMENT
// ============================================
let sessions = [];  // Array of all saved sessions
let currentSessionId = null;  // Currently active session

// Session structure:
// {
//   id: number (timestamp),
//   params: { size, seed, redProb, duplicateProb, defectNoSwap },
//   sortResult: object (from WASM),
//   originalArray: array,
//   totalIterations: number,
//   totalSwaps: number
// }

function createSession(params, sortRes, origArray) {
    return {
        id: Date.now(),
        params: { ...params },
        sortResult: sortRes,
        originalArray: origArray.map(item => ({ ...item })),
        totalIterations: sortRes.iterations.length,
        totalSwaps: sortRes.total_swaps
    };
}

function saveSession(session) {
    sessions.unshift(session);  // Add to front
    if (sessions.length > 20) {
        sessions.pop();  // Keep max 20 sessions
    }
    renderSessionList();
}

function switchToSession(sessionId) {
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return;
    
    currentSessionId = sessionId;
    
    // Restore session state
    sortResult = session.sortResult;
    originalArray = session.originalArray.map(item => ({ ...item }));
    array = originalArray.map(item => ({ ...item }));
    
    // Reset playback state
    resetPlaybackState();
    
    // Update input fields to match session params
    arraySizeInput.value = session.params.size;
    seedInput.value = session.params.seed;
    redProbInput.value = session.params.redProb;
    duplicateProbInput.value = session.params.duplicateProb;
    defectNoSwap.value = session.params.defectNoSwap;
    
    // Update display
    startBtn.textContent = '▶ Play';
    setPlaybackButtonsEnabled(true);
    renderArray();
    updateStats();
    recordHistory();
    updateCharts();
    renderSessionList();
}

function renderSessionList() {
    const container = document.getElementById('sessionList');
    if (!container) return;
    
    if (sessions.length === 0) {
        container.innerHTML = '<div class="session-empty">No results yet.<br>Click Generate to create one.</div>';
        return;
    }
    
    container.innerHTML = sessions.map(session => {
        const isActive = session.id === currentSessionId;
        const p = session.params;
        return `
            <div class="session-item ${isActive ? 'active' : ''}" data-id="${session.id}">
                <div class="session-seed">${escapeHtml(p.seed)}</div>
                <div class="session-params">
                    <span>n=${p.size}</span>
                    <span>r=${p.redProb}</span>
                    ${p.duplicateProb > 0 ? `<span>dup=${p.duplicateProb}%</span>` : ''}
                    ${p.defectNoSwap > 0 ? `<span class="warning">skip=${p.defectNoSwap}%</span>` : ''}
                </div>
                <div class="session-result">
                    ${session.totalIterations} iters · ${formatNumber(session.totalSwaps)} swaps
                </div>
            </div>
        `;
    }).join('');
    
    // Add click handlers
    container.querySelectorAll('.session-item').forEach(el => {
        el.addEventListener('click', () => {
            const id = parseInt(el.dataset.id);
            switchToSession(id);
        });
    });
}

function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatNumber(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
    return n.toString();
}

// DOM elements
const arrayCanvas = document.getElementById('arrayCanvas');
const generateBtn = document.getElementById('generateBtn');
const startBtn = document.getElementById('startBtn');
const stepBtn = document.getElementById('stepBtn');
const resetBtn = document.getElementById('resetBtn');
const arraySizeInput = document.getElementById('arraySize');
const seedInput = document.getElementById('seed');
const redProbInput = document.getElementById('redProb');
const speedInput = document.getElementById('speed');
const duplicateProbInput = document.getElementById('duplicateProb');
const defectNoSwap = document.getElementById('defectNoSwap');

// Initialize charts
// uPlot theme/options
const uPlotTheme = {
    width: 350,
    height: 160,
    pxAlign: 0,
    cursor: { show: false },
    legend: { show: true },
    scales: {
        x: { time: false },
        y: { auto: true }
    },
    axes: [
        {
            stroke: '#888',
            grid: { stroke: '#333', width: 1 },
            ticks: { stroke: '#333' }
        },
        {
            stroke: '#888',
            grid: { stroke: '#333', width: 1 },
            ticks: { stroke: '#333' }
        }
    ]
};

// Helper for retina canvas support
function setupRetinaCanvas(canvas, width, height) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    return ctx;
}

function createLineChart(container, seriesConfig, scaleOpts = {}) {
    const el = document.getElementById(container);
    if (!el) return null;
    el.innerHTML = '';
    
    // If min/max are provided, disable auto-scaling
    const hasFixedRange = 'min' in scaleOpts || 'max' in scaleOpts;
    const opts = {
        ...uPlotTheme,
        width: el.offsetWidth || 350,
        height: 160,
        pxAlign: 0,
        scales: {
            x: { time: false },
            y: { auto: !hasFixedRange, ...scaleOpts }
        },
        series: [
            { label: 'Iteration' },
            ...seriesConfig
        ]
    };
    
    return new uPlot(opts, [[0], ...seriesConfig.map(() => [0])], el);
}

function initCharts() {
    charts.sortedness = createLineChart('sortednessChart', [
        { label: 'Sorted %', stroke: '#00d9ff', width: 2, fill: 'rgba(0,217,255,0.1)' }
    ], { min: 0, max: 100 });
    
    charts.colorPosition = createLineChart('colorPositionChart', [
        { label: 'Red Pos', stroke: '#ff4466', width: 2 },
        { label: 'Green Pos', stroke: '#00ff88', width: 2 }
    ]);
    
    charts.clustering = createLineChart('clusteringChart', [
        { label: 'Clustering', stroke: '#ffaa00', width: 2, fill: 'rgba(255,170,0,0.1)' }
    ], { min: 0, max: 1 });
    
    charts.stability = createLineChart('stabilityChart', [
        { label: 'Stability', stroke: '#00ffff', width: 2, fill: 'rgba(0,255,255,0.1)' }
    ], { min: 0, max: 2 });
    
    // Swap rate - we'll render with canvas instead of uPlot (bar chart)
    charts.swapRate = { el: document.getElementById('swapRateChart') };
    
    // Correlation scatter - render with canvas
    charts.correlation = { el: document.getElementById('correlationChart') };
}

// Calculate sortedness (0-100%)
function calculateSortedness(arr) {
    if (arr.length <= 1) return 100;
    let inversions = 0;
    const maxInversions = (arr.length * (arr.length - 1)) / 2;
    
    for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
            if (arr[i].value > arr[j].value) inversions++;
        }
    }
    
    return Math.round((1 - inversions / maxInversions) * 100);
}

// Calculate average position for a color
function calculateAvgPosition(arr, color) {
    const positions = arr
        .map((item, idx) => item.color === color ? idx : -1)
        .filter(idx => idx >= 0);
    
    if (positions.length === 0) return null;
    return positions.reduce((a, b) => a + b, 0) / positions.length;
}

// Calculate color clustering index (0-1, higher = more clustered)
function calculateClustering(arr) {
    if (arr.length <= 1) return 1;
    
    let sameColorAdjacent = 0;
    for (let i = 0; i < arr.length - 1; i++) {
        if (arr[i].color === arr[i + 1].color) sameColorAdjacent++;
    }
    
    return sameColorAdjacent / (arr.length - 1);
}

// Calculate color separation (difference between avg positions)
function calculateSeparation(arr) {
    const redAvg = calculateAvgPosition(arr, 'red');
    const greenAvg = calculateAvgPosition(arr, 'green');
    if (redAvg === null || greenAvg === null) return 0;
    return Math.abs(redAvg - greenAvg);
}

// Calculate stability score (for elements with same value, do they maintain original relative order?)
function calculateStability(arr) {
    // Group elements by value
    const groups = {};
    arr.forEach((item, currentPos) => {
        if (!groups[item.value]) groups[item.value] = [];
        groups[item.value].push({ originalIndex: item.originalIndex, currentPos });
    });
    
    let totalPairs = 0;
    let stablePairs = 0;
    
    // For each group with duplicates, check if relative order is preserved
    Object.values(groups).forEach(group => {
        if (group.length < 2) return;
        
        for (let i = 0; i < group.length; i++) {
            for (let j = i + 1; j < group.length; j++) {
                totalPairs++;
                // Original order: i came before j if originalIndex[i] < originalIndex[j]
                // Current order: i comes before j if currentPos[i] < currentPos[j]
                const originalOrder = group[i].originalIndex < group[j].originalIndex;
                const currentOrder = group[i].currentPos < group[j].currentPos;
                if (originalOrder === currentOrder) stablePairs++;
            }
        }
    });
    
    if (totalPairs === 0) return 1; // No duplicates, perfectly stable by definition
    return stablePairs / totalPairs;
}

// Count stability violations for duplicates with different colors
function countColorStabilityIssues(arr) {
    const groups = {};
    arr.forEach((item, currentPos) => {
        if (!groups[item.value]) groups[item.value] = [];
        groups[item.value].push({ ...item, currentPos });
    });
    
    let issues = 0;
    Object.values(groups).forEach(group => {
        if (group.length < 2) return;
        // Check if colors swapped relative position among same-value elements
        for (let i = 0; i < group.length; i++) {
            for (let j = i + 1; j < group.length; j++) {
                const origI = group[i].originalIndex;
                const origJ = group[j].originalIndex;
                const currI = group[i].currentPos;
                const currJ = group[j].currentPos;
                
                // If original order flipped, it's a stability violation
                if ((origI < origJ) !== (currI < currJ)) {
                    issues++;
                }
            }
        }
    });
    return issues;
}

// Calculate correlation between value and color
function calculateCorrelation(arr) {
    // Encode colors: red=0, green=1
    const colors = arr.map(item => item.color === 'red' ? 0 : 1);
    const values = arr.map(item => item.value);
    
    const n = arr.length;
    const meanColor = colors.reduce((a, b) => a + b, 0) / n;
    const meanValue = values.reduce((a, b) => a + b, 0) / n;
    
    let numerator = 0;
    let denomColor = 0;
    let denomValue = 0;
    
    for (let i = 0; i < n; i++) {
        const colorDiff = colors[i] - meanColor;
        const valueDiff = values[i] - meanValue;
        numerator += colorDiff * valueDiff;
        denomColor += colorDiff * colorDiff;
        denomValue += valueDiff * valueDiff;
    }
    
    if (denomColor === 0 || denomValue === 0) return 0;
    return numerator / Math.sqrt(denomColor * denomValue);
}

// Generate array
// Generate array AND pre-compute the sort
async function generateArray() {
    const size = parseInt(arraySizeInput.value);
    const seedStr = seedInput.value || 'default';
    const redProb = parseFloat(redProbInput.value);
    const duplicateProbValue = parseInt(duplicateProbInput?.value || 0);
    const defectNoSwapValue = parseInt(defectNoSwap?.value || 0);
    const duplicateProb = duplicateProbValue / 100;
    
    const rng = mulberry32(hashSeed(seedStr));
    
    array = [];
    
    // First pass: generate base values
    const baseValues = [];
    for (let i = 0; i < size; i++) {
        baseValues.push(Math.floor(rng() * 100) + 1);
    }
    
    // Second pass: create duplicates based on probability
    for (let i = 0; i < size; i++) {
        let value;
        if (i > 0 && rng() < duplicateProb) {
            // Pick a random previous value to duplicate
            const sourceIdx = Math.floor(rng() * i);
            value = array[sourceIdx].value;
        } else {
            value = baseValues[i];
        }
        
        array.push({
            value: value,
            color: rng() < redProb ? 'red' : 'green',
            id: i,  // Original position - used for stability tracking
            originalIndex: i
        });
    }
    
    originalArray = array.map(item => ({ ...item }));
    resetPlaybackState();
    sortResult = null;
    renderArray();
    updateStats();
    recordHistory();
    updateCharts();
    
    // Pre-compute the sort immediately
    generateBtn.textContent = '⏳ Computing...';
    generateBtn.disabled = true;
    setPlaybackButtonsEnabled(false);
    
    // Allow UI to update
    await new Promise(resolve => setTimeout(resolve, 10));
    
    await runWasmSort();
    
    // Create and save session
    const sessionParams = {
        size,
        seed: seedStr,
        redProb,
        duplicateProb: duplicateProbValue,
        defectNoSwap: defectNoSwapValue
    };
    const session = createSession(sessionParams, sortResult, originalArray);
    currentSessionId = session.id;
    saveSession(session);
    
    generateBtn.textContent = 'Generate';
    generateBtn.disabled = false;
    setPlaybackButtonsEnabled(true);
    startBtn.textContent = '▶ Play';
}

// Helper to enable/disable playback buttons
function setPlaybackButtonsEnabled(enabled) {
    startBtn.disabled = !enabled;
    stepBtn.disabled = !enabled;
    resetBtn.disabled = !enabled;
}

// Reset playback state (keeps sortResult)
function resetPlaybackState() {
    isRunning = false;
    iteration = 0;
    swapCount = 0;
    defectCount = 0;
    stabilityViolations = 0;
    currentSwaps = { RR: 0, GG: 0, RG: 0 };
    history = {
        iterations: [],
        sortedness: [],
        redAvgPos: [],
        greenAvgPos: [],
        clustering: [],
        swapsRR: [],
        swapsGG: [],
        swapsRG: [],
        separation: [],
        stability: [],
        defects: []
    };
    playbackIndex = 0;
    clearCheckpoints();
    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
    if (playbackInterval) {
        clearTimeout(playbackInterval);
        playbackInterval = null;
    }
}

// Full reset including sortResult
function resetState() {
    resetPlaybackState();
    sortResult = null;
    startBtn.textContent = '▶ Play';
}

// Reset playback to beginning (keeps precomputed sort)
function resetPlayback() {
    stopPlayback();
    array = originalArray.map(item => ({ ...item }));
    resetPlaybackState();
    startBtn.textContent = '▶ Play';
    renderArray();
    updateStats();
    recordHistory();
    updateCharts();
}

// Render array
// Initialize canvas
function initCanvas() {
    canvas = arrayCanvas;
    ctx = canvas.getContext('2d');
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
}

function resizeCanvas() {
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const width = rect.width - 30;
    const height = 180;
    ctx = setupRetinaCanvas(canvas, width, height);
}

// Render array using canvas (much faster than DOM)
function renderArray() {
    if (!ctx || !array.length) return;
    
    // Use logical dimensions (CSS pixels), not physical pixels
    const width = parseInt(canvas.style.width) || canvas.width;
    const height = parseInt(canvas.style.height) || canvas.height;
    const n = array.length;
    const maxValue = Math.max(...array.map(item => item.value), 1);
    
    // Clear canvas
    ctx.fillStyle = '#16213e';
    ctx.fillRect(0, 0, width, height);
    
    // Calculate bar dimensions
    const barWidth = Math.max(1, width / n);
    const gap = n > 500 ? 0 : (n > 100 ? 0.5 : 1);
    const effectiveBarWidth = Math.max(1, barWidth - gap);
    
    // Draw bars
    for (let i = 0; i < n; i++) {
        const item = array[i];
        const barHeight = (item.value / maxValue) * (height - 10);
        const x = i * barWidth;
        const y = height - barHeight;
        
        // Color based on item color
        if (item.color === 'red') {
            ctx.fillStyle = '#ff4466';
        } else {
            ctx.fillStyle = '#00ff88';
        }
        
        ctx.fillRect(x, y, effectiveBarWidth, barHeight);
    }
    
    // Draw value labels for small arrays
    if (n <= 40) {
        ctx.fillStyle = '#fff';
        ctx.font = `${Math.min(10, barWidth * 0.8)}px sans-serif`;
        ctx.textAlign = 'center';
        for (let i = 0; i < n; i++) {
            const item = array[i];
            const barHeight = (item.value / maxValue) * (height - 10);
            const x = i * barWidth + effectiveBarWidth / 2;
            const y = height - barHeight + 12;
            if (barHeight > 15) {
                ctx.fillText(item.value.toString(), x, y);
            }
        }
    }
}

// Update stats display
function updateStats() {
    document.getElementById('iterationCount').textContent = iteration;
    document.getElementById('swapCount').textContent = swapCount;
    document.getElementById('sortedness').textContent = calculateSortedness(array) + '%';
    
    const separation = calculateSeparation(array);
    document.getElementById('colorSeparation').textContent = separation.toFixed(1);
    
    const stability = calculateStability(array);
    document.getElementById('stabilityScore').textContent = (stability * 100).toFixed(0) + '%';
    
    // Show/hide defect stat based on whether defects are enabled
    const defectStat = document.getElementById('defectStat');
    const noSwapProb = parseInt(defectNoSwap?.value || 0);
    if (noSwapProb > 0 || defectCount > 0) {
        defectStat.style.display = 'block';
        document.getElementById('defectCount').textContent = defectCount;
    } else {
        defectStat.style.display = 'none';
    }
}

// Record history
function recordHistory() {
    history.iterations.push(iteration);
    history.sortedness.push(calculateSortedness(array));
    history.redAvgPos.push(calculateAvgPosition(array, 'red'));
    history.greenAvgPos.push(calculateAvgPosition(array, 'green'));
    history.clustering.push(calculateClustering(array));
    history.swapsRR.push(currentSwaps.RR);
    history.swapsGG.push(currentSwaps.GG);
    history.swapsRG.push(currentSwaps.RG);
    history.separation.push(calculateSeparation(array));
    history.stability.push(calculateStability(array));
    history.defects.push(defectCount);
}

// Update charts
// Sample data for charts when there are many points
function sampleData(data, maxPoints = 200) {
    if (data.length <= maxPoints) return data;
    const step = Math.ceil(data.length / maxPoints);
    return data.filter((_, i) => i % step === 0 || i === data.length - 1);
}

function sampleIndices(labels, maxPoints = 200) {
    if (labels.length <= maxPoints) return labels;
    const step = Math.ceil(labels.length / maxPoints);
    return labels.filter((_, i) => i % step === 0 || i === labels.length - 1);
}

// Draw bar chart using canvas (for swap rate)
function drawBarChart(el, data, labels, colors) {
    if (!el) return;
    
    // Get or create canvas
    let canvas = el.querySelector('canvas');
    if (!canvas) {
        canvas = document.createElement('canvas');
        el.appendChild(canvas);
    }
    
    const width = el.offsetWidth || 350;
    const height = 160;
    const ctx = setupRetinaCanvas(canvas, width, height);
    ctx.fillStyle = '#16213e';
    ctx.fillRect(0, 0, width, height);
    
    const maxVal = Math.max(...data, 1);
    const barCount = data.length;
    const padding = 40;
    const barWidth = (width - padding * 2) / barCount - 10;
    
    // Draw bars
    data.forEach((val, i) => {
        const barHeight = (val / maxVal) * (height - 60);
        const x = padding + i * (barWidth + 10);
        const y = height - 30 - barHeight;
        
        ctx.fillStyle = colors[i];
        ctx.fillRect(x, y, barWidth, barHeight);
        
        // Label
        ctx.fillStyle = '#ccc';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(labels[i], x + barWidth / 2, height - 10);
        ctx.fillText(val.toString(), x + barWidth / 2, y - 5);
    });
}

// Draw scatter chart using canvas (for correlation)
function drawScatterChart(el, redData, greenData) {
    if (!el) return;
    
    // Get or create canvas
    let canvas = el.querySelector('canvas');
    if (!canvas) {
        canvas = document.createElement('canvas');
        el.appendChild(canvas);
    }
    
    const width = el.offsetWidth || 350;
    const height = 160;
    const ctx = setupRetinaCanvas(canvas, width, height);
    ctx.fillStyle = '#16213e';
    ctx.fillRect(0, 0, width, height);
    
    const allPoints = [...redData, ...greenData];
    if (allPoints.length === 0) return;
    
    const maxX = Math.max(...allPoints.map(p => p.x), 1);
    const maxY = Math.max(...allPoints.map(p => p.y), 1);
    const padding = 30;
    
    // Scale functions
    const scaleX = x => padding + (x / maxX) * (width - padding * 2);
    const scaleY = y => height - padding - (y / maxY) * (height - padding * 2);
    
    // Draw points
    const radius = Math.max(2, Math.min(6, 200 / allPoints.length));
    
    ctx.fillStyle = 'rgba(255, 68, 102, 0.7)';
    redData.forEach(p => {
        ctx.beginPath();
        ctx.arc(scaleX(p.x), scaleY(p.y), radius, 0, Math.PI * 2);
        ctx.fill();
    });
    
    ctx.fillStyle = 'rgba(0, 255, 136, 0.7)';
    greenData.forEach(p => {
        ctx.beginPath();
        ctx.arc(scaleX(p.x), scaleY(p.y), radius, 0, Math.PI * 2);
        ctx.fill();
    });
    
    // Axis labels
    ctx.fillStyle = '#666';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Position', width / 2, height - 5);
    
    ctx.save();
    ctx.translate(10, height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Value', 0, 0);
    ctx.restore();
}

function updateCharts() {
    const maxPoints = 200; // Limit chart points for performance
    
    // uPlot uses [xValues, ...ySeriesValues] format
    // Sortedness chart
    if (charts.sortedness && history.iterations.length > 0) {
        const xs = sampleIndices(history.iterations, maxPoints);
        const ys = sampleData(history.sortedness, maxPoints);
        charts.sortedness.setData([xs, ys]);
    }

    // Color position chart
    if (charts.colorPosition && history.iterations.length > 0) {
        const xs = sampleIndices(history.iterations, maxPoints);
        const redPos = sampleData(history.redAvgPos, maxPoints).map(v => v ?? 0);
        const greenPos = sampleData(history.greenAvgPos, maxPoints).map(v => v ?? 0);
        charts.colorPosition.setData([xs, redPos, greenPos]);
    }

    // Clustering chart
    if (charts.clustering && history.iterations.length > 0) {
        const xs = sampleIndices(history.iterations, maxPoints);
        const ys = sampleData(history.clustering, maxPoints);
        charts.clustering.setData([xs, ys]);
    }

    // Swap rate chart (bar chart)
    const totalRR = history.swapsRR.reduce((a, b) => a + b, 0);
    const totalGG = history.swapsGG.reduce((a, b) => a + b, 0);
    const totalRG = history.swapsRG.reduce((a, b) => a + b, 0);
    drawBarChart(
        charts.swapRate?.el,
        [totalRR, totalGG, totalRG],
        ['Red-Red', 'Green-Green', 'Red-Green'],
        ['rgba(255, 68, 102, 0.8)', 'rgba(0, 255, 136, 0.8)', 'rgba(255, 170, 0, 0.8)']
    );

    // Correlation chart (scatter of current array) - sample for large arrays
    const sampleStep = array.length > 500 ? Math.ceil(array.length / 500) : 1;
    const redData = [];
    const greenData = [];
    array.forEach((item, idx) => {
        if (idx % sampleStep !== 0) return;
        const point = { x: idx, y: item.value };
        if (item.color === 'red') redData.push(point);
        else greenData.push(point);
    });
    drawScatterChart(charts.correlation?.el, redData, greenData);

    // Stability chart
    if (charts.stability && history.iterations.length > 0) {
        const xs = sampleIndices(history.iterations, maxPoints);
        const ys = sampleData(history.stability, maxPoints);
        charts.stability.setData([xs, ys]);
    }

    // Update analysis
    updateAnalysis();
}

// ============================================
// WASM-BASED SORT WITH PLAYBACK
// ============================================

// Get delay based on speed for playback
function getPlaybackDelay() {
    const speed = parseInt(speedInput.value);
    if (speed >= 180) return 0;      // instant - no delay
    if (speed >= 150) return 1;      // very fast
    if (speed >= 100) return 10;     // fast  
    if (speed >= 50) return 50;      // medium
    return 200;                       // slow
}

// How many iterations to skip per frame at high speeds
function getIterationsPerFrame() {
    const speed = parseInt(speedInput.value);
    if (speed >= 180) return Infinity; // all at once
    if (speed >= 150) return 100;
    if (speed >= 130) return 20;
    if (speed >= 100) return 5;
    return 1;
}

// Run the sort via WASM and store results for playback
async function runWasmSort() {
    const noSwapProb = parseInt(defectNoSwap?.value || 0) / 100;
    
    // Convert array to format WASM expects
    const wasmArray = array.map(item => ({
        value: item.value,
        color: item.color,
        original_index: item.originalIndex
    }));
    
    // Try to use worker for non-blocking sort
    if (sortWorker) {
        return new Promise((resolve) => {
            sortResolve = resolve;
            sortWorker.postMessage({
                type: 'sort',
                payload: { array: wasmArray, noSwapProb }
            });
        }).then(result => {
            sortResult = result;
            playbackIndex = 0;
            return result;
        });
    } else {
        // Fallback to main thread
        if (!wasmReady) {
            await wasmInitPromise;
        }
        sortResult = wasm_run_sort(wasmArray, noSwapProb);
        playbackIndex = 0;
        return sortResult;
    }
}

// Replay the array state up to a specific iteration by applying swaps
// Cache for array states at checkpoints (every N iterations)
let arrayCheckpoints = new Map();
const CHECKPOINT_INTERVAL = 100;

function replayArrayToIteration(iterIndex) {
    // Find nearest checkpoint before iterIndex
    let startIter = 0;
    let checkpointIter = 0;
    
    for (const [iter, _] of arrayCheckpoints) {
        if (iter <= iterIndex && iter > checkpointIter) {
            checkpointIter = iter;
        }
    }
    
    if (checkpointIter > 0 && arrayCheckpoints.has(checkpointIter)) {
        // Start from checkpoint
        array = arrayCheckpoints.get(checkpointIter).map(item => ({ ...item }));
        startIter = checkpointIter + 1;
    } else {
        // Start from original
        array = originalArray.map(item => ({ ...item }));
        startIter = 0;
    }
    
    // Apply swaps from startIter to iterIndex
    for (let i = startIter; i <= iterIndex && i < sortResult.iterations.length; i++) {
        const iter = sortResult.iterations[i];
        for (const [a, b] of iter.swaps) {
            [array[a], array[b]] = [array[b], array[a]];
        }
        
        // Save checkpoint
        if ((i + 1) % CHECKPOINT_INTERVAL === 0 && !arrayCheckpoints.has(i)) {
            arrayCheckpoints.set(i, array.map(item => ({ ...item })));
        }
    }
}

function clearCheckpoints() {
    arrayCheckpoints.clear();
}

// Apply a specific iteration's state to the display
function applyIteration(iterIndex) {
    if (!sortResult || iterIndex >= sortResult.iterations.length) return false;
    
    const iter = sortResult.iterations[iterIndex];
    
    // Replay array state to this iteration
    replayArrayToIteration(iterIndex);
    
    // Update metrics from this iteration
    iteration = iter.iteration;
    
    // Accumulate swaps and defects up to this point
    let totalSwaps = 0;
    let totalDefects = 0;
    for (let i = 0; i <= iterIndex; i++) {
        totalSwaps += sortResult.iterations[i].swaps_this_iter;
        totalDefects += sortResult.iterations[i].defects_this_iter;
    }
    swapCount = totalSwaps;
    defectCount = totalDefects;
    
    // Record to history if not already there
    if (history.iterations.length <= iterIndex) {
        history.iterations.push(iter.iteration);
        history.sortedness.push(iter.metrics.sortedness);
        history.redAvgPos.push(iter.metrics.red_avg_pos);
        history.greenAvgPos.push(iter.metrics.green_avg_pos);
        history.clustering.push(iter.metrics.clustering);
        history.stability.push(iter.metrics.stability);
        history.separation.push(iter.metrics.separation);
        history.swapsRR.push(iter.swaps_rr);
        history.swapsGG.push(iter.swaps_gg);
        history.swapsRG.push(iter.swaps_rg);
        history.defects.push(iter.defects_this_iter);
    }
    
    return true;
}

// Apply final sorted state
// Apply final sorted state (used for instant mode)
function applyFinalState() {
    if (!sortResult) return;
    
    // Only apply if we haven't already played through
    const lastIterIndex = sortResult.iterations.length - 1;
    
    // Update array to final sorted state
    array = sortResult.array.map((item, idx) => ({
        value: item.value,
        color: item.color,
        id: idx,
        originalIndex: item.original_index
    }));
    
    // Only add history entries that haven't been added yet
    for (let i = history.iterations.length; i <= lastIterIndex; i++) {
        const iter = sortResult.iterations[i];
        history.iterations.push(iter.iteration);
        history.sortedness.push(iter.metrics.sortedness);
        history.redAvgPos.push(iter.metrics.red_avg_pos);
        history.greenAvgPos.push(iter.metrics.green_avg_pos);
        history.clustering.push(iter.metrics.clustering);
        history.stability.push(iter.metrics.stability);
        history.separation.push(iter.metrics.separation);
        history.swapsRR.push(iter.swaps_rr);
        history.swapsGG.push(iter.swaps_gg);
        history.swapsRG.push(iter.swaps_rg);
        history.defects.push(iter.defects_this_iter);
    }
    
    swapCount = sortResult.total_swaps;
    defectCount = sortResult.total_defects;
    iteration = sortResult.iterations.length;
    playbackIndex = lastIterIndex;
}

// Playback animation loop
function playbackStep() {
    if (!isRunning || !sortResult) {
        return;
    }
    
    const itersPerFrame = getIterationsPerFrame();
    const delay = getPlaybackDelay();
    
    if (itersPerFrame === Infinity) {
        // Instant mode - apply everything at once
        applyFinalState();
        renderArray();
        updateStats();
        updateCharts();
        stopPlayback();
        return;
    }
    
    // Advance by itersPerFrame iterations
    const targetIndex = Math.min(playbackIndex + itersPerFrame, sortResult.iterations.length - 1);
    
    // Apply the target iteration
    applyIteration(targetIndex);
    playbackIndex = targetIndex;
    
    // Update display
    renderArray();
    updateStats();
    updateCharts();
    
    // Check if done
    if (playbackIndex >= sortResult.iterations.length - 1) {
        stopPlayback();
        return;
    }
    
    // Schedule next frame
    if (delay === 0) {
        animationId = requestAnimationFrame(playbackStep);
    } else {
        playbackInterval = setTimeout(() => {
            animationId = requestAnimationFrame(playbackStep);
        }, delay);
    }
}

// Stop playback
function stopPlayback() {
    isRunning = false;
    startBtn.textContent = '▶ Play';
    if (playbackInterval) {
        clearTimeout(playbackInterval);
        playbackInterval = null;
    }
    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
}

// Playback controls
// Play/Pause toggle - just controls playback, no computation
function toggleSort() {
    if (!sortResult) {
        // No sort computed yet, shouldn't happen but handle gracefully
        console.warn('No sort result available - click Generate first');
        return;
    }
    
    if (isRunning) {
        stopPlayback();
        return;
    }
    
    // If already at the end, reset to beginning first
    if (playbackIndex >= sortResult.iterations.length - 1) {
        resetPlayback();
    }
    
    // Start playback
    isRunning = true;
    startBtn.textContent = '⏸ Pause';
    playbackStep();
}

// Step through one iteration - just advances playback, no computation
function stepSort() {
    if (!sortResult) {
        console.warn('No sort result available - click Generate first');
        return;
    }
    
    stopPlayback();
    
    // Advance one iteration if not at end
    if (playbackIndex < sortResult.iterations.length - 1) {
        playbackIndex++;
        applyIteration(playbackIndex);
        renderArray();
        updateStats();
        updateCharts();
    }
}

// Event listeners
generateBtn.addEventListener('click', generateArray);
startBtn.addEventListener('click', toggleSort);
stepBtn.addEventListener('click', stepSort);
resetBtn.addEventListener('click', resetPlayback);
speedInput.addEventListener('input', () => {
    const speed = parseInt(speedInput.value);
    const label = document.getElementById('speedLabel');
    if (label) {
        if (speed >= 150) label.textContent = 'INSTANT';
        else if (speed >= 100) label.textContent = 'FAST';
        else label.textContent = speed;
    }
});

// Update analysis text
function updateAnalysis() {
    const analysisDiv = document.getElementById('analysisText');
    if (!analysisDiv) return;

    const redValues = array.filter(item => item.color === 'red').map(item => item.value);
    const greenValues = array.filter(item => item.color === 'green').map(item => item.value);
    
    const redAvgValue = redValues.length > 0 ? redValues.reduce((a,b) => a+b, 0) / redValues.length : 0;
    const greenAvgValue = greenValues.length > 0 ? greenValues.reduce((a,b) => a+b, 0) / greenValues.length : 0;
    
    const correlation = calculateCorrelation(originalArray);
    const currentSep = history.separation.length > 0 ? history.separation[history.separation.length - 1] : 0;
    const initialSep = history.separation.length > 0 ? history.separation[0] : 0;
    
    const totalSwaps = swapCount;
    const finalStability = history.stability.length > 0 ? history.stability[history.stability.length - 1] : 1;
    const sortedPct = calculateSortedness(array);
    
    // Correlation insight
    let correlationText = '';
    if (Math.abs(correlation) > 0.15) {
        const direction = correlation > 0 ? 'positive' : 'negative';
        const movement = correlation > 0 
            ? 'green migrates right (higher), red migrates left (lower)'
            : 'red migrates right (higher), green migrates left (lower)';
        correlationText = `<span class="highlight">${direction}</span> correlation (${correlation.toFixed(2)}): ${movement}`;
    } else {
        correlationText = `<span class="highlight">weak</span> correlation (${correlation.toFixed(2)}): colors distributed randomly across values`;
    }
    
    // Separation change
    const sepChange = currentSep - initialSep;
    const sepText = sepChange > 0.5 ? `increased by ${sepChange.toFixed(1)}` 
                  : sepChange < -0.5 ? `decreased by ${Math.abs(sepChange).toFixed(1)}`
                  : 'relatively stable';
    
    let analysis = `
        <p><strong>Color-Value Correlation:</strong> ${correlationText}</p>
        <p><strong>Color Separation:</strong> ${sepText} (${initialSep.toFixed(1)} → ${currentSep.toFixed(1)})</p>
        <p><strong>Stats:</strong> ${redValues.length} red (avg ${redAvgValue.toFixed(0)}), ${greenValues.length} green (avg ${greenAvgValue.toFixed(0)}), ${totalSwaps} swaps</p>
    `;
    
    if (finalStability < 1) {
        analysis += `<p class="warning"><strong>Stability:</strong> ${(finalStability * 100).toFixed(0)}% — ${stabilityViolations} duplicate pairs changed order</p>`;
    }
    
    if (defectCount > 0) {
        analysis += `<p class="warning"><strong>Defects:</strong> ${defectCount} skipped swaps${sortedPct < 100 ? ' — sort incomplete!' : ' — still reached 100% sorted'}</p>`;
    }
    
    if (sortedPct === 100 && defectCount === 0 && finalStability === 1) {
        analysis += `<p class="success">✓ Sort complete, stable, no defects</p>`;
    }
    
    analysisDiv.innerHTML = analysis;
}

// Initialize
initCanvas();
initCharts();
generateArray();
