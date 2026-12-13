//! 核心：GATT 解析、记录统计、本地落盘。全部不依赖 nsh 与 BLE 库。

pub mod hrm;
pub mod stats;
pub mod store;

pub use hrm::{Measurement, ParseError};
pub use stats::{Recording, Sample, Summary};
pub use store::Store;
