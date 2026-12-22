# 登录用户的聊天推理强度

IMPLEMENTED_NOT_REVIEWED

基线为 Web 4cce024c 和原有未提交文件。changes.diff 仅包含本轮差异，已反向检查。

设置页对普通登录用户仅开放自己的聊天推理强度。账号切换后重建控件，旧页面请求绑定预期账号，由服务端会话验证，无权提交模型、身份或其他功能字段。完整模型偏好接口依旧受限。聊天请求经 withLlmFeature 读取本人保存的档位传给 Agent。部署时需要同步支持仅档位 PUT 的 GrowDesk 模型设置服务。

- node_modules/.bin/tsx --env-file=.env.test --test tests/unit/llm-preferences{,-route}.test.ts 通过 15 项。临时文件存储和虚拟密钥验证了五档、恢复默认、账号隔离、套餐拒绝和实际推理作用域。路由测试仅覆盖请求处理分支。
- node tests/unit/settings-navigation.test.mjs 的 Chromium 导航布局在 320、390 和 1280 像素通过。导航测试使用虚拟状态，不代表端到端权限验证。
- node_modules/.bin/tsc --noEmit --incremental false 和 git diff --check 通过。未接入生产、未调用模型、未部署。
