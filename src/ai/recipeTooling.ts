import type { RecipeTooling } from './recipeGen'

/** 工具注册表按需加载；菜单生成器本身只接收注入，避免与 registry 形成循环。 */
export async function loadRecipeTooling(): Promise<RecipeTooling> {
  const { buildAppAgentTools, findAppTool } = await import('./tools/registry')
  return {
    tools: buildAppAgentTools(['search_food', 'get_food']),
    toolLabel: (name) => findAppTool(name)?.label ?? name,
  }
}
