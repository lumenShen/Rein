//! 真机定位冒烟：跑 Windows `Geolocator` 线程 10 秒，打印收到的 fix。
//!
//! `cargo +nightly-2026-05-22 run --example geolocator --features windows-location`
//!
//! 需要系统「允许桌面应用访问位置」已打开；否则只会打印权限失败。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rein_run::{FixQueue, start_location};

fn main() {
    let queue: FixQueue = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    match start_location(queue.clone(), stop.clone()) {
        Ok(()) => println!("location thread started"),
        Err(error) => {
            eprintln!("location unavailable: {error}");
            return;
        }
    }
    for second in 1..=10 {
        std::thread::sleep(Duration::from_secs(1));
        let count = queue.lock().map(|items| items.len()).unwrap_or(0);
        if let Ok(items) = queue.lock() {
            if let Some(last) = items.last() {
                println!(
                    "{second}s fixes={count} lat={:.6} lon={:.6} acc={:.1}",
                    last.fix.lat, last.fix.lon, last.fix.acc
                );
                continue;
            }
        }
        println!("{second}s fixes={count}");
    }
    stop.store(true, Ordering::Relaxed);
}
