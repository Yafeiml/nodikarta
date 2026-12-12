# 保存与回执

先用 `list_projects` 确认选中项目和写入权限。已确认变更、验收结果、选定工作稿或待办状态变化，且会影响下一位接手者时，按现有授权记录。只在本地、明确不记录、单纯拟稿、讨论假设和无变化时跳过。

1. 查主题和对象，读相关条目的完整历史。已有同一结论和证据时不重复提交。相同主题修订沿用 `itemId`，`baseVersion` 等于最新版本号。新条目省略 `itemId`，从 0 开始。保留仍有效的信息和范围。
2. 正式决定调用 `submit_knowledge_commit`。用 `title` 标识对象，`body` 写结论、理由和适用范围，`evidence` 说明出处、是否见过原件。明确已确认的内容及尚未批准的事项。不要补写未给出的理由或承诺。
3. 新规则填 `validity.kind=decision` 和明确的 `scope`。修改同一规则通常省略 `validity` 以继承范围。仅在同范围的新条目明确替代另一个条目时使用 `supersedesItemId` 与 `supersedesVersion`。历史事件用 `fact`。实测用 `observation`、`subject` 和含时区的 `observedAt`，修订时保留实际测量时间。
4. 未结工作用 `handoff`，例如 `{"state":"open","nextStep":"制作样件","pendingApproval":"正式投产待确认"}`。修订时省略会继承。仅在确有结案或撤回依据时使用 `resolved` 或 `withdrawn` 并去掉待办字段。固定附件见 [交接与原件](handoff.md)。
5. 有新依据、仍需负责人确认时，可用 `propose_knowledge_change` 与新 UUID 提交候选。仅报告待复核。必要时用 `check_project_memory` 开立检查，继续提交时沿用其请求号。日常问答无需建立检查。
6. 正式提交可省略 `requestId`，由 Core 为相同参数生成稳定编号。响应丢失且已知编号时，用同一连接器的 `get_memory_receipt(requestId)` 查询。必要时按原参数原编号重试一次。版本冲突时重新读取，合并后用新请求。未取得 `saved` 时说明待审、失败或结果未知，保留可查编号。
