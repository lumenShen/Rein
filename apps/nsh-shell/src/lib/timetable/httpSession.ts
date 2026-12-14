// 教务系统 HTTP 会话层：手动维护 CookieJar、浏览器伪装头与不跟随重定向策略。
//
// 为什么显式关闭自动重定向（`redirect: "manual"`）：
// 1. 多数教务系统通过 302 跳回登录页表达「会话已过期」——自动跟随只会拿到 200 的登录页 HTML，
//    让调用方误以为接口成功再在解析阶段报错；
// 2. 树维的 `/student/for-std/exam-arrange` 通过 302 Location 给出学生 ID 路由，
//    手动读取 Location 既可控又能校验是否被踢回登录页。

export const ACADEMIC_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export type FetchLike = typeof fetch;

export class AcademicSessionError extends Error {
  readonly code: "SESSION_EXPIRED" | "NETWORK" | "HTTP" | "PARSE" | "UNSUPPORTED";
  readonly status: number;

  constructor(
    code: AcademicSessionError["code"],
    message: string,
    status = 0,
  ) {
    super(message);
    this.name = "AcademicSessionError";
    this.code = code;
    this.status = status;
  }
}

export interface AcademicHttpResponse {
  readonly status: number;
  readonly location: string | null;
  readonly contentType: string | null;
  readonly bytes: Uint8Array;
  text(): string;
  json<T = unknown>(): T;
}

export interface AcademicRequestOptions {
  readonly method?: string;
  readonly referer?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Record<string, unknown>;
  readonly contentType?: string;
  readonly timeoutMs?: number;
}

/** 轻量站点级 CookieJar：解析 `Set-Cookie`，支持删除与序列化持久化。 */
export class AcademicCookieJar {
  private readonly items = new Map<string, string>();

  constructor(initial?: readonly (readonly [string, string])[]) {
    if (initial) {
      for (const [k, v] of initial) {
        const name = k.trim();
        const value = v.trim();
        if (name && value) this.items.set(name, value);
      }
    }
  }

  get size(): number {
    return this.items.size;
  }

  has(name: string): boolean {
    return this.items.has(name);
  }

  hasSessionTicket(): boolean {
    return this.items.has("__pstsid__") || this.items.has("SESSION") || this.items.has("JSESSIONID");
  }

  clear(): void {
    this.items.clear();
  }

  entries(): (readonly [string, string])[] {
    return [...this.items.entries()].map(([k, v]) => [k, v] as const);
  }

  header(): string | null {
    if (this.items.size === 0) return null;
    return [...this.items.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  absorbRaw(raw: string): void {
    const parts = raw.split(";");
    const pair = parts[0];
    if (!pair) return;
    const eq = pair.indexOf("=");
    if (eq < 0) return;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) return;

    const expired = parts.slice(1).some((attr) => {
      const lower = attr.trim().toLowerCase();
      return (
        lower === "max-age=0" ||
        lower.startsWith("expires=thu, 01 jan 1970") ||
        lower.startsWith("expires=wed, 31 dec 1969")
      );
    });

    if (!value || value === "deleteMe" || expired) {
      this.items.delete(name);
      return;
    }
    this.items.set(name, value);
  }

  absorbResponse(headers: Headers): void {
    const list =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : (() => {
            const single = headers.get("set-cookie");
            return single ? [single] : [];
          })();
    for (const raw of list) {
      this.absorbRaw(raw);
    }
  }
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export class AcademicHttpSession {
  readonly baseUrl: string;
  readonly jar: AcademicCookieJar;
  private readonly fetchFn: FetchLike;
  private readonly defaultTimeoutMs: number;

  constructor(options: {
    readonly baseUrl: string;
    readonly cookies?: readonly (readonly [string, string])[];
    readonly fetchFn?: FetchLike;
    readonly defaultTimeoutMs?: number;
  }) {
    const normalized = normalizeBaseUrl(options.baseUrl);
    if (!normalized) {
      throw new AcademicSessionError("NETWORK", "教务系统地址不能为空");
    }
    this.baseUrl = normalized;
    this.jar = new AcademicCookieJar(options.cookies);
    this.fetchFn = options.fetchFn ?? fetch;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 25_000;
  }

  resolveUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    const path = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
    return `${this.baseUrl}${path}`;
  }

  async request(pathOrUrl: string, options: AcademicRequestOptions = {}): Promise<AcademicHttpResponse> {
    const url = this.resolveUrl(pathOrUrl);
    const method = options.method ?? "GET";
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers: Record<string, string> = {
      "User-Agent": ACADEMIC_USER_AGENT,
      Accept: "application/json, text/plain, text/html, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "X-Requested-With": "XMLHttpRequest",
      Origin: this.baseUrl,
    };
    if (options.referer) {
      headers.Referer = this.resolveUrl(options.referer);
    }
    const cookieHeader = this.jar.header();
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    let bodyString: string | undefined;
    if (options.body !== undefined) {
      if (typeof options.body === "string") {
        bodyString = options.body;
        headers["Content-Type"] = options.contentType ?? "application/x-www-form-urlencoded";
      } else {
        bodyString = JSON.stringify(options.body);
        headers["Content-Type"] = options.contentType ?? "application/json";
      }
    }
    if (options.headers) {
      for (const [k, v] of Object.entries(options.headers)) {
        headers[k] = v;
      }
    }

    try {
      const response = await this.fetchFn(url, {
        method,
        redirect: "manual",
        signal: controller.signal,
        headers,
        ...(bodyString !== undefined ? { body: bodyString } : {}),
      });
      this.jar.absorbResponse(response.headers);
      const buf = new Uint8Array(await response.arrayBuffer());
      const decoder = new TextDecoder("utf-8");
      let cachedText: string | null = null;
      const decodeText = (): string => {
        if (cachedText === null) cachedText = decoder.decode(buf);
        return cachedText;
      };
      return {
        status: response.status,
        location: response.headers.get("location"),
        contentType: response.headers.get("content-type"),
        bytes: buf,
        text: decodeText,
        json<T = unknown>(): T {
          try {
            return JSON.parse(decodeText()) as T;
          } catch (error) {
            throw new AcademicSessionError(
              "PARSE",
              `教务系统返回的数据不是有效 JSON（HTTP ${response.status}）：${String(error)}`,
              response.status,
            );
          }
        },
      };
    } catch (error) {
      if (error instanceof AcademicSessionError) throw error;
      const isAbort =
        error instanceof Error && (error.name === "AbortError" || error.message.includes("abort"));
      throw new AcademicSessionError(
        "NETWORK",
        isAbort
          ? "连接教务系统超时，请检查校园网或网络状态后重试"
          : `连接教务系统失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  get(pathOrUrl: string, options: Omit<AcademicRequestOptions, "method" | "body"> = {}) {
    return this.request(pathOrUrl, { ...options, method: "GET" });
  }

  postJson(
    pathOrUrl: string,
    body: Record<string, unknown>,
    options: Omit<AcademicRequestOptions, "method" | "body"> = {},
  ) {
    return this.request(pathOrUrl, { ...options, method: "POST", body });
  }
}

/** 统一响应守卫：3xx 判为会话过期，非 2xx 判为 HTTP 错误。 */
export function guardAcademicResponse(resp: AcademicHttpResponse, actionLabel: string): void {
  if (resp.status >= 300 && resp.status < 400) {
    throw new AcademicSessionError(
      "SESSION_EXPIRED",
      `${actionLabel}需要重新登录（教务会话已过期）`,
      resp.status,
    );
  }
  if (resp.status < 200 || resp.status >= 300) {
    throw new AcademicSessionError(
      "HTTP",
      `${actionLabel}失败：HTTP ${resp.status}`,
      resp.status,
    );
  }
}
