# SZU一键评教助手 | SZU One-Click Evaluation Helper

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Version](https://img.shields.io/badge/version-11.0-blue.svg)](https://github.com/Liunian06/szu-evaluation-helper)
[![Platform](https://img.shields.io/badge/platform-Tampermonkey-brightgreen.svg)](https://www.tampermonkey.net/)

一个为深圳大学（SZU）学生设计的油猴脚本，自动化 `jxpj.szu.edu.cn` 上的教学评教流程。

v11.0 针对 2026 年新版评教页面重写：站点改成了异步渲染题库、阅读须知门禁、测评建议弹窗、页面停留时长门禁和自研确认弹窗，v10 的固定延时 + `window.confirm` 覆写方案已经失效。

## ✨ 功能特性

-   **🚀 全自动流水线**：列表页一键启动，自动完成「进入课程 → 确认须知 → 关闭建议弹窗 → 填充 → 等待门禁 → 提交 → 确认正式提交 → 返回列表 → 下一门」。
-   **📊 可视化进度面板**：实时显示已评 / 待评 / 不参评课程数与百分比进度条，并显示当前执行步骤。
-   **🛡️ 分页面对话框处理（新版核心）**
    -   自动点击 `.read-info-button.ok` 通过思政/师德「阅读须知」页。
    -   自动关闭 `#eas-dialog`「测评建议」弹窗（10 秒倒计时可提前关闭）。
    -   自动等待 `#submitBtn` 解除「提交(N秒)」停留时长门禁，不再盲点。
    -   自动点击自研确认框 `.cfm-btn-confirm`「正式提交」，替代已失效的 `window.confirm` 覆写。
    -   自动吞掉 `alert`（「你还能进行X次评价」「该课程暂时未开通评价」等），避免阻塞流程。
-   **🧩 多题型填充**：单选、多选、文本题、下拉题、附属题（belong）、评分题，以及「意见收集」文本框。
-   **🎚️ 滑条版式支持**：`parameter=mobile-slider`（`Result-a.js`，原生 range）自动拖到满分并触发 `input` 回填 `choice/valueNormal/label`，同时提交所需的 `token`；单一档位题目跳过。
-   **⚖️ 差异化兜底**：站点配置 `optionOnly=0` 时禁止所有单选同选项，脚本会自动做最小差异化后重试。
-   **🧑‍🎓 参评状态处理**：识别 `参评状态：不参评` 的课程，可一键通过 `是否开课` 弹窗开启参评，也可以直接跳过。
-   **🔁 失败隔离**：单门课程最多重试 2 次，失败自动记录并继续下一门，不会卡死整轮。

## 🛠️ 安装步骤

1.  **安装用户脚本管理器**
    推荐 [**Tampermonkey**](https://www.tampermonkey.net/)。

    -   [Chrome 用户](https://chrome.google.com/webstore/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)
    -   [Firefox 用户](https://addons.mozilla.org/en-US/firefox/addon/tampermonkey/)
    -   [Edge 用户](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd)

2.  **安装本脚本**

    -   **[点击此处从 greasyfork 安装](https://greasyfork.org/zh-CN/scripts/553863-szu%E4%B8%80%E9%94%AE%E8%AF%84%E6%95%99%E5%8A%A9%E6%89%8B)**
    -   或把仓库里的 `szu-evaluation-helper.js` 拖进 Tampermonkey 新建脚本。

## 📖 使用方法

1.  登录并进入深圳大学教学评教页面（课程列表页）。
2.  等待右下/顶部出现**进度面板**（显示已评/待评/不参评数量）。
3.  点击 **「启动全自动评教」**。
4.  脚本会逐门进入课程并自动提交，进度条走满后提示完成并刷新页面。

### ⚠️ 注意事项

-   **默认评价策略**：单选题选第一项（通常是「非常优秀/最高分」），意见栏填「无」。如需个性化评价某位老师，请在启动全自动前手动完成该课程。
-   **不要手动干预**：运行期间请勿点击页面，脚本会自动处理所有跳转与弹窗。
-   **停留时长门禁**：站点若配置了最低停留时长（`STAY_SECONDS`），脚本会等倒计时结束再提交，这是正常现象。
-   **滑条版式**：`parameter=mobile-slider` 已支持；`parameter=slider`（旧版 `Result-c.js`，jQuery Mobile 滑条）没有页面样本，脚本检测不到题目时会自动返回列表并跳过，不会误提交。

## 🧪 开发者：本地集成测试

仓库内附三份整页快照（`评教主页.html`、`评价详情页.html`、`滑块评教.html` 及其 `_files`），作为测试夹具；测试用 jsdom 加载**站点真实 JS**，只对 `$.ajax` 打桩，从而验证真实交互链路。

```bash
npm install
npm test
```

覆盖场景：

| 用例 | 验证点 |
|---|---|
| 单选全A | 填充、停留门禁、`.cfm-btn-confirm` 正式提交、POST 内容 |
| `optionOnly=0` | 同选项被拒后的差异化重试 |
| 多题型混合 | 多选 / 文本 / 下拉 / 意见必填 |
| 阅读须知 | `.read-info-button.ok` 自动确认后再加载题目 |
| 滑条版式 | range 拖到满分、`valueNormal`/`choice` 回填、token 透传 |
| 滑条 + `optionOnly=0` | 同档位被拒后降档差异化 |
| 列表页 | 统计口径、跳过不参评、`是否开课` 一键参评 |

新增页面格式时，先更新快照，再在 `test/run-tests.mjs` 里补一个 scenario。

## 📄 许可证

本项目采用 [MIT License](https://opensource.org/licenses/MIT) 授权。