# 模型服务商接入：让用户三分钟内加一个能用

> 参考：LobeHub 的 [`*_MODEL_LIST` 语法](https://lobehub.com/docs/self-hosting/advanced/model-list)
> 与 [模型服务商环境变量](https://lobehub.com/docs/self-hosting/environment-variables/model-provider)。
> 借鉴的是**配置形状**，不是代码。

## 1. 先定准则（后面所有 UI 都照这个来）

用户加模型服务商时，卡住的地方从来不是"填 API Key"，而是这三件事：

| 用户的问题 | 系统必须回答的地方 | 不许出现的情况 |
| --- | --- | --- |
| 我填的东西生效了吗？ | 服务商列表（`GET /v1/providers` → 设置页） | 填完没反馈，只能靠"发一句试试" |
| 我能用哪些模型？ | 同上，且**每个模型标出能力与上下文** | 空下拉框、只有模型 ID 没有中文名 |
| 为什么我选的没生效？ | `warnings` + `requested_missing` | 静默退回默认模型 |

由此得到三条硬性 UI 准则（写进评审清单）：

**准则 A：每个配置项都要能"自证"。**
输入框旁边必须显示**服务端实际读到的值**（打码后的密钥、规范化后的 base URL）。
用户不该靠猜自己填的对不对。

**准则 B：错误必须说人话，且点名是哪一项。**
`"配置无效"` 是禁止的；要写 `"已配置 REIN_AI_BASE_URL，但缺少 REIN_AI_API_KEY：请补上密钥，或清空 base URL 以关闭模型"`。

**准则 C：任何"自动替用户决定"都要说出来。**
退回了默认模型、忽略了某个语法错，都必须出现在界面上，
而且要说清"我现在实际用的是哪个"。

## 2. 配置形状：一行列表胜过一张表单

用户粘贴的是这一行：

```bash
REIN_AI_MODEL_LIST="-all,+deepseek-v4.1-flash=DeepSeek V4 Flash（快）<1048576:fc:vision:reasoning>,+deepseek-v4.1=DeepSeek V4.1<1048576:fc:reasoning>"
```

语法（与 LobeHub 兼容，便于迁移）：

| 写法 | 含义 |
| --- | --- |
| `+id` | 新增一个模型（内置清单里没有也能加） |
| `-id` | 隐藏 |
| `-all` | 先清空，再按后面的 `+` 只露出想要的 |
| `id=显示名` | 改名 |
| `+id->deploy=显示名` | Azure 式部署名映射 |
| `<8192:fc:vision>` | 尖括号**第一位是上下文长度**，其余是能力标签 |
| `fc` `vision` `reasoning` `search` `imageOutput` `video` `file` | 能力标签，顺序无关 |

**为什么做成一行**：可复制、可截图、可写进文档、可放进工单。表单做不出这些。
表单的正确形态是"这一行的可视化编辑器"，但它必须**能输出这一行**——这样文档、工单、
配置管理三处永远说的是同一件事。

## 3. 已实现（本期）

| 位置 | 内容 |
| --- | --- |
| `crates/model-openai/src/model_list.rs` | 语法解析器（纯函数，12 条单测）。坏 entry **整条丢弃并记警告**，不连累其它条目 |
| `crates/model-openai/src/provider.rs` | `Provider` / `ProviderRegistry`：装载、打码、默认模型选择、`requested_missing` |
| `apps/server/src/routes_providers.rs` | `GET /v1/providers`：服务商 + 模型 + 当前生效项 + 警告 |
| `apps/server/src/routes_run.rs` | `build_model()` 改走注册表：**界面看到的模型清单与实际选型是同一份数据** |

真机输出（故意混进一条语法错的配置）：

```json
{
  "configured": true,
  "providers": [{
    "id": "default", "name": "default",
    "base_url": "https://opencode.ai/inference/go/openai/v1",
    "has_key": true, "api_key": "oc_s••••••aGcS",
    "models": [
      { "id": "deepseek-v4.1-flash", "display_name": "DeepSeek V4 Flash（快）",
        "supports_tools": true, "max_tokens": 1048576, "capabilities": ["fc","vision","reasoning"] },
      { "id": "deepseek-v4.1", "display_name": "DeepSeek V4.1",
        "supports_tools": true, "capabilities": ["fc","reasoning"] }
    ]
  }],
  "active": { "provider": "default", "model": "deepseek-v4.1-flash", "requested_missing": null },
  "warnings": ["「bogus<9999:telepathy」的 `<` 没有闭合，已忽略"]
}
```

注意最后那条 `warnings`：写错的条目被丢了，**但用户看得见**。这就是准则 C。

## 4. 三个刻意的取舍

1. **不内置"猜一批模型"**：没声明就只显示用户点名的那个。展示一堆用不了的模型，比空列表更糟。
2. **密钥只以打码形式离开进程**：`oc_s••••••aGcS`。少于 12 字符的密钥整串打码——短密钥保留两端等于泄露大半。
3. **服务商特定请求头按域名判断**，不无脑全带：`opencode.ai` 需要 `x-opencode-session`（缺了直接 400），
   其它网关不需要。给不相干的网关塞私有头是隐私与兼容风险。

## 4.5 界面（本期已做：模型徽章）

AI 对话页顶部有一个常驻徽章，回答"我现在用的是什么"：

```
● DeepSeek V4 Flash（快） · 可用工具 · 1M 上下文 · 详情
```

- 点「详情」**内联展开**面板（不做浮层：这一屏已有消息流，再叠一层会让"我在看什么"变模糊）
- 面板内容：服务商名、被忽略的配置条数、`requested_missing` 的说明、以及**怎么改**（那行环境变量）
- 未配置时不报错，而是显示「还没有配置模型 · 点这里看怎么配」——那是状态，不是错误

这是准则 A 的最小可用落实：用户改完 `.env` 回到对话页，徽章直接告诉他系统现在用的是谁，
不用"发一句话试试"。

实现：`AiPage.tsx` 的 `ModelBadge` / `ModelPanel`；`App.tsx` 的 `aiModelBadge()`
把 `/v1/providers` 压成四个字段（名字 / 是否支持工具 / 上下文 / 警告数）。

## 5. 写路径（本期已做）

| 接口 | 作用 |
| --- | --- |
| `POST /v1/providers` | 新增/更新服务商，落 `providers.json` |
| `DELETE /v1/providers/{id}` | 删除（幂等） |
| `POST /v1/providers/active` | 切换当前模型 |
| `POST /v1/providers/test` | 打一次 `{base}/models`，原样回显上游结果 |

**密钥存储**：`SecretStore` 抽象 + `JsonFileStore` 实现。
- 路径由 `REIN_CONFIG_DIR` 决定，缺省 `./.rein/providers.json`（`.gitignore` 已排除 `.rein/`）
- Unix 下写 `0600`；**Windows 只依赖目录 ACL**，这一点写在模块文档里，不假装加固
- 原子写（临时文件 + rename）：直接覆写时进程被杀会留下半个文件，而"文件存在但读不出来"最难排查
- 换系统凭据库时只换实现，上层一行不动

**三条体验细节**（都是"用户会踩"的）：

1. **空密钥 = 不改动已有的**。界面回填时不显示明文，用户改个 base URL 也不该把密钥清空。
2. **地址填到 `/v1` 这一层**。填成 `…/chat/completions` 会被直接拒掉并给出正确形态——
   这是 LobeHub FAQ 里反复出现的同一个坑。
3. **环境变量是基线，配置文件是覆盖层**。部署者的机器级配置不该压过用户自己点出来的账号级配置。

真机验证（`REIN_CONFIG_DIR=/tmp/rein-cfg`，环境变量全部清空）：

```
初始：        configured=false, path=…/providers.json
POST 添加：   configured=true, active={provider:"opencode", model:"deepseek-v4.1-flash"},
              key=oc_s••••••aGcS, models=[deepseek-v4.1-flash(fc)]
测试连接：    ok=true, status=200, "连接成功，这把密钥可以看到 37 个模型"
```

## 6. 下一步

| 项 | 说明 |
| --- | --- |
| 设置页 | ✅ 模型面板已可切换模型 + 测试连接（`AiPage.ModelPanel`）；⬜ 新增/编辑表单与返回值输出 |
| 多服务商切换 UI | 注册表已经是 `Vec<Provider>`，缺的是选择器 |
| 系统凭据库 | `SecretStore` 换实现即可（`KeyringStore`） |

## 7. 与 AI 对话面板的关系

模型配置不是"设置里的开关"，而是**对话能力的说明书**：对话面板里应当能直接看到
"当前模型：DeepSeek V4 Flash（快）· 支持工具 · 1M 上下文"，点一下就能跳去改。
把能力放在用户会用它的地方，就是准则 A 的直接应用。
