# Compare API catalogs locally

Use two reviewed OpenAPI 3.0, 3.1 or 3.2 JSON files on local storage, each up to 8 MiB. The first is the baseline. The second is the proposed revision.

```sh
node tools/api/diff-openapi.mjs before.json after.json
node tools/api/diff-openapi.mjs before.json after.json --fail-on-change
```

The report lists added, changed and removed method–path pairs. A renamed path appears as a removal and an addition. Changes list only the affected catalog fields (`purpose`, `parameters`, `returns`). **Keep CI logs internal.** Route names can disclose internal architecture. The tool reads local files, never follows references, and sends nothing to Core.

| Exit | Meaning |
| --- | --- |
| 0 | Comparison complete. With the CI flag, only additions or no changes were found. |
| 1 | Invalid input or unsupported operations. No partial report is produced. |
| 2 | With the CI flag, at least one operation changed or was removed. |

The comparison uses the same projection as `extract-openapi.mjs`. It ignores field order, examples, descriptions, deployment addresses and release metadata. Changes outside this projection, such as a response status changing from 200 to 201 with the same fields, require a separate compatibility review. If either file contains unsupported operations, run the extractor on each file locally to find the skipped operation numbers. Review drafts before proposing them to Core.

## 本地核对接口清单

准备两份经过审核的本地 OpenAPI 3.0、3.1 或 3.2 JSON 文件，每份不超过 8 MiB。上面的命令依次传入原版和新版。工具只读本地文件，遇到引用不会继续加载，也不会向 Core 提交任何内容。

按请求方法和路径核对新增、变更、移除。路径改名会列为一次移除和一次新增。变更只列出用途、参数、返回字段中发生变化的类别。**请限制 CI 日志的可见范围**，路径本身可能透露内部接口。

默认比较完成返回 0。加上 `--fail-on-change` 后，出现移除或变更时返回 2，仅新增仍返回 0。输入无效或含无法提取的操作时返回 1，不生成残缺报告。可以在本地分别运行 `extract-openapi.mjs` 查看跳过的操作序号。

比较范围与提取脚本一致，忽略字段顺序、示例、详细描述、部署地址和版本信息。仍需单独核对兼容性。例如返回字段相同、成功状态码从 200 变为 201 时，清单比较不会报告变化。向 Core 提交前请复核草稿。
