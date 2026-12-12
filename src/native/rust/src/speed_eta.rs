//! Surface-scan-calibrated SI decimal disk throughput meter (1 MB/s = 1,000,000 B/s)
//! and pause-immune multi-factor EWMA + byte/stage-aware ETA estimator.
//! Mirrors `src/utils/scanSpeedAndEta.ts` for exact parity with the WebView2 UI.

use std::collections::VecDeque;
use std::time::Instant;

pub const BYTES_PER_SI_MB: f64 = 1_000_000.0;

#[derive(Debug, Clone, Default)]
pub struct WeightedSpeedSample {
    pub throughput_mb_sec: Option<f64>,
    pub bytes_transferred: Option<f64>,
    pub elapsed_ms: Option<f64>,
    pub weight: Option<f64>,
}

/// Computes physical throughput in SI decimal MB/s (1,000,000 B/s).
pub fn compute_si_throughput_mb_sec(
    bytes_transferred: f64,
    latency_ms: f64,
    min_latency_floor_ms: f64,
) -> f64 {
    if !bytes_transferred.is_finite() || bytes_transferred <= 0.0 {
        return 0.0;
    }
    if !latency_ms.is_finite() || latency_ms < 0.0 {
        return 0.0;
    }
    let safe_ms = latency_ms.max(min_latency_floor_ms.max(0.001));
    let val = (bytes_transferred / BYTES_PER_SI_MB) / (safe_ms / 1000.0);
    (val * 10.0).round() / 10.0
}

/// Computes physically accurate aggregate SI MB/s throughput across batches or blocks.
pub fn compute_weighted_throughput_mb_sec(samples: &[WeightedSpeedSample]) -> f64 {
    let mut exact_bytes = 0.0f64;
    let mut exact_ms = 0.0f64;
    let mut weighted_numer = 0.0f64;
    let mut weighted_denom = 0.0f64;

    for s in samples {
        if let (Some(bytes), Some(ms)) = (s.bytes_transferred, s.elapsed_ms) {
            if bytes.is_finite() && bytes > 0.0 && ms.is_finite() && ms > 0.0 {
                exact_bytes += bytes;
                exact_ms += ms;
                continue;
            }
        }
        if let Some(spd) = s.throughput_mb_sec {
            if spd.is_finite() && spd > 0.0 {
                let w = match s.weight {
                    Some(wt) if wt.is_finite() && wt > 0.0 => wt,
                    _ => 1.0,
                };
                weighted_numer += w;
                weighted_denom += w / spd;
            }
        }
    }

    if exact_bytes > 0.0 && exact_ms > 0.0 {
        return compute_si_throughput_mb_sec(exact_bytes, exact_ms, 0.001);
    }
    if weighted_numer > 0.0 && weighted_denom > 0.0 {
        return ((weighted_numer / weighted_denom) * 10.0).round() / 10.0;
    }
    0.0
}

pub fn format_scan_duration(total_sec: f64, korean: bool) -> String {
    if !total_sec.is_finite() || total_sec <= 0.0 {
        return if korean { "0초".to_string() } else { "0s".to_string() };
    }
    let rounded = total_sec.round().max(0.0) as u64;
    let h = rounded / 3600;
    let m = (rounded % 3600) / 60;
    let s = rounded % 60;
    if korean {
        if h > 0 {
            format!("{}시간 {}분 {}초", h, m, s)
        } else if m > 0 {
            format!("{}분 {}초", m, s)
        } else {
            format!("{}초", s)
        }
    } else if h > 0 {
        format!("{}h {}m {}s", h, m, s)
    } else if m > 0 {
        format!("{}m {}s", m, s)
    } else {
        format!("{}s", s)
    }
}

#[derive(Debug, Clone, Default)]
pub struct AdaptiveScanProgressInput {
    pub percent: Option<f64>,
    pub completed_units: Option<f64>,
    pub total_units: Option<f64>,
    pub scanned_bytes: Option<u64>,
    pub total_target_bytes: Option<u64>,
    pub measured_speed_mb_sec: Option<f64>,
    pub stage_key: Option<String>,
    pub byte_linear_stage: Option<bool>,
    pub timestamp_ms: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct AdaptiveScanSnapshot {
    pub active_elapsed_ms: u64,
    pub active_elapsed_sec: u64,
    pub speed_mb_sec: f64,
    pub raw_window_speed_mb_sec: f64,
    pub units_per_sec: f64,
    pub scanned_bytes: u64,
    pub eta_seconds: Option<u64>,
}

#[derive(Debug, Clone, Copy)]
struct IoWindowSample {
    ts: f64,
    bytes: f64,
    io_ms: f64,
}

#[derive(Debug, Clone)]
pub struct AdaptiveScanTracker {
    window_ms: f64,
    pause_gap_threshold_ms: f64,
    initial_speed_prior_mb_sec: f64,
    origin: Instant,

    started: bool,
    paused: bool,
    active_elapsed_ms: f64,
    last_clock_ts: f64,

    total_bytes: f64,
    total_io_ms: f64,
    last_io_ts: f64,
    io_samples: VecDeque<IoWindowSample>,

    ewma_speed_mb_sec: f64,
    raw_window_speed_mb_sec: f64,
    speed_sample_count: u64,

    last_stage_key: Option<String>,
    last_rate_sample_active_ms: f64,
    last_rate_units: Option<f64>,
    last_rate_pct: Option<f64>,
    ewma_units_per_sec: f64,
    ewma_pct_per_sec: f64,

    latest_completed_units: Option<f64>,
    latest_total_units: Option<f64>,
    latest_pct: Option<f64>,
    latest_scanned_bytes: u64,
    latest_total_target_bytes: Option<u64>,
    byte_linear_stage: bool,

    smoothed_eta_sec: Option<f64>,
    slowdown_streak: u32,
}

impl Default for AdaptiveScanTracker {
    fn default() -> Self {
        Self::new(3000.0, 1200.0, 0.0)
    }
}

impl AdaptiveScanTracker {
    pub fn new(window_ms: f64, pause_gap_threshold_ms: f64, initial_speed_prior_mb_sec: f64) -> Self {
        Self {
            window_ms: window_ms.max(800.0),
            pause_gap_threshold_ms: pause_gap_threshold_ms.max(400.0),
            initial_speed_prior_mb_sec: if initial_speed_prior_mb_sec > 0.0 {
                initial_speed_prior_mb_sec
            } else {
                0.0
            },
            origin: Instant::now(),
            started: false,
            paused: false,
            active_elapsed_ms: 0.0,
            last_clock_ts: 0.0,
            total_bytes: 0.0,
            total_io_ms: 0.0,
            last_io_ts: 0.0,
            io_samples: VecDeque::with_capacity(164),
            ewma_speed_mb_sec: 0.0,
            raw_window_speed_mb_sec: 0.0,
            speed_sample_count: 0,
            last_stage_key: None,
            last_rate_sample_active_ms: 0.0,
            last_rate_units: None,
            last_rate_pct: None,
            ewma_units_per_sec: 0.0,
            ewma_pct_per_sec: 0.0,
            latest_completed_units: None,
            latest_total_units: None,
            latest_pct: None,
            latest_scanned_bytes: 0,
            latest_total_target_bytes: None,
            byte_linear_stage: false,
            smoothed_eta_sec: None,
            slowdown_streak: 0,
        }
    }

    fn clock_ms(&self) -> f64 {
        self.origin.elapsed().as_secs_f64() * 1000.0
    }

    pub fn reset(&mut self, initial_speed_prior_mb_sec: Option<f64>) {
        self.origin = Instant::now();
        self.started = false;
        self.paused = false;
        self.active_elapsed_ms = 0.0;
        self.last_clock_ts = 0.0;
        self.total_bytes = 0.0;
        self.total_io_ms = 0.0;
        self.last_io_ts = 0.0;
        self.io_samples.clear();
        self.ewma_speed_mb_sec = 0.0;
        self.raw_window_speed_mb_sec = 0.0;
        self.speed_sample_count = 0;
        self.last_stage_key = None;
        self.last_rate_sample_active_ms = 0.0;
        self.last_rate_units = None;
        self.last_rate_pct = None;
        self.ewma_units_per_sec = 0.0;
        self.ewma_pct_per_sec = 0.0;
        self.latest_completed_units = None;
        self.latest_total_units = None;
        self.latest_pct = None;
        self.latest_scanned_bytes = 0;
        self.latest_total_target_bytes = None;
        self.byte_linear_stage = false;
        self.smoothed_eta_sec = None;
        self.slowdown_streak = 0;
        if let Some(p) = initial_speed_prior_mb_sec {
            self.initial_speed_prior_mb_sec = if p.is_finite() && p > 0.0 { p } else { 0.0 };
        }
    }

    fn advance_clock(&mut self, now_ms: f64) {
        if !self.started {
            self.started = true;
            self.last_clock_ts = now_ms;
            return;
        }
        if self.paused {
            self.last_clock_ts = now_ms;
            return;
        }
        let delta = (now_ms - self.last_clock_ts).max(0.0);
        self.last_clock_ts = now_ms;
        if delta <= 5000.0 {
            self.active_elapsed_ms += delta;
        } else {
            self.active_elapsed_ms += 250.0;
        }
    }

    pub fn set_paused(&mut self, paused: bool, timestamp_ms: Option<f64>) {
        let now = timestamp_ms.unwrap_or_else(|| self.clock_ms());
        self.advance_clock(now);
        self.paused = paused;
        if !paused {
            self.last_clock_ts = now;
            self.last_io_ts = now;
            self.last_rate_sample_active_ms = self.active_elapsed_ms;
        }
    }

    pub fn record_io_sample(&mut self, bytes_transferred: u64, io_ms: f64, timestamp_ms: Option<f64>) {
        let now = timestamp_ms.unwrap_or_else(|| self.clock_ms());
        self.advance_clock(now);
        if bytes_transferred == 0 {
            return;
        }
        let safe_io_ms = if io_ms.is_finite() { io_ms.max(0.01) } else { 0.01 };
        let bytes_f = bytes_transferred as f64;
        self.total_bytes += bytes_f;
        self.total_io_ms += safe_io_ms;
        let tot_u64 = self.total_bytes.round() as u64;
        if tot_u64 > self.latest_scanned_bytes {
            self.latest_scanned_bytes = tot_u64;
        }

        if self.last_io_ts > 0.0 && now - self.last_io_ts > self.pause_gap_threshold_ms {
            self.io_samples.clear();
        }
        self.last_io_ts = now;

        self.io_samples.push_back(IoWindowSample {
            ts: now,
            bytes: bytes_f,
            io_ms: safe_io_ms,
        });
        let cutoff = now - self.window_ms;
        while self.io_samples.len() > 160
            || (self.io_samples.len() > 1 && self.io_samples.front().map(|s| s.ts < cutoff).unwrap_or(false))
        {
            self.io_samples.pop_front();
        }

        let window_spd = self.compute_current_window_speed(now);
        if window_spd > 0.0 {
            self.raw_window_speed_mb_sec = window_spd;
            self.update_ewma_speed(window_spd);
        }
    }

    fn compute_current_window_speed(&self, now_ms: f64) -> f64 {
        if self.io_samples.is_empty() {
            return 0.0;
        }
        let cutoff = now_ms - self.window_ms;
        let mut start_idx = 0usize;
        for (i, sample) in self.io_samples.iter().enumerate() {
            if sample.ts < cutoff {
                start_idx = i + 1;
                continue;
            }
            if i > start_idx && (sample.ts - self.io_samples[i - 1].ts) > self.pause_gap_threshold_ms {
                start_idx = i;
            }
        }
        let active: Vec<&IoWindowSample> = self.io_samples.iter().skip(start_idx).collect();
        if active.is_empty() {
            return 0.0;
        }
        if active.len() == 1 {
            return compute_si_throughput_mb_sec(active[0].bytes, active[0].io_ms.max(2.0), 0.001);
        }

        let mut bytes_sum = 0.0f64;
        let mut span_ms = active[0].io_ms.max(0.5);
        for (i, s) in active.iter().enumerate() {
            bytes_sum += s.bytes;
            if i > 0 {
                let dt = (s.ts - active[i - 1].ts).max(0.0);
                span_ms += if dt <= 800.0 {
                    dt.max(s.io_ms * 0.5)
                } else {
                    s.io_ms
                };
            }
        }
        compute_si_throughput_mb_sec(bytes_sum, span_ms.max(1.0), 0.001)
    }

    fn update_ewma_speed(&mut self, sample_mb_sec: f64) {
        if !sample_mb_sec.is_finite() || sample_mb_sec <= 0.0 {
            return;
        }
        self.speed_sample_count += 1;
        if self.ewma_speed_mb_sec <= 0.0 {
            self.ewma_speed_mb_sec = sample_mb_sec;
            return;
        }
        let alpha = if self.speed_sample_count <= 5 { 0.52 } else { 0.34 };
        let blended = self.ewma_speed_mb_sec * (1.0 - alpha) + sample_mb_sec * alpha;
        self.ewma_speed_mb_sec = (blended * 10.0).round() / 10.0;
    }

    pub fn update_progress(&mut self, input: &AdaptiveScanProgressInput) -> AdaptiveScanSnapshot {
        let now = input.timestamp_ms.unwrap_or_else(|| self.clock_ms());
        self.advance_clock(now);

        if let Some(ref sk) = input.stage_key {
            if self.last_stage_key.as_deref() != Some(sk.as_str()) {
                self.last_stage_key = Some(sk.clone());
                self.last_rate_sample_active_ms = self.active_elapsed_ms;
                self.last_rate_units = input.completed_units;
                self.last_rate_pct = input.percent;
                if self.ewma_units_per_sec > 0.0 {
                    self.ewma_units_per_sec *= 0.35;
                }
                if self.ewma_pct_per_sec > 0.0 {
                    self.ewma_pct_per_sec *= 0.35;
                }
                self.slowdown_streak = 0;
            }
        }

        if let Some(bl) = input.byte_linear_stage {
            self.byte_linear_stage = bl;
        }
        if let Some(ttb) = input.total_target_bytes {
            if ttb > 0 {
                self.latest_total_target_bytes = Some(ttb);
            }
        }
        if let Some(sb) = input.scanned_bytes {
            if sb > self.latest_scanned_bytes {
                self.latest_scanned_bytes = sb;
            }
        }
        if let Some(tu) = input.total_units {
            if tu > 0.0 {
                self.latest_total_units = Some(tu);
            }
        }
        if let Some(cu) = input.completed_units {
            if cu >= 0.0 {
                self.latest_completed_units = Some(cu);
            }
        }
        if let Some(pct) = input.percent {
            if pct.is_finite() {
                self.latest_pct = Some(pct.clamp(0.0, 100.0));
            }
        }
        if let Some(spd) = input.measured_speed_mb_sec {
            if spd.is_finite() && spd > 0.0 {
                self.raw_window_speed_mb_sec = (spd * 10.0).round() / 10.0;
                self.update_ewma_speed(spd);
            }
        }

        let dt_active_ms = self.active_elapsed_ms - self.last_rate_sample_active_ms;
        let unit_delta = match (self.latest_completed_units, self.last_rate_units) {
            (Some(c), Some(prev)) => c - prev,
            _ => 0.0,
        };
        let pct_delta = match (self.latest_pct, self.last_rate_pct) {
            (Some(c), Some(prev)) => c - prev,
            _ => 0.0,
        };

        if dt_active_ms >= 200.0 || (dt_active_ms >= 50.0 && (unit_delta > 0.0 || pct_delta >= 0.5)) {
            let dt_sec = (dt_active_ms / 1000.0).max(0.05);
            if let Some(cu) = self.latest_completed_units {
                if self.last_rate_units.is_some() && unit_delta > 0.0 {
                    let inst = unit_delta / dt_sec;
                    self.ewma_units_per_sec = if self.ewma_units_per_sec > 0.0 {
                        self.ewma_units_per_sec * 0.65 + inst * 0.35
                    } else {
                        inst
                    };
                }
                self.last_rate_units = Some(cu);
            }
            if let Some(pct) = self.latest_pct {
                if self.last_rate_pct.is_some() && pct_delta > 0.0 {
                    let inst = pct_delta / dt_sec;
                    self.ewma_pct_per_sec = if self.ewma_pct_per_sec > 0.0 {
                        self.ewma_pct_per_sec * 0.65 + inst * 0.35
                    } else {
                        inst
                    };
                }
                self.last_rate_pct = Some(pct);
            }
            self.last_rate_sample_active_ms = self.active_elapsed_ms;
        } else {
            if self.last_rate_units.is_none() {
                self.last_rate_units = self.latest_completed_units;
            }
            if self.last_rate_pct.is_none() {
                self.last_rate_pct = self.latest_pct;
            }
        }

        self.snapshot(Some(now))
    }

    fn compute_raw_eta_seconds(&self) -> Option<f64> {
        if self.latest_pct.map(|p| p >= 100.0).unwrap_or(false) {
            return Some(0.0);
        }
        if let (Some(total_u), Some(done_u)) = (self.latest_total_units, self.latest_completed_units) {
            if total_u > 0.0 && done_u >= total_u {
                return Some(0.0);
            }
        }

        let active_sec = self.active_elapsed_ms / 1000.0;
        let has_warmup = active_sec >= 0.45
            || self.latest_pct.map(|p| p >= 2.0).unwrap_or(false)
            || (self.latest_completed_units.map(|d| d > 0.0).unwrap_or(false) && self.ewma_units_per_sec > 0.0);
        if !has_warmup {
            return None;
        }

        let effective_speed = if self.ewma_speed_mb_sec > 0.0 {
            self.ewma_speed_mb_sec
        } else if self.initial_speed_prior_mb_sec > 0.0 && active_sec < 2.0 {
            self.initial_speed_prior_mb_sec
        } else {
            0.0
        };

        let eta_bytes = match self.latest_total_target_bytes {
            Some(ttb) if ttb > 0 && self.latest_scanned_bytes > 0 && effective_speed > 0.0 => {
                let rem = ttb.saturating_sub(self.latest_scanned_bytes) as f64;
                Some(rem / (effective_speed * BYTES_PER_SI_MB))
            }
            _ => None,
        };

        let eta_units = match (self.latest_total_units, self.latest_completed_units) {
            (Some(tu), Some(du)) if tu > 0.0 && du >= 0.0 => {
                let rem = (tu - du).max(0.0);
                let rate = if self.ewma_units_per_sec > 0.0 {
                    self.ewma_units_per_sec
                } else if active_sec > 0.5 && du > 0.0 {
                    du / active_sec
                } else {
                    0.0
                };
                if rate > 0.0 { Some(rem / rate) } else { None }
            }
            _ => None,
        };

        let eta_pct = match self.latest_pct {
            Some(pct) if pct > 0.0 && pct < 100.0 => {
                let rate = if self.ewma_pct_per_sec > 0.0 {
                    self.ewma_pct_per_sec
                } else if active_sec > 0.8 && pct >= 1.0 {
                    pct / active_sec
                } else {
                    0.0
                };
                if rate > 0.0 { Some((100.0 - pct) / rate) } else { None }
            }
            _ => None,
        };

        match (eta_bytes, eta_units, eta_pct) {
            (Some(eb), Some(eu), _) => {
                let w = if self.byte_linear_stage { 0.65 } else { 0.35 };
                Some(eb * w + eu * (1.0 - w))
            }
            (Some(eb), None, Some(ep)) => {
                let w = if self.byte_linear_stage { 0.72 } else { 0.45 };
                Some(eb * w + ep * (1.0 - w))
            }
            (_, Some(eu), _) => Some(eu),
            (Some(eb), _, _) => Some(eb),
            (_, _, Some(ep)) => Some(ep),
            _ => None,
        }
    }

    pub fn snapshot(&mut self, timestamp_ms: Option<f64>) -> AdaptiveScanSnapshot {
        let now = timestamp_ms.unwrap_or_else(|| self.clock_ms());
        if self.started && !self.paused {
            self.advance_clock(now);
        }

        let raw_eta = self.compute_raw_eta_seconds();
        let mut final_eta: Option<u64> = None;

        if let Some(raw) = raw_eta {
            if raw == 0.0 {
                self.smoothed_eta_sec = Some(0.0);
                self.slowdown_streak = 0;
                final_eta = Some(0);
            } else if raw.is_finite() {
                match self.smoothed_eta_sec {
                    None => {
                        self.smoothed_eta_sec = Some(raw);
                        self.slowdown_streak = 0;
                    }
                    Some(prev) if prev <= 0.0 => {
                        self.smoothed_eta_sec = Some(raw);
                        self.slowdown_streak = 0;
                    }
                    Some(prev) => {
                        let dt_wall = ((self.active_elapsed_ms - self.last_rate_sample_active_ms) / 1000.0).max(0.1);
                        let decayed_prev = (prev - dt_wall.min(1.0)).max(0.5);
                        if raw > decayed_prev * 1.18 {
                            self.slowdown_streak += 1;
                            let max_up = if self.slowdown_streak >= 3 { 0.45 } else { 0.16 };
                            let clamped = decayed_prev + (raw - decayed_prev).min(decayed_prev * max_up + 2.0);
                            self.smoothed_eta_sec = Some(decayed_prev * 0.55 + clamped * 0.45);
                        } else {
                            self.slowdown_streak = 0;
                            self.smoothed_eta_sec = Some(decayed_prev * 0.58 + raw * 0.42);
                        }
                    }
                }
                if let Some(s) = self.smoothed_eta_sec {
                    final_eta = Some(s.round().max(1.0) as u64);
                }
            }
        }

        let spd = if self.ewma_speed_mb_sec > 0.0 {
            self.ewma_speed_mb_sec
        } else {
            self.raw_window_speed_mb_sec
        };
        let active_elapsed_sec = if self.active_elapsed_ms > 0.0 {
            (self.active_elapsed_ms / 1000.0).round().max(1.0) as u64
        } else {
            0
        };

        AdaptiveScanSnapshot {
            active_elapsed_ms: self.active_elapsed_ms.round().max(0.0) as u64,
            active_elapsed_sec,
            speed_mb_sec: (spd * 10.0).round() / 10.0,
            raw_window_speed_mb_sec: self.raw_window_speed_mb_sec,
            units_per_sec: (self.ewma_units_per_sec * 100.0).round() / 100.0,
            scanned_bytes: self.latest_scanned_bytes,
            eta_seconds: final_eta,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_si_decimal_speed() {
        assert_eq!(compute_si_throughput_mb_sec(1_000_000.0, 10.0, 0.001), 100.0);
        assert_eq!(compute_si_throughput_mb_sec(512_000_000.0, 1000.0, 0.001), 512.0);
    }

    #[test]
    fn test_pause_immune_tracker() {
        let mut t = AdaptiveScanTracker::new(3000.0, 1200.0, 0.0);
        t.record_io_sample(10_000_000, 100.0, Some(1000.0));
        t.record_io_sample(10_000_000, 100.0, Some(1100.0));
        t.set_paused(true, Some(1200.0));
        // Simulate 15 seconds paused
        t.set_paused(false, Some(16200.0));
        let snap = t.update_progress(&AdaptiveScanProgressInput {
            percent: Some(20.0),
            completed_units: Some(20.0),
            total_units: Some(100.0),
            scanned_bytes: Some(20_000_000),
            total_target_bytes: Some(100_000_000),
            byte_linear_stage: Some(true),
            timestamp_ms: Some(16300.0),
            ..Default::default()
        });
        assert!(snap.active_elapsed_ms < 500);
        assert!(snap.speed_mb_sec > 50.0);
    }
}
