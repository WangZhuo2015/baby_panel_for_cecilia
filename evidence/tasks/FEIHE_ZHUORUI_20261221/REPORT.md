# 星飞帆卓睿奶粉库

IMPLEMENTED_NOT_REVIEWED

Web 基线 codex/logic-review-20261213，4cce024c010fe3158b4111d54a72010c7a7cee80。其他已有改动保留，范围见 changes.diff。

预置库返回单独的 formulaTemplates，两个 Web 入口均能按名称和段数选择。1、2、3 段均要求按本罐填写每平勺克重和加水量，POST 校验防止缺省导入。营养表未提供，保留空对象，使用已有兼容层折算规则。若要核对实际营养和成品奶浓度，仍需对应版本罐身信息。

执行 node_modules/.bin/tsx --env-file=.env.test --test tests/unit/feihe-label.test.ts tests/unit/growdesk-nutrition-parity.test.ts，13 项通过，0 跳过。验证三段输入、兼容层转换和空营养数据引擎结果。git diff --check 及 esbuild 单文件语法转换通过。未进行数据库读写、端到端界面验证或部署。
