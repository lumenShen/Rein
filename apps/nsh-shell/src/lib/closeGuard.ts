// 关闭守卫：把「有任务没结束」变成可注册、可保存、可跳转的协议。
//
// 纯逻辑，不 import nsh：注册表与「停止并保存」的顺序/失败/超时都能用
// `node --test` 验证。窗口拦截与弹窗在 `host/windowClose.ts` 与
// `components/CloseGuardDialog.tsx`。
//
// 语义（ADR 0004 §6）：
// - `owned`：本机是执行者（跑步/番茄钟/力量训练），关闭必须拦。
// - `custodial`：执行者已离线、本机是最后一个存活界面，代管拦截。
// - `blocking: false`：只提示，不拦（草稿/可取消任务）。
// - `stopAndSave` 必须幂等；重复调用不能写出两条记录。

/** 锁的作用域。 */
export type CloseScope = "owned" | "custodial";

/** 一个关闭锁。 */
export interface CloseLock {
  readonly id: string;
  /** 标题（可以是 getter，弹窗打开时取最新值）。 */
  readonly title: string | (() => string);
  /** 一行说明；没有就不显示。 */
  readonly detail?: string | (() => string);
  /** 是否阻塞关闭；getter 用于「同一把锁在任务结束后自动失效」。 */
  readonly blocking: boolean | (() => boolean);
  readonly scope: CloseScope;
  /** 越小越靠前。 */
  readonly priority?: number;
  /** 停止并保存；必须幂等。 */
  readonly stopAndSave: () => Promise<void>;
  /** 「查看情况」：打开对应界面。 */
  readonly open: () => void;
}

/** 单个锁的结果。 */
export interface StopResult {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
}

/** 注册表。 */
export class CloseGuard {
  private readonly locks = new Map<string, CloseLock>();

  /** 注册，返回注销函数。重复 id 覆盖旧锁（后注册者拥有当前状态）。 */
  register(lock: CloseLock): () => void {
    this.locks.set(lock.id, lock);
    return () => {
      if (this.locks.get(lock.id) === lock) {
        this.locks.delete(lock.id);
      }
    };
  }

  unregister(id: string): void {
    this.locks.delete(id);
  }

  /** 全部锁，按 priority 升序、注册顺序稳定。 */
  all(): CloseLock[] {
    return [...this.locks.values()]
      .map((lock, index) => ({ lock, index }))
      .sort((a, b) => (a.lock.priority ?? 100) - (b.lock.priority ?? 100) || a.index - b.index)
      .map(({ lock }) => lock);
  }

  /** 需要拦截的锁。 */
  blocking(): CloseLock[] {
    return this.all().filter(isBlocking);
  }

  hasBlocking(): boolean {
    return this.blocking().length > 0;
  }

  /** 停一个锁；错误变成结果，不抛出。 */
  async stopOne(lock: CloseLock, timeoutMs = 10_000): Promise<StopResult> {
    try {
      await withTimeout(lock.stopAndSave(), timeoutMs);
      return { id: lock.id, ok: true };
    } catch (error) {
      return { id: lock.id, ok: false, error: describe(error) };
    }
  }

  /**
   * 依次停止全部阻塞锁。
   *
   * 顺序而不是并行：跑步的「保存」要等心率摘要、轨迹上传，和另一个任务的
   * 网络请求并行只会抢带宽；依次执行也更容易给出「卡在哪一项」。
   */
  async stopAll(timeoutMs = 10_000): Promise<StopResult[]> {
    const results: StopResult[] = [];
    for (const lock of this.blocking()) {
      results.push(await this.stopOne(lock, timeoutMs));
    }
    return results;
  }
}

/** 全局注册表：应用只用一个。 */
export const closeGuard = new CloseGuard();

function withTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`超时（${Math.round(timeoutMs / 1_000)} 秒）`));
    }, timeoutMs);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 锁当前是否阻塞；getter 抛错按阻塞处理（宁可多问一次）。 */
export function isBlocking(lock: CloseLock): boolean {
  try {
    return typeof lock.blocking === "function" ? lock.blocking() : lock.blocking;
  } catch {
    return true;
  }
}

/** 取标题；getter 抛错时退化成 id。 */
export function lockTitle(lock: CloseLock): string {
  try {
    return typeof lock.title === "function" ? lock.title() : lock.title;
  } catch {
    return lock.id;
  }
}

/** 取说明；没有/抛错时为空。 */
export function lockDetail(lock: CloseLock): string {
  try {
    return typeof lock.detail === "function" ? lock.detail() : (lock.detail ?? "");
  } catch {
    return "";
  }
}
