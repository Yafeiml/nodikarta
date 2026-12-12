# 交接与原件

## 恢复工作

先查这项工作的快照与完整历史。找出上次选定的版本、理由和下一步，再核对后来是否完成、撤销或被取代。列举全部待办时，从 `get_memory_overview` 无参数开始。若有 `openNextCursor`，原样作为下一次的 `openAfter`，直到为空。游标重复或工具不支持翻页时说明覆盖范围。按条目去重，更新后从首页核对总数。

## 复刻旧稿

1. 用 `list_assets(query)` 找名称或用途。找到成品后，用 `get_asset_decisions(assetId, version)` 追溯选用决定。原料可能只出现在知识条目的引用中，反查为空时再查同主题知识。
2. 对照历史条目的 `assetRefs`、`linkedAssets` 和 `versionUseChecks`。成品角色为 `deliverable`，实际用料为 `used`，佐证为 `evidence`。记录指定的资源 ID 和整数版号，勿把最新发布版自动视为采用版。
3. 用 `get_asset(assetId, version)` 读取固定版本元数据。确需取得原件才调用 `download_asset`，从偏移 0 逐块按 `nextOffset` 取回。能校验时对解码拼接后的原始字节计算 SHA-256 并比对元数据。无法计算时明确区分元数据中的散列和实测散列，不反复下载，不声称看过文件。
4. 仅在用户授权共享指定原件且有写入权限时使用 `publish_asset`。重试保持 UUID 和原件字节一致。写知识时用 `assetRefs` 列出角色、`assetId` 和 `version`，最多一个成品。修订省略引用会继承，空数组会清空。
