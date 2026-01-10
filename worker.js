// Web Worker for WASM sort computation
import init, { run_sort } from './bubble_sort_wasm.js';

let wasmReady = false;

// Initialize WASM
init().then(() => {
    wasmReady = true;
    postMessage({ type: 'ready' });
});

// Handle messages from main thread
onmessage = async (e) => {
    const { type, payload } = e.data;
    
    if (type === 'sort') {
        if (!wasmReady) {
            await init();
            wasmReady = true;
        }
        
        const { array, noSwapProb } = payload;
        
        // Run the sort
        const result = run_sort(array, noSwapProb);
        
        // Send result back
        postMessage({ type: 'sortComplete', payload: result });
    }
};
