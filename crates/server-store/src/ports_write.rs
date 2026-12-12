//! `server-store` 子模块：ports_write

use crate::imports::*;
use crate::store::*;

impl Sequencer for ServerStore {
    fn next_seq(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, ServerError> {
        self.allocate_seq(account_id, stream_id)
            .map_err(ServerError::from)
    }
}

impl IdempotencyStore for ServerStore {
    fn lookup(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        op_id: OpId,
    ) -> Result<Option<StoredOp>, ServerError> {
        self.fetch_stored_op(account_id, device_id, op_id)
            .map_err(ServerError::from)
    }

    fn record(&mut self, op: StoredOp) -> Result<(), ServerError> {
        self.remember_op(&op).map_err(ServerError::from)
    }
}

impl EventSink for ServerStore {
    fn append(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        self.append_event(event).map_err(ServerError::from)
    }
}
