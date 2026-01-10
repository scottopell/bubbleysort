use wasm_bindgen::prelude::*;
use serde::{Deserialize, Serialize};

/// Seeded random number generator (mulberry32)
struct Rng {
    state: u32,
}

impl Rng {
    fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    fn next(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }

    fn next_bool(&mut self, probability: f64) -> bool {
        self.next() < probability
    }
}

/// Hash a string seed to a number
fn hash_seed(s: &str) -> u32 {
    let mut hash: i32 = 0;
    for c in s.chars() {
        hash = ((hash << 5).wrapping_sub(hash)).wrapping_add(c as i32);
    }
    hash.unsigned_abs()
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Element {
    pub value: u32,
    pub color: String,  // "red" or "green"
    pub original_index: usize,
}

#[derive(Serialize, Deserialize)]
pub struct SortMetrics {
    pub sortedness: f64,
    pub red_avg_pos: f64,
    pub green_avg_pos: f64,
    pub clustering: f64,
    pub stability: f64,
    pub separation: f64,
}

#[derive(Serialize, Deserialize)]
pub struct IterationResult {
    pub iteration: usize,
    pub swaps_this_iter: usize,
    pub defects_this_iter: usize,
    pub swaps_rr: usize,
    pub swaps_gg: usize,
    pub swaps_rg: usize,
    pub metrics: SortMetrics,
    pub swaps: Vec<(usize, usize)>,  // List of (i, j) swaps performed this iteration
}

#[derive(Serialize, Deserialize)]
pub struct SortResult {
    pub array: Vec<Element>,
    pub iterations: Vec<IterationResult>,
    pub total_swaps: usize,
    pub total_defects: usize,
    pub final_metrics: SortMetrics,
}

fn calculate_sortedness(arr: &[Element]) -> f64 {
    if arr.len() <= 1 {
        return 100.0;
    }
    let mut inversions = 0usize;
    let max_inversions = (arr.len() * (arr.len() - 1)) / 2;
    
    for i in 0..arr.len() {
        for j in (i + 1)..arr.len() {
            if arr[i].value > arr[j].value {
                inversions += 1;
            }
        }
    }
    
    (1.0 - (inversions as f64 / max_inversions as f64)) * 100.0
}

fn calculate_avg_position(arr: &[Element], color: &str) -> f64 {
    let positions: Vec<usize> = arr
        .iter()
        .enumerate()
        .filter(|(_, e)| e.color == color)
        .map(|(i, _)| i)
        .collect();
    
    if positions.is_empty() {
        return 0.0;
    }
    positions.iter().sum::<usize>() as f64 / positions.len() as f64
}

fn calculate_clustering(arr: &[Element]) -> f64 {
    if arr.len() <= 1 {
        return 1.0;
    }
    
    let mut same_color_adjacent = 0usize;
    for i in 0..(arr.len() - 1) {
        if arr[i].color == arr[i + 1].color {
            same_color_adjacent += 1;
        }
    }
    
    same_color_adjacent as f64 / (arr.len() - 1) as f64
}

fn calculate_stability(arr: &[Element]) -> f64 {
    use std::collections::HashMap;
    
    // Group elements by value
    let mut groups: HashMap<u32, Vec<(usize, usize)>> = HashMap::new();
    for (current_pos, elem) in arr.iter().enumerate() {
        groups
            .entry(elem.value)
            .or_default()
            .push((elem.original_index, current_pos));
    }
    
    let mut total_pairs = 0usize;
    let mut stable_pairs = 0usize;
    
    for group in groups.values() {
        if group.len() < 2 {
            continue;
        }
        
        for i in 0..group.len() {
            for j in (i + 1)..group.len() {
                total_pairs += 1;
                let original_order = group[i].0 < group[j].0;
                let current_order = group[i].1 < group[j].1;
                if original_order == current_order {
                    stable_pairs += 1;
                }
            }
        }
    }
    
    if total_pairs == 0 {
        return 1.0;
    }
    stable_pairs as f64 / total_pairs as f64
}

fn calculate_metrics(arr: &[Element]) -> SortMetrics {
    let red_avg = calculate_avg_position(arr, "red");
    let green_avg = calculate_avg_position(arr, "green");
    
    SortMetrics {
        sortedness: calculate_sortedness(arr),
        red_avg_pos: red_avg,
        green_avg_pos: green_avg,
        clustering: calculate_clustering(arr),
        stability: calculate_stability(arr),
        separation: (red_avg - green_avg).abs(),
    }
}

#[wasm_bindgen]
pub fn generate_array(size: usize, seed: &str, red_prob: f64, duplicate_prob: f64) -> JsValue {
    let mut rng = Rng::new(hash_seed(seed));
    
    let mut array: Vec<Element> = Vec::with_capacity(size);
    let mut base_values: Vec<u32> = Vec::with_capacity(size);
    
    // Generate base values
    for _ in 0..size {
        base_values.push((rng.next() * 100.0) as u32 + 1);
    }
    
    // Create elements with possible duplicates
    for i in 0..size {
        let value = if i > 0 && rng.next_bool(duplicate_prob) {
            let source_idx = (rng.next() * i as f64) as usize;
            array[source_idx].value
        } else {
            base_values[i]
        };
        
        array.push(Element {
            value,
            color: if rng.next_bool(red_prob) { "red".to_string() } else { "green".to_string() },
            original_index: i,
        });
    }
    
    serde_wasm_bindgen::to_value(&array).unwrap()
}

#[wasm_bindgen]
pub fn run_sort(array_js: JsValue, no_swap_prob: f64) -> JsValue {
    let mut array: Vec<Element> = serde_wasm_bindgen::from_value(array_js).unwrap();
    let n = array.len();
    
    let mut rng = Rng::new((js_sys::Date::now() as u64 % u32::MAX as u64) as u32);
    
    let mut iterations: Vec<IterationResult> = Vec::new();
    let mut total_swaps = 0usize;
    let mut total_defects = 0usize;
    let mut iteration = 0usize;
    
    loop {
        let mut needs_swap = false;
        let mut swaps_this_iter = 0usize;
        let mut defects_this_iter = 0usize;
        let mut swaps_rr = 0usize;
        let mut swaps_gg = 0usize;
        let mut swaps_rg = 0usize;
        let mut swaps: Vec<(usize, usize)> = Vec::new();
        
        for j in 0..(n - 1) {
            if array[j].value > array[j + 1].value {
                needs_swap = true;
                
                // Defect: skip swap
                if rng.next_bool(no_swap_prob) {
                    defects_this_iter += 1;
                    continue;
                }
                
                // Track swap by color
                let c1 = &array[j].color;
                let c2 = &array[j + 1].color;
                if c1 == "red" && c2 == "red" {
                    swaps_rr += 1;
                } else if c1 == "green" && c2 == "green" {
                    swaps_gg += 1;
                } else {
                    swaps_rg += 1;
                }
                
                array.swap(j, j + 1);
                swaps.push((j, j + 1));
                swaps_this_iter += 1;
            }
        }
        
        iteration += 1;
        total_swaps += swaps_this_iter;
        total_defects += defects_this_iter;
        
        iterations.push(IterationResult {
            iteration,
            swaps_this_iter,
            defects_this_iter,
            swaps_rr,
            swaps_gg,
            swaps_rg,
            metrics: calculate_metrics(&array),
            swaps,
        });
        
        if !needs_swap {
            break;
        }
    }
    
    let final_metrics = calculate_metrics(&array);
    
    let result = SortResult {
        array,
        iterations,
        total_swaps,
        total_defects,
        final_metrics,
    };
    
    serde_wasm_bindgen::to_value(&result).unwrap()
}
