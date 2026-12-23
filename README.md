# Erlang Lite for VSCode (Ctags Companion fork)

[GitHub 仓库](https://github.com/code-mmforpeace/vscode-erlang-lite)

轻量 Erlang 语言支持扩展（Visual Studio Code / VSCode，派生自 Ctags Companion）。
不依赖 elp 语言服务器后端即可提供：语法/局部变量诊断、悬浮提示、定义跳转。

## 功能

- **语法诊断**：括号 / 引号匹配，`end`、`case`、`fun`、`if`、`record` 等块未闭合；非法字符。
- **局部变量检查**（轻量启发式）：未定义变量、绑定但未使用、重复绑定。
- **跳转（F12 / Ctrl+点击）**：本地定义 → 工作区 grep 回退 → readtags；
  支持 `Module:function(...)` 限定调用，优先在目标模块文件内查找同名函数。
- **悬浮提示**：符号类别、定义位置与代码片段、当前行诊断；
  `true` / `false` / `_` / 关键字等保留字只显示简洁说明，不再误报。
- **文档符号（Outline / Go to Symbol in Editor）**：本地符号 + ctags 结果合并去重。
- 可用设置 `ctags-companion.erlangLite.enable` 开关轻量诊断，
  命令 `ctags-companion.liteRefresh` 手动刷新当前文档诊断。

## 安装

将本目录放到 VSCode 的扩展目录下：

```
~/.vscode-server/extensions/vscode-erlang-lite/
```

或按 VSCode 的扩展打包方式打包为 `.vsix` 安装；安装或更新源码后执行 **Reload Window**。

要求：VSCode >= 1.42.0；系统 PATH 中有 `grep`（/usr/bin/grep，BRE 正则）用于跳转/悬浮回退；
若还要工作区符号与标签功能，需要原始 ctags / readtags 工具链。

## 配置项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `ctags-companion.erlangLite.enable` | `true` | 开启轻量 Erlang 诊断 |
| `ctags-companion.command` | `ctags -R --fields=+nKz` | ctags 生成 tags 文件命令 |
| `ctags-companion.readtagsGoToDefinitionCommand` | `readtags -en` | 定义跳转标签查询命令 |
| `ctags-companion.readtagsGoToSymbolInWorkspaceCommand` | `readtags -enpi` | 工作区符号查询命令 |
| `ctags-companion.ctagsGoToSymbolInEditorCommand` | `ctags --fields=+nKz -f -` | 文档符号（Outline）命令 |
| `ctags-companion.documentSelector` | `{"scheme": "file"}` | 注册 document selector |

诊断由 `erlang_lite.js` 纯 JS 完成，仅用文档文本，不需要外部进程；大于 4,000,000 字符的文件只做括号/关键字检查。

## 文件目录

```
vscode-erlang-lite/
├── package.json        # VSCode 扩展清单（入口 src/extension.js、配置项、命令）
├── README.md           # 本说明
├── LICENSE.txt         # MIT（原 Ctags Companion 版权声明）
├── logo.png            # 扩展图标
├── .gitignore
└── src/
    ├── extension.js    # 激活入口：注册诊断、hover、definition、命令
    ├── diagnostics.js  # 轻量诊断 → VSCode DiagnosticCollection
    ├── erlang_lite.js  # 纯 JS Erlang 语法/变量分析器、本文件符号、局部跳转
    ├── readtags.js     # 跳转 + 悬浮 + 文档符号 provider（grep/readtags 回退）
    ├── helpers.js      # 配置读取、exec 包装、SymbolKind 映射
    ├── ctags.js        # 原 ctags 重建命令
    └── constants.js    # 扩展标识常量
```

## 调试

运行日志在 extension host 的日志目录（WSL）：

```
/root/.vscode-server/data/logs/<日期>/exthostN/output_logging_*/*Ctags*.log
```

- `[lite]` 前缀：诊断链路（onOpenDocument / analyze / collection set）
- `[rt]` 前缀：跳转与悬浮 provider（provideDefinition / provideHover / 回退结果）

## 已知限制

- 轻量诊断是启发式检查，不做跨模块类型/语义推导（完整语义仍需 elp 或 erlc）。
- 跳转/悬浮的工作区回退依赖 `grep` 命令的 BRE 语法；large 文件或过多匹配已用 `head -20` 截断。
- 工作区符号和旧标签功能仍依赖外面的 ctags/readtags 工具链；工具不可用时本地回退照常工作。
- 本项目由安装目录中的 Ctags Companion（作者 Gediminas Zlatkus，MIT）修改派生。

## License

MIT，见 [LICENSE.txt](LICENSE.txt)。
