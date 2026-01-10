// Import WASM module
import init, { generate_array as wasm_generate_array, run_sort as wasm_run_sort } from './bubble_sort_wasm.js';

// WASM initialization
let wasmReady = false;
init().then(() => {
    wasmReady = true;
    console.log('WASM module loaded');
});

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
let sortingGenerator = null;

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

// DOM elements
const arrayDisplay = document.getElementById('arrayDisplay');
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
function initCharts() {
    const chartOptions = {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 0 },
        scales: {
            x: {
                grid: { color: '#333' },
                ticks: { color: '#888' }
            },
            y: {
                grid: { color: '#333' },
                ticks: { color: '#888' }
                // No beginAtZero - let it auto-scale
            }
        },
        plugins: {
            legend: {
                labels: { color: '#ccc' }
            }
        }
    };

    charts.sortedness = new Chart(document.getElementById('sortednessChart'), {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: 'Sortedness %',
                data: [],
                borderColor: '#00d9ff',
                backgroundColor: 'rgba(0, 217, 255, 0.1)',
                fill: true,
                tension: 0.1
            }]
        },
        options: { ...chartOptions, scales: { ...chartOptions.scales, y: { ...chartOptions.scales.y, min: 0, max: 100 } } }
    });

    charts.colorPosition = new Chart(document.getElementById('colorPositionChart'), {
        type: 'line',
        data: {
            labels: [],
            datasets: [
                {
                    label: 'Red Avg Position',
                    data: [],
                    borderColor: '#ff4466',
                    tension: 0.1
                },
                {
                    label: 'Green Avg Position',
                    data: [],
                    borderColor: '#00ff88',
                    tension: 0.1
                }
            ]
        },
        options: chartOptions
    });

    charts.clustering = new Chart(document.getElementById('clusteringChart'), {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: 'Clustering Index',
                data: [],
                borderColor: '#ffaa00',
                backgroundColor: 'rgba(255, 170, 0, 0.1)',
                fill: true,
                tension: 0.1
            }]
        },
        options: chartOptions
    });

    charts.swapRate = new Chart(document.getElementById('swapRateChart'), {
        type: 'bar',
        data: {
            labels: ['Red-Red', 'Green-Green', 'Red-Green'],
            datasets: [{
                label: 'Total Swaps',
                data: [0, 0, 0],
                backgroundColor: ['rgba(255, 68, 102, 0.7)', 'rgba(0, 255, 136, 0.7)', 'rgba(255, 170, 0, 0.7)'],
                borderColor: ['#ff4466', '#00ff88', '#ffaa00'],
                borderWidth: 1
            }]
        },
        options: chartOptions
    });

    charts.correlation = new Chart(document.getElementById('correlationChart'), {
        type: 'scatter',
        data: {
            datasets: [
                {
                    label: 'Red Numbers',
                    data: [],
                    backgroundColor: 'rgba(255, 68, 102, 0.8)',
                    pointRadius: 8
                },
                {
                    label: 'Green Numbers',
                    data: [],
                    backgroundColor: 'rgba(0, 255, 136, 0.8)',
                    pointRadius: 8
                }
            ]
        },
        options: {
            ...chartOptions,
            scales: {
                x: {
                    title: { display: true, text: 'Position', color: '#888' },
                    grid: { color: '#333' },
                    ticks: { color: '#888' }
                },
                y: {
                    title: { display: true, text: 'Value', color: '#888' },
                    grid: { color: '#333' },
                    ticks: { color: '#888' }
                }
            }
        }
    });

    charts.stability = new Chart(document.getElementById('stabilityChart'), {
        type: 'line',
        data: {
            labels: [],
            datasets: [
                {
                    label: 'Stability',
                    data: [],
                    borderColor: '#00ffff',
                    backgroundColor: 'rgba(0, 255, 255, 0.1)',
                    fill: true,
                    tension: 0.1
                }
            ]
        },
        options: chartOptions
    });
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
function generateArray() {
    const size = parseInt(arraySizeInput.value);
    const seedStr = seedInput.value || 'default';
    const redProb = parseFloat(redProbInput.value);
    const duplicateProb = parseInt(duplicateProbInput?.value || 0) / 100;
    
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
    resetState();
    renderArray();
    updateStats();
    recordHistory();
    updateCharts();
}

// Reset state
function resetState() {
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
    sortingGenerator = null;
    startBtn.textContent = '▶ Start Sort';
    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
}

// Reset to original
function resetToOriginal() {
    array = originalArray.map(item => ({ ...item }));
    resetState();
    renderArray();
    updateStats();
    recordHistory();
    updateCharts();
}

// Render array
function renderArray(comparing = [], swapping = []) {
    const maxValue = Math.max(...array.map(item => item.value));
    const containerWidth = arrayDisplay.offsetWidth - 20;
    const gap = array.length > 100 ? 0 : 1;
    const barWidth = Math.max(2, Math.floor((containerWidth - gap * array.length) / array.length));
    const showValues = array.length <= 30;
    
    // Toggle value display class
    if (showValues) {
        arrayDisplay.classList.add('show-values');
    } else {
        arrayDisplay.classList.remove('show-values');
    }
    
    arrayDisplay.innerHTML = array.map((item, idx) => {
        const height = (item.value / maxValue) * 180;
        const isComparing = comparing.includes(idx);
        const isSwapping = swapping.includes(idx);
        const gradient = item.color === 'red' 
            ? 'linear-gradient(to top, #ff4466, #ff6688)'
            : 'linear-gradient(to top, #00ff88, #44ffaa)';
        
        let classes = 'bar';
        if (isComparing) classes += ' comparing';
        if (isSwapping) classes += ' swapping';
        
        return `
            <div class="${classes}" style="
                height: ${height}px;
                width: ${barWidth}px;
                background: ${gradient};
            ">
                <span class="bar-value">${item.value}</span>
            </div>
        `;
    }).join('');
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
function updateCharts() {
    // Sortedness chart
    charts.sortedness.data.labels = history.iterations;
    charts.sortedness.data.datasets[0].data = history.sortedness;
    charts.sortedness.update('none');

    // Color position chart
    charts.colorPosition.data.labels = history.iterations;
    charts.colorPosition.data.datasets[0].data = history.redAvgPos;
    charts.colorPosition.data.datasets[1].data = history.greenAvgPos;
    charts.colorPosition.update('none');

    // Clustering chart
    charts.clustering.data.labels = history.iterations;
    charts.clustering.data.datasets[0].data = history.clustering;
    charts.clustering.update('none');

    // Swap rate chart
    const totalRR = history.swapsRR.reduce((a, b) => a + b, 0);
    const totalGG = history.swapsGG.reduce((a, b) => a + b, 0);
    const totalRG = history.swapsRG.reduce((a, b) => a + b, 0);
    charts.swapRate.data.datasets[0].data = [totalRR, totalGG, totalRG];
    charts.swapRate.update('none');

    // Correlation chart (scatter of current array)
    const redData = [];
    const greenData = [];
    array.forEach((item, idx) => {
        const point = { x: idx, y: item.value };
        if (item.color === 'red') redData.push(point);
        else greenData.push(point);
    });
    charts.correlation.data.datasets[0].data = redData;
    charts.correlation.data.datasets[1].data = greenData;
    charts.correlation.update('none');

    // Stability chart
    charts.stability.data.labels = history.iterations;
    charts.stability.data.datasets[0].data = history.stability;
    charts.stability.update('none');

    // Update analysis
    updateAnalysis();
}

// Bubble sort generator with defect injection
// Key insight: separate "needsSwap" (correctness check) from "didSwap" (actual action)
// Early termination only when needsSwap is false (array is truly sorted)
// 
// With defects, we keep iterating until a full pass finds NO out-of-order pairs.
// This guarantees correctness at the cost of potentially more iterations.
function* bubbleSortGenerator() {
    const n = array.length;
    const rng = mulberry32(Date.now()); // Random for defect injection
    
    const noSwapProb = parseInt(defectNoSwap?.value || 0) / 100;
    
    while (true) {
        let needsSwap = false;  // Tracks if any pair was out of order
        currentSwaps = { RR: 0, GG: 0, RG: 0 };
        
        // Scan ALL adjacent pairs every pass
        for (let j = 0; j < n - 1; j++) {
            // Yield for comparison visualization
            yield { type: 'compare', indices: [j, j + 1] };
            
            // Check if swap is needed (independent of whether we'll actually do it)
            const shouldSwap = array[j].value > array[j + 1].value;
            
            if (shouldSwap) {
                needsSwap = true;  // Array is not yet sorted
                
                // DEFECT: Don't swap when we should (but we still know we needed to)
                const defectTriggered = rng() < noSwapProb;
                if (defectTriggered) {
                    defectCount++;
                    // Skip the actual swap, but needsSwap is already true
                    continue;
                }
                
                // Track swap by color
                const color1 = array[j].color;
                const color2 = array[j + 1].color;
                if (color1 === 'red' && color2 === 'red') currentSwaps.RR++;
                else if (color1 === 'green' && color2 === 'green') currentSwaps.GG++;
                else currentSwaps.RG++;
                
                // Perform the swap
                [array[j], array[j + 1]] = [array[j + 1], array[j]];
                swapCount++;
                
                yield { type: 'swap', indices: [j, j + 1] };
            }
        }
        
        iteration++;
        stabilityViolations = countColorStabilityIssues(array);
        recordHistory();
        yield { type: 'iteration' };
        
        // ONLY terminate when a full pass finds NO out-of-order pairs
        // This is the correctness guarantee: array is truly sorted
        if (!needsSwap) {
            break;
        }
    }
    
    yield { type: 'done' };
}

// Get delay based on speed
function getDelay() {
    const speed = parseInt(speedInput.value);
    // Exponential scale: 1=500ms, 50=50ms, 100=1ms, 150=0ms (instant)
    if (speed >= 150) return 0;
    if (speed >= 100) return Math.max(1, 10 - (speed - 100) * 0.2);
    return Math.max(1, 500 * Math.pow(0.96, speed));
}

// How many steps to batch at high speeds
function getStepBatch() {
    const speed = parseInt(speedInput.value);
    if (speed >= 150) return 1000; // instant
    if (speed >= 130) return 100;
    if (speed >= 110) return 20;
    if (speed >= 100) return 5;
    return 1;
}

// Run animation step
function runStep() {
    if (!sortingGenerator) {
        sortingGenerator = bubbleSortGenerator();
    }
    
    const result = sortingGenerator.next();
    
    if (result.done || result.value.type === 'done') {
        isRunning = false;
        startBtn.textContent = '▶ Start Sort';
        renderArray();
        updateStats();
        updateCharts();
        return false;
    }
    
    const { type, indices } = result.value;
    const speed = parseInt(speedInput.value);
    const isInstant = speed >= 150;
    
    if (type === 'compare') {
        if (!isInstant) renderArray(indices);
    } else if (type === 'swap') {
        if (!isInstant) renderArray([], indices);
    } else if (type === 'iteration') {
        // Always update on iteration boundaries, but throttle for instant mode
        if (!isInstant || iteration % 10 === 0) {
            updateStats();
            updateCharts();
            renderArray();
        }
    }
    
    return true;
}

// Animation loop
function animate() {
    if (!isRunning) return;
    
    const batch = getStepBatch();
    let shouldContinue = true;
    
    for (let i = 0; i < batch && shouldContinue && isRunning; i++) {
        shouldContinue = runStep();
    }
    
    if (shouldContinue && isRunning) {
        const delay = getDelay();
        if (delay === 0) {
            animationId = requestAnimationFrame(animate);
        } else {
            setTimeout(() => {
                animationId = requestAnimationFrame(animate);
            }, delay);
        }
    }
}

// Run instant sort via WASM
function runInstantSort() {
    if (!wasmReady) {
        console.warn('WASM not ready, falling back to JS');
        return false;
    }
    
    const noSwapProb = parseInt(defectNoSwap?.value || 0) / 100;
    
    // Convert array to format WASM expects
    const wasmArray = array.map(item => ({
        value: item.value,
        color: item.color,
        original_index: item.originalIndex
    }));
    
    const result = wasm_run_sort(wasmArray, noSwapProb);
    
    // Update array from result
    array = result.array.map((item, idx) => ({
        value: item.value,
        color: item.color,
        id: idx,
        originalIndex: item.original_index
    }));
    
    // Update history from iterations
    result.iterations.forEach((iter, i) => {
        iteration = iter.iteration;
        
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
    });
    
    swapCount = result.total_swaps;
    defectCount = result.total_defects;
    stabilityViolations = 0; // WASM handles this internally
    
    renderArray();
    updateStats();
    updateCharts();
    
    return true;
}

// Start/pause
function toggleSort() {
    if (isRunning) {
        isRunning = false;
        startBtn.textContent = '▶ Start Sort';
    } else {
        if (calculateSortedness(array) === 100) {
            // Already sorted, reset first
            resetToOriginal();
        }
        
        const speed = parseInt(speedInput.value);
        
        // Use WASM for instant mode (speed >= 150)
        if (speed >= 150 && wasmReady) {
            startBtn.textContent = '⏳ Running...';
            startBtn.disabled = true;
            
            // Use setTimeout to allow UI to update
            setTimeout(() => {
                runInstantSort();
                startBtn.textContent = '▶ Start Sort';
                startBtn.disabled = false;
            }, 10);
        } else {
            isRunning = true;
            startBtn.textContent = '⏸ Pause';
            animate();
        }
    }
}

// Step through
function stepSort() {
    if (isRunning) {
        isRunning = false;
        startBtn.textContent = '▶ Start Sort';
    }
    
    if (!sortingGenerator) {
        sortingGenerator = bubbleSortGenerator();
    }
    
    // Run multiple steps until we hit an iteration or done
    let keepGoing = true;
    while (keepGoing) {
        keepGoing = runStep();
        if (!sortingGenerator) break;
        
        // Peek at what happened
        const sortednessNow = calculateSortedness(array);
        if (sortednessNow === 100) break;
    }
}

// Event listeners
generateBtn.addEventListener('click', generateArray);
startBtn.addEventListener('click', toggleSort);
stepBtn.addEventListener('click', stepSort);
resetBtn.addEventListener('click', resetToOriginal);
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
initCharts();
generateArray();
