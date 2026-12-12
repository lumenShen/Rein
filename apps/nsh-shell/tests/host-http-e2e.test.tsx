// NSH 运行时 ↔ 服务端的真实 HTTP 端到端。
//
// 这不是 mock：测试通过真实的 `fetch` 打到本机上的 `rein-server`。
//
// 它在 `nsh test` 里恒为 skipped，原因不是「没起服务端」，而是测试宿主没有网络栈：
//   实测 `nsh test` 与 `nsh test --target windows` 下 fetch 都抛
//   `TypeError: Network request failed: this host has no network stack`。
// 端口已登记在 `nsh.json` 的 capabilities.network（127.0.0.1:18091），所以不是权限问题。
// 保留这条用例是因为验收场景本身还有效；等 nsh 的测试宿主给出网络栈，或改由真实宿主
// （`nsh run` + 手点）承载时接回来，而不是删掉它假装覆盖过。
//
//   REIN_BIND=127.0.0.1:18091 ./target/release/rein-server.exe &
//   nsh test --filter 建会话
//
// 之所以要真实联调：`http.ts` 的配置校验可以在没有网络时测，但「壳能不能把一条消息
// 送到服务端并读回来」只有真打一次才知道。

import { expect, test } from "nsh/test";

import { HttpHostApi } from "../src/host/http";

// insecure-dev 模式下服务端要求 `x-rein-account` 是合法 AccountId。
const BASE = "http://127.0.0.1:18091";
const ACCOUNT = "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813";

test.skip("建会话 → 发消息 → 按游标读回", async () => {
  const api = new HttpHostApi({ baseUrl: BASE, accountId: ACCOUNT });

  const conversationId = await api.createConversation();
  expect(conversationId.startsWith("conv_")).toBe(true);

  const sent = await api.sendMessage(conversationId, "来自 NSH 运行时的消息");
  expect(sent.seq).toBe(1);
  expect(sent.message_id.startsWith("msg_")).toBe(true);
  expect(sent.role).toBe("user");

  const first = await api.listMessages(conversationId, 0);
  expect(first.messages.length).toBe(1);
  expect(first.messages[0].text).toBe("来自 NSH 运行时的消息");
  expect(first.cursor).toBe(1);
  expect(first.has_more).toBe(false);

  // 同一 idempotency-key 重发：不得产生第二条消息，且返回首次的 seq。
  const key = "op_01a25fe3-bbbb-75d9-b28d-8231cd6bd813";
  const again = await api.sendMessage(conversationId, "来自 NSH 运行时的消息", key);
  const replay = await api.sendMessage(conversationId, "来自 NSH 运行时的消息", key);
  expect(replay.seq).toBe(again.seq);

  const afterRetry = await api.listMessages(conversationId, 0);
  // 第一次不带 key 的消息 + 带 key 的一条；重发不应增加。
  expect(afterRetry.messages.length).toBe(2);

  // 追加第二条：游标应推进到 3。
  const second = await api.sendMessage(conversationId, "第二条");
  expect(second.seq).toBe(3);
  const page = await api.listMessages(conversationId, 2);
  expect(page.messages.length).toBe(1);
  expect(page.messages[0].text).toBe("第二条");
  expect(page.cursor).toBe(3);
});
