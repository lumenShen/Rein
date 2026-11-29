import type { Router } from 'vue-router'

let current: Router | null = null

/** main.ts 在挂载前绑定；system 模块只依赖此桥，不反向 import router。 */
export function bindAppRouter(router: Router): void {
  current = router
}

export function appRouter(): Router {
  if (!current) throw new Error('app router 尚未初始化')
  return current
}
