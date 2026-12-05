# DSH 0.2 接口事实

写其它 DSH 插件时可以直接照抄的一节。**全部对照 0.2.2 的源码与类型核实过**，并由 `test/wiring.mjs`、`test/e2e-dsh.mjs` 对着真实工具链验证。0.1 的写法在这里几乎都变了 —— [CHANGELOG](../CHANGELOG.md) 里记了每一处。

## DSH 自己提供 `@deepseek-ai/*` 包，npm 不该装它们

启动 profile 时 DSH 装一层模块解析路由，把插件里所有 `@deepseek-ai/*` 的导入解析到 **DSH 自己的安装目录**。所以这些包只能是 `peerDependencies`，不能是 `dependencies`。

这一点有个实际的坑：npm 上 `@deepseek-ai/dsh-typert-protocol` 的 `latest` 标签**仍然是 0.1.x**，0.2 只发在 `next` 下。写 `"*"` 让 npm 去装，装到的是旧版 —— checkout 里 `npm install` 之后要用符号链接指向本机的 DSH 安装，测试才能对着真实的工具链跑。

## 打包形态：profile，而不是 agent preset

本插件的 Host 半边**发布一个 service**，消费者是浏览器客户端 —— 位于任何 agent session 之外。按 DSH 组合规则，发布 service 的行放进 per-session 的 preset 会落到进程全局 realm，第二个挂载该 preset 的会话会撞车。所以它属于 host 平面：作为 bundle 打进 profile，而不是放进 `agent.cordis.yml`。包内 `cordis.patch.yml` 声明的就是这一行。

`dsh plugin` 是 pnpm 的薄封装，它会做两件事，第二件才是它和裸 `pnpm add` 的区别：

1. 在 profile 目录里转发给 `pnpm add`；
2. 装完把 `dsh.profile.bundles` 与实际安装结果对账：声明了 `dsh.bundle.patch` 的依赖会被**自动追加**进 bundle 列表。

所以不需要手改 `package.json`。

## Typert manifest：codec 是 `{ mode, typeSymbol, create }`

0.1 接受 `{ mode: 'strict', typeSymbol, schema: <zod> }`。0.2 的 loader 和 registry 都要求 **`create` 是一个返回 zod schema 的函数**，没有它直接报 `parameter codec has no create() factory` —— 0.18.5 就是死在这一条上。

官方包用协议包自带的装配函数生成描述符：

```js
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';

const $remote = createTypertRemoteInfo({
  package: '@you/plugin',
  methods: {
    'ns/method': {
      service: 'ns',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', acceptsUndefined: true, codec: { mode: 'strict', typeSymbol: '…', create: () => z.object({ … }) } }],
      result: { mode: 'strict', typeSymbol: '…', create: () => z.object({ … }) },
    },
  },
}, z);

export const TYPERT = { package: '@you/plugin', face: 'host', schemas: [], get invocations() { return $remote.descriptors; }, model: { services: [], events: [], objects: [] } };
```

**可选参数要写 `acceptsUndefined: true`。** Host 网关对缺失的字段一律回 `gateway/arguments-invalid: missing "request"`，除非参数声明了它可以为 `undefined`。

## Host 侧怎么跑 git：`ctx.subprocess`，不是 `ctx.shell`

0.1 的 `shell.resolve()` + `shell.run()` 在 0.2 里没有 `run` 了（`shell.execute()` 接字符串命令）。但 0.2 有一层更合适的：`ctx.subprocess` 直接接收 argv，永不过 shell。

```ts
// @deepseek-ai/dsh-subprocess
resolveExecutable(program: string, env?, signal?): Promise<string>   // 裸名字 → 绝对路径
spawn({ argv, cwd, stdio, graceMs, signal?, env? }): SubprocessHandle
// handle.done → Promise<{ exitCode, signal }>；handle.collected.stdout.readFrom(0).text
```

期限要调用方自己管：传一个 `AbortSignal`，超时就 abort，服务负责终止整个进程组。环境变量会先被洗掉凭据形状的名字和所有 `DSH_*`，再合并你给的 `env`。`lib/shell.js` 就是把这层包成核心要的 `run(argv, options)` —— 全文没有一处拼接或引号。

## 客户端：挂载、取命名空间、读结果

```js
ctx.effect(async () => {
  const dispose = await ctx.remote.$mount(TYPERT_REMOTE);     // 描述符要内联在客户端产物里
  const ns = ctx.reflect.get("remote.skillsWatch");           // 不是 ctx.remote.skillsWatch
  const raw = await ns.list({ cwd });                         // → { ok: true, value } | { ok: false, error }
  …
}, "mount remote + first poll");
```

- `$mount()` 先把贡献交给 `typert.remotes.register()` —— 和 Host 侧同一套校验，codec 形状不对就挂不上。
- 挂载的命名空间是 **独立的 Cordis service**，只能经 `ctx.reflect.get("remote.<ns>")` 读；`ctx.remote.<ns>` 读不到。
- 返回值是 **Result 信封**，不是裸业务值。忘了拆信封的表现是：面板画出一张空表、没有任何报错。
- 浏览器半边包在 `window.__ModuleLoader__.load({ id, factory })` 里；`require` 只认模块表里的 id。0.2 的模块表里有 `react`、`react-dom`、`zod`、`@deepseek-ai/cordis` 等，本插件只用 `react`。

## Slot：注册方式与会话属性

```js
ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register(
  { name: "conversation.session.header.utilities", id: "my-entry", order: 100, label: "My entry" },
  MyComponent,
));
```

- `conversation.session.header.utilities` 是 **session 作用域**的 list slot：空白会话（还没开始对话）的头栏不渲染它。
- `shell.overlay` 是全框架的浮层，**点击穿透** —— 自己的条目要显式写 `pointer-events: auto`，否则渲染出来了但按钮全是死的。
- 会话作用域的 slot 会收到标准属性 **`sessionId`** 和选择器 hook **`useSessions`**。列表状态的形状是 `{ ids, byId, … }`，当前会话 **不在状态里**（0.1 的 `state.current` 已经没有了）：

```js
const cwd = useSessions((state) => state.byId[props.sessionId]?.cwd);
```

## 装饰器可以不用构建步骤

`Remote` 是标准 method decorator，它注册一个 initializer，**对着活实例运行该 initializer** 才会把标记写到原型上。手写 decorator context 即可：

```js
export function applyRemoteDecorator(proto, name, decorator) {
  const initializers = [];
  decorator(proto[name], {
    kind: 'method', name, static: false, private: false,
    access: { has: (o) => name in o, get: (o) => o[name] },
    addInitializer(fn) { if (typeof fn === 'function') initializers.push(fn); },
  });
  return initializers;
}
```

类的构造函数再对 `this` 逐个运行。标记存在原型上一个**字符串键**的属性里，所以跨模块副本也读得到。不需要 TypeScript，不需要 decorator 编译。

## 官方包的产物结构

```
package.json
  exports: {
    ".":        "./lib/index.js"                 Host 插件
    "./typert": "./lib/typert.host.js"           Host manifest
    "./remote": "./lib/typert.remote-client.js"  客户端 descriptors
    "./client": "./lib/client.js"                浏览器半边
  }
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },  profile bundle 行
    "client": { "platform": "web", "inject": [包名…] }
  }
```

`dsh.client.inject` 列的是**包名**，客户端模块导出的 `inject` 列的是 **service 名**，两回事。`slots` service 由 `@deepseek-ai/dsh-client-ui-renderer` 提供，`remote` 由 `@deepseek-ai/dsh-api-gateway` 提供。

## 最容易踩的陷阱

1. **RPC 返回值必须是 lossless JSON** —— 不能含 `NaN` / `Infinity` / class 实例 / `Map` / `Set` / `Date`。`Number(undefined)` 得到 `NaN` 是最常见的来源。
2. **改普通对象的属性不会触发 React 重渲染。** 必须走 `useState` + `useEffect` 订阅一个外部 store。
3. **桩会把错误假设写进测试。** 0.18.3 的两个 bug 正是因为测试桩按代码的假设搭，才一路全绿。所以这里的接线测试对着**真实的** loader、registry、subprocess 实现跑，另有一条真机端到端套件。
