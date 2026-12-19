// 「approval」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  ApprovalRequestView,
  ConnectorView,
  ConnectorsResponse,
  RegisteredToolView,
  StandingApprovalView,
  StandingApprovalsResponse,
} from "../types.ts";
import { HostApiError, expectArray, isRecord, sanitizeConnector } from "../helpers.ts";

export interface ApprovalMethods {
  listApprovals(runId: string): Promise<ApprovalRequestView[]> ;
  decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> ;
  listStandingApprovals(): Promise<StandingApprovalsResponse> ;
  revokeStandingApproval(toolName: string): Promise<{ tool: string; revoked: boolean }> ;
  listConnectors(): Promise<ConnectorsResponse> ;
  patchConnector(
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ): Promise<ConnectorView> ;
}

export const approvalMethods = {
  async listApprovals(this: HttpHostApi, runId: string): Promise<ApprovalRequestView[]> {
    const path = `/v1/runs/${encodeURIComponent(runId)}/approvals`;
    const result: unknown = await this.request<{ approvals: ApprovalRequestView[] }>("GET", path);
    return expectArray(result, "approvals", path).filter(
      (entry): entry is ApprovalRequestView =>
        isRecord(entry) &&
        typeof entry.request_id === "string" &&
        typeof entry.tool === "string",
    );
  },

  async decideApproval(this: HttpHostApi, 
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> {
    await this.request<unknown>(
      "POST",
      `/v1/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(requestId)}`,
      { decision },
    );
  },

  async listStandingApprovals(this: HttpHostApi): Promise<StandingApprovalsResponse> {
    const path = "/v1/approvals/standing";
    const raw: unknown = await this.request<StandingApprovalsResponse>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as StandingApprovalsResponse),
      standing: expectArray(raw, "standing", path).filter(
        (entry): entry is StandingApprovalView => isRecord(entry) && typeof entry.tool === "string",
      ),
      tools: expectArray(raw, "tools", path).filter(
        (entry): entry is RegisteredToolView => isRecord(entry) && typeof entry.name === "string",
      ),
    };
  },

  async revokeStandingApproval(this: HttpHostApi, toolName: string): Promise<{ tool: string; revoked: boolean }> {
    return this.request<{ tool: string; revoked: boolean }>(
      "DELETE",
      `/v1/approvals/standing/${encodeURIComponent(toolName)}`,
    );
  },

  async listConnectors(this: HttpHostApi): Promise<ConnectorsResponse> {
    const path = "/v1/ai/connectors";
    const raw: unknown = await this.request<ConnectorsResponse>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as ConnectorsResponse),
      connectors: expectArray(raw, "connectors", path)
        .filter(isRecord)
        .filter((entry) => typeof entry.id === "string")
        .map(sanitizeConnector),
      config_path: typeof body.config_path === "string" ? body.config_path : "",
    };
  },

  async patchConnector(this: HttpHostApi, 
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ): Promise<ConnectorView> {
    const raw: unknown = await this.request<{ connector: ConnectorView }>(
      "PATCH",
      `/v1/ai/connectors/${encodeURIComponent(connectorId)}`,
      patch,
    );
    const body = isRecord(raw) ? raw : {};
    if (!isRecord(body.connector) || typeof body.connector.id !== "string") {
      throw new HostApiError("INVALID_RESPONSE", 0, "连接器响应格式异常");
    }
    return sanitizeConnector(body.connector);
  }
};
