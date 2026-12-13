# Private feedback in a shared channel

[简体中文](#同一客服密钥下的客户隔离)

Use a separate **Support** key for a channel. A static MCP configuration can read published text and submit a redacted report. It cannot look up reports. To enable recovery, the host needs a verified private sender and an isolated conversation per customer. Core cannot identify the speaker behind a shared bot account.

## Server integration

1. In the **host** verify the incoming channel event and its sender. Use an immutable account identifier and a stable, deployment-specific namespace. Never allow account IDs to be recycled. Do not use a display name, contact details, a ticket number, a room ID, a model argument, or an unverified identifier as the subject.
2. Keep a separate, random 32-byte channel key in server secret storage. Preserve it across restarts and API key rotation. The included [Node helper](customer.mjs) derives one secret header per customer. Never send the channel key, derived value or Core API key to a model.
3. Construct fresh headers for each outbound call. Do not forward browser headers. Bind the identity for the whole request, including discovery. Isolate tools, cache entries, conversations and model memory between customers. Reuse neither a credential-bearing client nor a shared bot's fixed customer header.
4. For an authenticated private customer, use the original project and support grant. The host supplies the customer header on each request over HTTPS. A key covering several projects must also select the correct project. Restrict public bots to a single designated project wherever possible.

```js
import {customerHeaders} from './customer.mjs';

// Called only by the channel server, after verifying the sender.
// sender and tenant come from the authenticated transport, never chat text.
function coreHeaders({apiKey, channelKey, verifiedSubject, trustedNamespace}) {
  return {
    Authorization: 'Bearer ' + apiKey,
    ...customerHeaders(channelKey, trustedNamespace, verifiedSubject)
  };
}
```

`X-Nodicarta-Customer` consists of the prefix `ncu_` and 64 uppercase hexadecimal characters. It is a secret. Do not log it. The reference helper uses HMAC-SHA256 over the UTF-8 JSON array `["nodicarta/customer/v1",namespace,subject]`. Core scopes the digest to the current project and connector. A lost channel key or changed subject cannot be reconstructed from a ticket number. Recovery covers a forgotten number while the authenticated identity remains available.

| Host context | Feedback operations |
|---|---|
| Static / no authenticated sender | `submit_feedback`. No customer history or private receipt in the response |
| Verified private customer | Also `list_my_feedback`, `get_feedback_status`, `confirm_feedback_result` for this subject only |
| Existing preview ticket | The host may supply the original private `X-Nodicarta-Receipt` for that one ticket. Status and confirmation only. Never combine both headers |

A channel unable to authenticate private senders must omit both headers. For a shared expert or group chat, never set a common value. Do not reuse tools discovered in a different context. Core does not sign in to the chat network, send replies, deliver notifications or confirm outcomes automatically. A successful approval only releases the text to the verified customer. Human follow-up and confirmation are separate events.

## 同一客服密钥下的客户隔离

**先确定服务端能否验证私聊发送者。** 一把客服密钥可以服务多位客户。普通静态配置只允许读已发布资料、提交脱敏反馈。工单号、昵称和聊天里提供的账号均不能用来核实身份。

- 渠道服务负责验证来信并提供稳定、不复用的客户标识。每个渠道实例和租户使用独立命名空间。私聊账号、群聊、客服机器人自身账号不能混用。按客户隔离会话、长期记忆、客户端与工具缓存。
- 在服务端单独保存随机 32 字节渠道密钥。用上方示例在每次请求时生成客户专属请求头，发现工具时也要携带。发往固定的 Core HTTPS 地址，禁止透传聊天端提供的请求头。密钥、客户凭据和旧回执不放进模型、日志、项目资料或静态共享配置。
- 工单号遗失后，原渠道仍能核实同一客户时，可以用 `list_my_feedback` 分页找回自己的反馈。核对工单后用 `get_feedback_status` 查看状态和批准答复。仅在本人明确回应后，使用当前版本和新的请求号调用 `confirm_feedback_result` 确认或重开。重试沿用原请求号。
- 不再向模型返回私密回执。上轮预览的旧单保留原私密回执通道，由宿主单独注入 `X-Nodicarta-Receipt`，仅能处理原单。旧单不会自动归给新身份。丢失渠道密钥或变更身份映射后，不能仅凭单号恢复。请独立备份渠道密钥。
- 在 Octop 等工具中，一个共享账号下的静态连接器无法自动区分所有聊天参与者。无法逐客户接入可信渠道时，保持默认提交模式。不要把同一客户请求头填进共享专家配置。需查进度时，由原渠道的人工客服另行核验。
- 对外只提供该客户自己的摘要、进度和批准答复。研发分析与待审稿留在内部。批准、登记已回访和客户确认分别记录。此功能不会自动发送消息。
